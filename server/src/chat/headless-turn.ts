/**
 * Headless turn adapter backed directly by `runChannelTurn` + `chatStore` + `chatStreamBus`.
 *
 * Replaces `IntelligenceAgentRunner` and `toolkit/src/run-turn.ts` for every background caller
 * (routines, responsibilities, approval continuations, groups, proactive check-ins, wake-ups,
 * subagents, delivery, and tasks) with zero Phoenix `/runner/websocket` dependency.
 */
import { randomUUID } from "node:crypto";
import {
  type AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { NOT_RUN_WHILE_WAITING } from "@openbot/shared/approval-outcomes";
import { NOT_SHOWN } from "@openbot/shared/component-markers";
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
  type DrawnComponent,
  EmptyTurnError,
  PICKED_SKILL_PROP,
  type TurnRunner,
} from "@openbot/toolkit/turn-types";
import { PiAgUiAgent } from "../runtime/pi-agent";
import { toAgUiMessages } from "./pause-tools";
import { type ChatRunnerDeps, runChannelTurn } from "./runner";
import { type ChatStore, RunAlreadyActiveError } from "./store";
import type { StreamBus } from "./stream-bus";
import type { ChannelMessagePart, ChannelRunRecord, RunContext } from "./types";

export { EmptyTurnError };

export type HeadlessContextKind = RunContext["kind"];

export type TurnRunnerInput = Parameters<TurnRunner>[0];

export type ChatTurnRunnerOptions = {
  store: ChatStore;
  streamBus: StreamBus;
  workerId: string;
  /** Checked before anything else; preserves Bot pause guard and enterprise controls. */
  admission: TurnAdmission;
  /** Optional explicit RunContext kind for this runner (defaults from initiator/continuation/telemetry). */
  contextKind?: HeadlessContextKind;
  /** Optional override to derive the discriminated RunContext (e.g. groupId/visibility/channelId). */
  resolveContext?: (
    turn: TurnRunnerInput,
    initiator: AuditInitiator,
  ) => RunContext;
  /** Optional channelId / groupId / visibility metadata attached to derived RunContext. */
  channelIdFor?: (turn: TurnRunnerInput) => string | undefined;
  groupIdFor?: (turn: TurnRunnerInput) => string | undefined;
  visibilityFor?: (turn: TurnRunnerInput) => string | undefined;
  /** Build the owner's agent for this turn. */
  buildAgentFor: (input: {
    ownerUserId: string;
    agentId: string;
    initiator: AuditInitiator;
    depth?: number;
  }) => Promise<AbstractAgent>;
  /** Extra server-side headless tools for this turn (computer tools, responsibility tools, etc.). */
  toolsForTurn?: (input: {
    ownerUserId: string;
    agentId: string;
    initiator: AuditInitiator;
    threadId: string;
    runId: string;
  }) => Promise<HeadlessTool[]>;
  /** Governed gallery components executed server-side in a single pass. */
  components?: ComponentCatalog;
  /** Maximum runtime for a single turn before aborting. */
  turnTimeoutMs?: number;
  /** How long to wait/retry on `RunAlreadyActiveError` before throwing it. */
  busyWaitMs?: number;
  busyRetryFirstMs?: number;
  busyRetryMaxMs?: number;
  heartbeatIntervalMs?: number;
  /** Optional telemetry enrichment hook before executing the agent. */
  prepareRunInput?: (
    input: RunAgentInput,
    turn: TurnRunnerInput,
  ) => Promise<RunAgentInput>;
  /** Called when a turn is cancelled or times out. */
  onKnownStop?: (
    actorUserId: string,
    runId: string,
    outcome: "cancelled" | "timeout",
  ) => Promise<void>;
  /** Optional override for tests to inspect the exact `RunContext` handed to `runChannelTurn`. */
  runTurnFn?: typeof runChannelTurn;
  /** Optional fire-and-forget hook invoked after each turn persists and finishes. */
  onTurnComplete?: ChatRunnerDeps["onTurnComplete"];
  generateId?: () => string;
};

const DEFAULT_BUSY_WAIT_MS = 30_000;
const DEFAULT_BUSY_RETRY_FIRST_MS = 250;
const DEFAULT_BUSY_RETRY_MAX_MS = 2_000;

function extractOrigin(initiator: AuditInitiator): AuditInitiator | undefined {
  if (initiator.kind === "handoff" || initiator.kind === "background_agent") {
    return initiator.origin;
  }
  return undefined;
}

function inferContextKind(
  turn: TurnRunnerInput,
  initiator: AuditInitiator,
): HeadlessContextKind {
  if (turn.continuation) return "approval_resume";
  if (turn.telemetry?.trigger === "subagent") return "subagent";
  if (initiator.kind === "background_agent") return "background_agent_callback";
  if (initiator.kind === "responsibility") return "responsibility";
  if (initiator.kind === "handoff") return "handoff";
  if (initiator.kind === "routine") return "routine";
  if (turn.telemetry?.surface === "external_channel") return "delivery";
  return "routine";
}

function buildDefaultRunContext(
  turn: TurnRunnerInput,
  initiator: AuditInitiator,
  options: Pick<
    ChatTurnRunnerOptions,
    "contextKind" | "channelIdFor" | "groupIdFor" | "visibilityFor"
  >,
): RunContext {
  const kind = options.contextKind ?? inferContextKind(turn, initiator);
  const channelId = options.channelIdFor?.(turn);
  const groupId = options.groupIdFor?.(turn);
  const visibility = options.visibilityFor?.(turn);
  const origin = extractOrigin(initiator);
  const parentRunId =
    turn.telemetry?.parentRunId ?? turn.continuation?.snapshot.runId;

  const base = {
    threadId: turn.threadId,
    ...(channelId ? { channelId } : {}),
    ...(groupId ? { groupId } : {}),
    ...(visibility ? { visibility } : {}),
    ...(parentRunId ? { parentRunId } : {}),
    ...(origin ? { origin } : {}),
    ...(turn.depth !== undefined ? { handoffDepth: turn.depth } : {}),
    agentId: turn.agentId,
    actorUserId: turn.ownerUserId,
    initiator,
  };

  switch (kind) {
    case "chat":
      return {
        ...base,
        kind: "chat",
        actorUserId: turn.ownerUserId,
        initiator: { kind: "person" },
      };
    case "voice":
      return {
        ...base,
        kind: "voice",
        actorUserId: turn.ownerUserId,
        initiator: { kind: "person" },
      };
    case "routine":
      return {
        ...base,
        kind: "routine",
        routineId: turn.routineId,
        routineRunId: turn.runId,
        initiator:
          initiator.kind === "routine"
            ? initiator
            : { kind: "routine", id: turn.routineId },
      };
    case "responsibility":
      return {
        ...base,
        kind: "responsibility",
        responsibilityId: turn.routineId,
        responsibilityRunId: turn.runId,
        initiator:
          initiator.kind === "responsibility"
            ? initiator
            : { kind: "responsibility", id: turn.routineId },
      };
    case "approval_resume":
      return {
        ...base,
        kind: "approval_resume",
        actorUserId: turn.ownerUserId,
        approvalId: turn.continuation?.snapshot.toolCallId ?? turn.routineId,
        resumedToolCallId: turn.continuation?.snapshot.toolCallId ?? "",
        initiator,
      };
    case "handoff":
      return {
        ...base,
        kind: "handoff",
        fromAgentId: initiator.kind === "handoff" ? initiator.id : turn.agentId,
        handoffDepth: turn.depth ?? 1,
        sourceThreadId: turn.threadId,
        sourceRunId: turn.telemetry?.parentRunId,
        initiator:
          initiator.kind === "handoff"
            ? initiator
            : { kind: "handoff", id: turn.agentId, origin: initiator },
      };
    case "group":
      return {
        ...base,
        kind: "group",
        channelId: channelId ?? groupId ?? turn.threadId,
        groupId: groupId ?? channelId,
        speakerAgentIds: [turn.agentId],
        mentionTriggered: (turn.depth ?? 0) > 0,
        initiator,
      };
    case "proactive":
      return {
        ...base,
        kind: "proactive",
        proactiveItemId: turn.routineId,
        initiator,
      };
    case "subagent":
      return {
        ...base,
        kind: "subagent",
        parentAgentId: turn.agentId,
        parentRunId: turn.telemetry?.parentRunId ?? turn.routineId,
        handoffDepth: turn.depth ?? 1,
        initiator,
      };
    case "delivery":
      return {
        ...base,
        kind: "delivery",
        transport: turn.telemetry?.surface ?? "external_channel",
        externalThreadId: turn.threadId,
        externalMessageId: turn.userMessage?.id,
        initiator,
      };
    case "background_agent_callback": {
      const bgInit =
        initiator.kind === "background_agent"
          ? initiator
          : {
              kind: "background_agent" as const,
              id: turn.routineId,
              ...(origin ? { origin } : {}),
            };
      return {
        ...base,
        kind: "background_agent_callback",
        backgroundAgentId: bgInit.id,
        bgSessionId: bgInit.sessionId ?? turn.routineId,
        ...(turn.runId ? { bgRunId: turn.runId } : {}),
        handoffDepth: turn.depth ?? 1,
        initiator: bgInit,
      };
    }
  }
}

function notRunBeside(
  continuation: NonNullable<TurnRunnerInput["continuation"]>,
  thread: readonly Message[],
): Message[] {
  const { messages, toolCallId } = continuation.snapshot;
  const asked = messages.find(
    (message) =>
      message.role === "assistant" &&
      message.toolCalls?.some((call) => call.id === toolCallId),
  );
  if (asked?.role !== "assistant") return [];
  const answered = new Set(
    messages.flatMap((message) =>
      message.role === "tool" ? [message.toolCallId] : [],
    ),
  );
  const held = new Map(
    thread.flatMap((message) =>
      message.role === "tool" ? [[message.toolCallId, message] as const] : [],
    ),
  );
  return (asked.toolCalls ?? [])
    .filter((call) => call.id !== toolCallId && !answered.has(call.id))
    .map(
      (call) =>
        held.get(call.id) ?? {
          id: `${continuation.messageId}:${call.id}`,
          role: "tool" as const,
          toolCallId: call.id,
          content: NOT_RUN_WHILE_WAITING,
          error: NOT_RUN_WHILE_WAITING,
        },
    );
}

function messagePartsOf(message: Message): ChannelMessagePart[] {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") {
    return [{ type: "text", text: content, state: "done" }];
  }
  if (Array.isArray(content)) {
    const parts: ChannelMessagePart[] = [];
    for (const item of content) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (record.type === "text" && typeof record.text === "string") {
        parts.push({ type: "text", text: record.text, state: "done" });
      }
    }
    return parts.length > 0
      ? parts
      : [{ type: "text", text: "", state: "done" }];
  }
  return [{ type: "text", text: "", state: "done" }];
}

function isNotShownOutput(output: unknown): boolean {
  if (typeof output === "string") return output.startsWith(NOT_SHOWN);
  if (
    output &&
    typeof output === "object" &&
    "raw" in output &&
    typeof (output as { raw?: unknown }).raw === "string"
  ) {
    return (output as { raw: string }).raw.startsWith(NOT_SHOWN);
  }
  return false;
}

function drawnComponentsFromParts(
  parts: readonly ChannelMessagePart[],
  componentNames: ReadonlySet<string>,
): DrawnComponent[] {
  if (componentNames.size === 0) return [];
  const drawn: DrawnComponent[] = [];
  for (const part of parts) {
    if (!part.type.startsWith("tool-") || !("toolCallId" in part)) continue;
    if (part.state !== "output-available") continue;
    const name = part.type.slice("tool-".length);
    if (!componentNames.has(name)) continue;
    if (isNotShownOutput(part.output)) continue;
    const input = part.input;
    if (input && typeof input === "object" && !Array.isArray(input)) {
      drawn.push({ name, args: input as Record<string, unknown> });
    }
  }
  return drawn;
}

function replyTextFromParts(parts: readonly ChannelMessagePart[]): string {
  return parts
    .flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
    .join("\n\n");
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("The headless turn was cancelled."));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("The headless turn was cancelled."));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function acquireRunWithWait(input: {
  store: ChatStore;
  runId: string;
  threadId: string;
  agentId: string;
  actorUserId: string;
  workerId: string;
  busyWaitMs: number;
  retryFirstMs: number;
  retryMaxMs: number;
  signal?: AbortSignal;
}): Promise<ChannelRunRecord> {
  const giveUpAt = Date.now() + Math.max(0, input.busyWaitMs);
  let delayMs = Math.max(10, input.retryFirstMs);
  for (;;) {
    if (input.signal?.aborted) {
      throw new Error("The headless turn was cancelled.");
    }
    try {
      return await input.store.startRun({
        id: input.runId,
        threadId: input.threadId,
        agentId: input.agentId,
        actorUserId: input.actorUserId,
        workerId: input.workerId,
      });
    } catch (error) {
      if (!(error instanceof RunAlreadyActiveError)) throw error;
      const left = giveUpAt - Date.now();
      if (left <= 0) throw error;
      await sleepAbortable(Math.min(delayMs, left), input.signal);
      delayMs = Math.min(delayMs * 2, Math.max(delayMs, input.retryMaxMs));
    }
  }
}

/**
 * Bridges an AG-UI `AbstractAgent` run into an async iterable of raw AG-UI events,
 * preserving `HeadlessToolsMiddleware`, `agent.messages`, `onEvent` wrappers, and
 * capturing `openbot.headless.waiting` suspensions and `onText` progress deltas.
 */
export function streamAgentEvents(input: {
  agent: AbstractAgent;
  runInput: RunAgentInput;
  signal: AbortSignal;
  onWaiting: (suspension: HeadlessToolSuspension) => void;
  onText?: (text: string) => void;
  chunks: string[];
}): AsyncIterable<Record<string, unknown> & { type?: unknown }> {
  const { agent, runInput, signal, onWaiting, onText, chunks } = input;
  return {
    async *[Symbol.asyncIterator]() {
      const queue: Array<Record<string, unknown> & { type?: unknown }> = [];
      let done = false;
      let failure: unknown = null;
      let notify: (() => void) | null = null;
      let currentText = "";
      let unsubscribe: (() => void) | undefined;

      const wake = () => {
        const fn = notify;
        notify = null;
        fn?.();
      };

      const handleEvent = (raw: BaseEvent) => {
        if (
          raw.type === EventType.CUSTOM &&
          "name" in raw &&
          raw.name === "openbot.headless.waiting"
        ) {
          const value = raw.value as HeadlessWaiting & { message?: string };
          onWaiting(
            new HeadlessToolSuspension(
              value.message ?? "The turn is waiting for human input.",
              value,
            ),
          );
        }
        if (raw.type === EventType.TEXT_MESSAGE_START) {
          currentText = "";
        } else if (raw.type === EventType.TEXT_MESSAGE_CONTENT) {
          const delta =
            "delta" in raw && typeof raw.delta === "string" ? raw.delta : "";
          currentText += delta;
          if (onText && delta) {
            onText([...chunks, currentText].join("\n\n"));
          }
        } else if (raw.type === EventType.TEXT_MESSAGE_END) {
          if (currentText.length > 0) chunks.push(currentText);
          currentText = "";
        }
        queue.push(
          raw as unknown as Record<string, unknown> & { type?: unknown },
        );
        wake();
      };

      const onAbort = () => {
        try {
          agent.abortRun?.();
        } catch {
          // Ignore abort errors so the loop exits cleanly.
        }
        unsubscribe?.();
        done = true;
        wake();
      };
      signal.addEventListener("abort", onAbort, { once: true });

      if (typeof agent.runAgent === "function") {
        void agent
          .runAgent(
            {
              runId: runInput.runId,
              tools: runInput.tools,
              context: runInput.context,
              forwardedProps: runInput.forwardedProps,
              ...(runInput.resume ? { resume: runInput.resume } : {}),
            },
            {
              onEvent: ({ event }) => {
                handleEvent(event);
              },
            },
          )
          .then(
            () => {
              done = true;
              wake();
            },
            (err) => {
              failure = err;
              done = true;
              wake();
            },
          );
      } else {
        const sub = agent.run(runInput).subscribe({
          next: (event) => handleEvent(event),
          error: (err) => {
            failure = err;
            done = true;
            wake();
          },
          complete: () => {
            done = true;
            wake();
          },
        });
        unsubscribe = () => sub.unsubscribe();
      }

      try {
        while (true) {
          while (queue.length > 0) {
            const next = queue.shift();
            if (next) yield next;
          }
          if (failure !== null) throw failure;
          if (done) break;
          await new Promise<void>((resolve) => {
            notify = resolve;
          });
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
        unsubscribe?.();
      }
    },
  };
}

/**
 * Creates a `TurnRunner` backed by `runChannelTurn` + `chatStore` + `chatStreamBus`.
 */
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

    // 1. Read prior history from Postgres `channel_messages` before acquiring the run lock.
    const priorRecords = await store.listMessages(threadId);
    const historicIds = new Set(priorRecords.map((msg) => msg.id));
    const seeded = sanitizeSeededHistory(toAgUiMessages(priorRecords));

    const turnMsg: Message | undefined = continuation
      ? undefined
      : (userMessage ??
        ({
          id: generateId(),
          role: "user",
          content: frameFiring(instruction),
        } as Message));

    const messages: Message[] = continuation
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

    // 2. Build agent and headless tools before locking the thread.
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
      agent.use(new HeadlessToolsMiddleware(headlessTools, initiator));
    }
    if (signal?.aborted) throw new Error("The headless turn was cancelled.");

    const carried = continuation?.snapshot.forwardedProps;
    let runInput: RunAgentInput = {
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

    // 3. Acquire the single-active-run Postgres lock (waiting briefly if busy).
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

    // 4. Persist the user message (idempotent on retries) before invoking runChannelTurn.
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

    // 5. Wire abort/timeout controller and build the discriminated RunContext.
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

    // 6. Settle outcome identically to TurnRunner contract (lock is already released).
    if (timedOut) {
      throw new Error(
        `The routine's turn was stopped after ${Math.round(turnTimeoutMs / 1000)}s.`,
      );
    }
    if (cancelled) {
      throw new Error("The headless turn was cancelled.");
    }
    if (waitingSuspension) {
      throw waitingSuspension;
    }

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
    if (replyText.length === 0) {
      throw new EmptyTurnError();
    }

    const drawn = drawnComponentsFromParts(
      result.parts,
      components?.names ?? new Set(),
    );
    return drawn.length > 0 ? { replyText, components: drawn } : { replyText };
  };
}
