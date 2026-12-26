/**
 * Headless turn adapter backed directly by `runChannelTurn` + `chatStore` + `chatStreamBus`.
 */
import { randomUUID } from "node:crypto";
import { frameFiring } from "@openbot/shared/routine-firing";
import {
  type HeadlessTool,
  HeadlessToolSuspension,
  HeadlessToolsMiddleware,
  type HeadlessWaiting,
  OPENBOT_WAITING_METADATA,
} from "@openbot/toolkit/headless-tools";
import { sanitizeSeededHistory } from "@openbot/toolkit/history-sanitize";
import type { AuditInitiator } from "@openbot/toolkit/initiator";
import { TURN_LIMITS } from "@openbot/toolkit/limits";
import type { ComponentCatalog, TurnAdmission } from "@openbot/toolkit/ports";
import {
  EmptyTurnError,
  PICKED_SKILL_PROP,
  type TurnRunner,
} from "@openbot/toolkit/turn-types";
import { PiAgUiAgent } from "../runtime/pi-agent";
import {
  acquireRunWithWait,
  buildDefaultRunContext,
  drawnComponentsFromParts,
  type HeadlessAgentLike,
  type HeadlessContextKind,
  type HeadlessMessage,
  type HeadlessRunInput,
  messagePartsOf,
  notRunBeside,
  replyTextFromParts,
  type TurnRunnerInput,
} from "./headless-context";
import { streamAgentEvents } from "./headless-stream";
import { toAgUiMessages } from "./pause-tools";
import { type ChatRunnerDeps, runChannelTurn } from "./runner";
import type { ChatStore } from "./store";
import type { StreamBus } from "./stream-bus";
import type { RunContext } from "./types";

export type { HeadlessContextKind, TurnRunnerInput };
export { EmptyTurnError, streamAgentEvents };

export type ChatTurnRunnerOptions = {
  store: ChatStore;
  streamBus: StreamBus;
  workerId: string;
  admission: TurnAdmission;
  contextKind?: HeadlessContextKind;
  resolveContext?: (
    turn: TurnRunnerInput,
    initiator: AuditInitiator,
  ) => RunContext;
  channelIdFor?: (turn: TurnRunnerInput) => string | undefined;
  groupIdFor?: (turn: TurnRunnerInput) => string | undefined;
  visibilityFor?: (turn: TurnRunnerInput) => string | undefined;
  buildAgentFor: (input: {
    ownerUserId: string;
    agentId: string;
    initiator: AuditInitiator;
    depth?: number;
  }) => Promise<HeadlessAgentLike>;
  toolsForTurn?: (input: {
    ownerUserId: string;
    agentId: string;
    initiator: AuditInitiator;
    threadId: string;
    runId: string;
  }) => Promise<HeadlessTool[]>;
  components?: ComponentCatalog;
  turnTimeoutMs?: number;
  busyWaitMs?: number;
  busyRetryFirstMs?: number;
  busyRetryMaxMs?: number;
  heartbeatIntervalMs?: number;
  prepareRunInput?: (
    input: HeadlessRunInput,
    turn: TurnRunnerInput,
  ) => Promise<HeadlessRunInput>;
  onKnownStop?: (
    actorUserId: string,
    runId: string,
    outcome: "cancelled" | "timeout",
  ) => Promise<void>;
  runTurnFn?: typeof runChannelTurn;
  onTurnComplete?: ChatRunnerDeps["onTurnComplete"];
  generateId?: () => string;
};

const DEFAULT_BUSY_WAIT_MS = 30_000;
const DEFAULT_BUSY_RETRY_FIRST_MS = 250;
const DEFAULT_BUSY_RETRY_MAX_MS = 2_000;

export function createChatTurnRunner(
  options: ChatTurnRunnerOptions,
): TurnRunner {
  const {
    store,
    streamBus,
    workerId,
    admission,
    buildAgentFor,
    toolsForTurn,
    components,
    turnTimeoutMs = TURN_LIMITS.turnTimeoutMs,
    busyWaitMs = DEFAULT_BUSY_WAIT_MS,
    busyRetryFirstMs = DEFAULT_BUSY_RETRY_FIRST_MS,
    busyRetryMaxMs = DEFAULT_BUSY_RETRY_MAX_MS,
    heartbeatIntervalMs,
    prepareRunInput,
    onKnownStop,
    runTurnFn = runChannelTurn,
    generateId = randomUUID,
  } = options;

  return async (hostTurn) => {
    const {
      ownerUserId,
      routineId,
      agentId,
      threadId,
      instruction,
      initiator: suppliedInitiator,
      continuation,
      userMessage,
      runId: suppliedRunId,
      depth,
      onText,
      skill,
    } = hostTurn;

    let signal = hostTurn.signal;
    if (signal?.aborted) throw new Error("The headless turn was cancelled.");

    signal = await admission({ ownerUserId, agentId, threadId, signal });
    if (continuation && continuation.snapshot.threadId !== threadId) {
      throw new Error(
        "The interrupted conversation does not match this thread.",
      );
    }

    const initiator: AuditInitiator = suppliedInitiator ?? {
      kind: "routine",
      id: routineId,
    };
    const requestedRunId = suppliedRunId ?? generateId();
    if (!requestedRunId.trim()) {
      throw new Error("The headless turn needs a non-empty run id.");
    }

    const priorRecords = await store.listMessages(threadId);
    const historicIds = new Set(priorRecords.map((msg) => msg.id));
    const seeded = sanitizeSeededHistory(toAgUiMessages(priorRecords));

    const turnMsg: HeadlessMessage | undefined = continuation
      ? undefined
      : (userMessage ?? {
          id: generateId(),
          role: "user",
          content: frameFiring(instruction),
        });

    const messages: HeadlessMessage[] = continuation
      ? sanitizeSeededHistory([
          ...continuation.snapshot.messages,
          {
            id: continuation.messageId,
            role: "tool",
            toolCallId: continuation.snapshot.toolCallId,
            ...continuation.result,
          },
          ...notRunBeside(continuation, seeded),
        ])
      : turnMsg && seeded.some((m) => m.id === turnMsg.id)
        ? seeded
        : turnMsg
          ? [...seeded, turnMsg]
          : seeded;

    const agent = await buildAgentFor({
      ownerUserId,
      agentId,
      initiator,
      ...(depth ? { depth } : {}),
    });
    agent.threadId = threadId;
    agent.setMessages(messages);
    if (continuation) agent.setState(continuation.snapshot.state);

    const headlessTools = [
      ...((await toolsForTurn?.({
        ownerUserId,
        agentId,
        initiator,
        threadId,
        runId: requestedRunId,
      })) ?? []),
      ...((await components?.toolsForTurn({
        agentId,
        ownerUserId,
        initiator,
      })) ?? []),
    ];
    if (headlessTools.length > 0) {
      Reflect.apply(agent.use, agent, [
        new HeadlessToolsMiddleware(headlessTools, initiator),
      ]);
    }
    if (signal?.aborted) throw new Error("The headless turn was cancelled.");

    const carried = continuation?.snapshot.forwardedProps;
    let runInput: HeadlessRunInput = {
      threadId,
      runId: requestedRunId,
      messages,
      state: agent.state,
      tools: headlessTools
        .filter((tool) => !tool.hidden)
        .map((tool) => tool.definition),
      context: continuation?.snapshot.context ?? [],
      forwardedProps: skill
        ? {
            ...(carried && typeof carried === "object" ? carried : {}),
            [PICKED_SKILL_PROP]: skill,
          }
        : carried,
      ...(continuation
        ? {
            resume: [
              {
                interruptId: continuation.snapshot.toolCallId,
                status: "resolved" as const,
                payload: continuation.result.content,
              },
            ],
          }
        : {}),
    };

    if (prepareRunInput) {
      try {
        runInput = await prepareRunInput(runInput, hostTurn);
      } catch {
        console.warn(
          JSON.stringify({
            type: "product-telemetry",
            reason: "headless_context_failed",
          }),
        );
      }
    }

    const activeRun = await acquireRunWithWait({
      store,
      runId: requestedRunId,
      threadId,
      agentId,
      actorUserId: ownerUserId,
      workerId,
      busyWaitMs,
      retryFirstMs: busyRetryFirstMs,
      retryMaxMs: busyRetryMaxMs,
      signal,
    });
    const runId = activeRun.id;
    runInput = { ...runInput, runId };

    if (turnMsg && !historicIds.has(turnMsg.id)) {
      try {
        await store.appendMessage({
          id: turnMsg.id,
          threadId,
          runId,
          role: "user",
          parts: messagePartsOf(turnMsg),
        });
      } catch (error) {
        await store
          .finishRunCas(
            runId,
            "failed",
            error instanceof Error
              ? error.message
              : "Failed to persist user message.",
          )
          .catch(() => {});
        throw error;
      }
    }

    const controller = new AbortController();
    let timedOut = false;
    let cancelled = false;
    let waitingSuspension: HeadlessToolSuspension | undefined;
    const chunks: string[] = [];

    const onExternalAbort = () => {
      cancelled = true;
      void onKnownStop?.(ownerUserId, runId, "cancelled").catch(() => {});
      if (!controller.signal.aborted) {
        controller.abort(new Error("The headless turn was cancelled."));
      }
    };
    signal?.addEventListener("abort", onExternalAbort, { once: true });
    if (signal?.aborted) onExternalAbort();

    const deadlineTimer = setTimeout(() => {
      timedOut = true;
      void onKnownStop?.(ownerUserId, runId, "timeout").catch(() => {});
      if (!controller.signal.aborted) {
        controller.abort(
          new Error(
            `The routine's turn was stopped after ${Math.round(turnTimeoutMs / 1000)}s.`,
          ),
        );
      }
    }, turnTimeoutMs);
    deadlineTimer.unref?.();

    const ctx: RunContext = options.resolveContext
      ? options.resolveContext(hostTurn, initiator)
      : buildDefaultRunContext(hostTurn, initiator, options);

    let result: Awaited<ReturnType<typeof runChannelTurn>>;
    try {
      result = await runTurnFn(
        ctx,
        {
          runId,
          workerId,
          messages: priorRecords,
          abortController: controller,
        },
        {
          store,
          streamBus,
          ...(heartbeatIntervalMs !== undefined ? { heartbeatIntervalMs } : {}),
          ...(options.onTurnComplete
            ? { onTurnComplete: options.onTurnComplete }
            : {}),
          generateId,
          resolveExecution: async ({ signal: runSignal }) => ({
            kind: "ag_ui_events" as const,
            allowBuiltInDockEvents: agent instanceof PiAgUiAgent,
            events: streamAgentEvents({
              agent,
              runInput,
              signal: runSignal,
              onWaiting: (suspension) => {
                waitingSuspension = suspension;
              },
              onText,
              chunks,
            }),
          }),
        },
      );
    } finally {
      clearTimeout(deadlineTimer);
      signal?.removeEventListener("abort", onExternalAbort);
    }

    if (timedOut) {
      throw new Error(
        `The routine's turn was stopped after ${Math.round(turnTimeoutMs / 1000)}s.`,
      );
    }
    if (cancelled) throw new Error("The headless turn was cancelled.");
    if (waitingSuspension) throw waitingSuspension;

    const carriedWaiting = agent.pendingInterrupts
      ?.map((interrupt) => interrupt.metadata?.[OPENBOT_WAITING_METADATA])
      .find(
        (value): value is HeadlessWaiting & { message?: string } =>
          Boolean(value) &&
          typeof value === "object" &&
          typeof (value as { kind?: unknown }).kind === "string",
      );
    if (carriedWaiting) {
      throw new HeadlessToolSuspension(
        carriedWaiting.message ?? "The turn is waiting for human input.",
        carriedWaiting,
      );
    }
    if (result.status === "failed") {
      throw new Error(result.error ?? "The routine's turn failed.");
    }
    if (result.status === "stopped") {
      throw new Error("The headless turn was stopped.");
    }
    if ((agent.pendingInterrupts?.length ?? 0) > 0) {
      throw new Error(
        "The turn stopped to ask a question, and a routine has nobody to ask.",
      );
    }

    const replyText = replyTextFromParts(result.parts) || chunks.join("\n\n");
    if (replyText.length === 0) throw new EmptyTurnError();

    const drawn = drawnComponentsFromParts(
      result.parts,
      components?.names ?? new Set(),
    );
    return drawn.length > 0 ? { replyText, components: drawn } : { replyText };
  };
}
