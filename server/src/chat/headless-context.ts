import { NOT_RUN_WHILE_WAITING } from "@openbot/shared/approval-outcomes";
import { NOT_SHOWN } from "@openbot/shared/component-markers";
import type { AuditInitiator } from "@openbot/toolkit/initiator";
import type { DrawnComponent, TurnRunner } from "@openbot/toolkit/turn-types";
import { type ChatStore, RunAlreadyActiveError } from "./store";
import type { ChannelMessagePart, ChannelRunRecord, RunContext } from "./types";

export type HeadlessContextKind = RunContext["kind"];
export type TurnRunnerInput = Parameters<TurnRunner>[0];

export type HeadlessMessage = NonNullable<TurnRunnerInput["userMessage"]>;
export type HeadlessToolDef = {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
};
export type HeadlessContextItem = { description: string; value: string };
export type HeadlessRunInput = {
  threadId: string;
  runId: string;
  state?: unknown;
  messages: HeadlessMessage[];
  tools: HeadlessToolDef[];
  context: HeadlessContextItem[];
  forwardedProps?: unknown;
  resume?: Array<{
    interruptId: string;
    status: "resolved" | "cancelled";
    payload?: unknown;
    reason?: string;
  }>;
};
export type HeadlessEventLike = { type: string; [key: string]: unknown };
export interface HeadlessAgentLike {
  threadId?: string;
  state: unknown;
  pendingInterrupts?: Array<{ metadata?: Record<string, unknown> }>;
  setMessages: (messages: HeadlessMessage[]) => void;
  setState: (state: unknown) => void;
  use: (...middlewares: never[]) => unknown;
  abortRun?: () => void;
  runAgent?: (
    parameters?: {
      runId?: string;
      tools?: HeadlessToolDef[];
      context?: HeadlessContextItem[];
      forwardedProps?: unknown;
      resume?: HeadlessRunInput["resume"];
    },
    subscriber?: {
      onEvent?: (params: { event: HeadlessEventLike }) => void;
    },
  ) => Promise<unknown>;
  run: (input: HeadlessRunInput) => {
    subscribe: (observer: {
      next?: (event: HeadlessEventLike) => void;
      error?: (err: unknown) => void;
      complete?: () => void;
    }) => { unsubscribe: () => void };
  };
}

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

export function buildDefaultRunContext(
  turn: TurnRunnerInput,
  initiator: AuditInitiator,
  options: {
    contextKind?: HeadlessContextKind;
    channelIdFor?: (turn: TurnRunnerInput) => string | undefined;
    groupIdFor?: (turn: TurnRunnerInput) => string | undefined;
    visibilityFor?: (turn: TurnRunnerInput) => string | undefined;
  },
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

export function notRunBeside(
  continuation: NonNullable<TurnRunnerInput["continuation"]>,
  thread: readonly HeadlessMessage[],
): HeadlessMessage[] {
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

export function messagePartsOf(message: HeadlessMessage): ChannelMessagePart[] {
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

export function drawnComponentsFromParts(
  parts: readonly ChannelMessagePart[],
  componentNames: ReadonlySet<string>,
): DrawnComponent[] {
  if (componentNames.size === 0) return [];
  const drawn: DrawnComponent[] = [];
  for (const part of parts) {
    if (!part.type.startsWith("tool-") || !("toolCallId" in part)) continue;
    if (part.state !== "output-available") continue;
    const name = part.type.slice("tool-".length);
    if (!componentNames.has(name) || isNotShownOutput(part.output)) continue;
    if (
      part.input &&
      typeof part.input === "object" &&
      !Array.isArray(part.input)
    ) {
      drawn.push({ name, args: part.input as Record<string, unknown> });
    }
  }
  return drawn;
}

export function replyTextFromParts(
  parts: readonly ChannelMessagePart[],
): string {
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

export async function acquireRunWithWait(input: {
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
