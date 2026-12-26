import {
  asNonEmptyString,
  asNumber,
  asString,
  isRecord,
} from "../shared/json-utils";
import type { BgAgentEvent } from "../types";
import { extractOpenClawMessageText, stringifyCompact } from "./crypto";
import { emitOpenResponsesUsage } from "./http-sse";
import type { WsEventFrame } from "./ws-handshake";

export interface OpenClawWsRequester {
  request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>>;
}

export interface OpenClawWsWatchState {
  externalSessionId: string;
  externalRunId: string;
  lastCursor?: string;
  accumulatedText: string;
  terminalEmitted: boolean;
  consecutiveReconnects: number;
  toolSeq: number;
}

const APPROVAL_EVENTS = new Set([
  "exec.approval",
  "exec.approval.requested",
  "exec.approval.request",
]);

const TOOL_PHASES: Record<
  string,
  "started" | "updated" | "completed" | "failed"
> = {
  start: "started",
  started: "started",
  call: "started",
  update: "updated",
  updated: "updated",
  progress: "updated",
  error: "failed",
  failed: "failed",
};

const APPROVAL_OPTIONS = [
  { id: "allow-once", label: "Allow once", kind: "allow_once" as const },
  { id: "allow-always", label: "Always allow", kind: "allow_always" as const },
  { id: "deny", label: "Deny", kind: "deny" as const },
];

function pickStr(...values: unknown[]): string | undefined {
  for (const v of values) {
    const s = asNonEmptyString(v);
    if (s) return s;
  }
  return undefined;
}

function asCursorStr(value: unknown): string | undefined {
  return value !== undefined && value !== null ? String(value) : undefined;
}

function emitTerminal(
  state: OpenClawWsWatchState,
  onEvent: (e: BgAgentEvent) => void,
  outcome: "completed" | "failed" | "cancelled",
  ts: number,
  extra?: { summary?: string; error?: string },
): void {
  onEvent({ type: "run.terminal", outcome, ...extra, ts });
  state.terminalEmitted = true;
}

function emitDelta(
  state: OpenClawWsWatchState,
  channel: "output" | "thought",
  delta: string,
  ts: number,
  onEvent: (e: BgAgentEvent) => void,
): void {
  if (!delta) return;
  if (channel === "output") state.accumulatedText += delta;
  onEvent({ type: "text.delta", channel, delta, ts });
}

export function advanceOpenClawCursor(
  state: OpenClawWsWatchState,
  candidate: string | undefined,
  ts: number,
  onEvent: (e: BgAgentEvent) => void,
): void {
  if (candidate && candidate !== state.lastCursor) {
    state.lastCursor = candidate;
    onEvent({ type: "cursor", cursor: state.lastCursor, ts });
  }
}

function handleChatEvent(
  state: OpenClawWsWatchState,
  payload: Record<string, unknown>,
  ts: number,
  onEvent: (e: BgAgentEvent) => void,
): void {
  const chatState = (
    pickStr(payload.state, payload.kind, payload.status) ?? ""
  ).toLowerCase();

  if (chatState === "delta") {
    const delta =
      asString(payload.delta) ??
      asString(payload.text) ??
      extractOpenClawMessageText(payload.message) ??
      "";
    emitDelta(state, "output", delta, ts, onEvent);
  } else if (chatState === "final" || chatState === "completed") {
    const summary =
      asString(payload.text) ??
      extractOpenClawMessageText(payload.message) ??
      (state.accumulatedText || undefined);
    emitOpenResponsesUsage(
      payload.usage,
      asNonEmptyString(payload.model),
      ts,
      onEvent,
    );
    emitTerminal(state, onEvent, "completed", ts, { summary });
  } else if (chatState === "aborted" || chatState === "cancelled") {
    emitTerminal(state, onEvent, "cancelled", ts, {
      error: pickStr(payload.reason, payload.error),
    });
  } else if (chatState === "error" || chatState === "failed") {
    emitTerminal(state, onEvent, "failed", ts, {
      error:
        pickStr(payload.errorMessage, payload.error) ??
        "OpenClaw chat run failed",
    });
  }
}

function handleAgentEvent(
  state: OpenClawWsWatchState,
  payload: Record<string, unknown>,
  ts: number,
  onEvent: (e: BgAgentEvent) => void,
): void {
  const stream = (asNonEmptyString(payload.stream) ?? "").toLowerCase();
  const data = isRecord(payload.data) ? payload.data : payload;
  const textDelta = asString(data.delta) ?? asString(data.text) ?? "";

  if (stream === "assistant") {
    emitDelta(state, "output", textDelta, ts, onEvent);
  } else if (stream === "thinking" || stream === "reasoning") {
    emitDelta(state, "thought", textDelta, ts, onEvent);
  } else if (stream === "tool") {
    const rawPhase = (
      pickStr(data.phase, data.state) ?? "started"
    ).toLowerCase();
    const callId =
      pickStr(data.toolCallId, data.callId, data.id) ??
      `openclaw-tool-${++state.toolSeq}`;
    const outputVal = data.output !== undefined ? data.output : data.result;
    onEvent({
      type: "tool.activity",
      callId,
      name: pickStr(data.name, data.tool) ?? "tool",
      kind: asNonEmptyString(data.kind),
      phase: TOOL_PHASES[rawPhase] ?? "completed",
      input: data.args ?? data.input,
      output: outputVal !== undefined ? stringifyCompact(outputVal) : undefined,
      ts,
    });
  } else if (stream === "lifecycle") {
    const phase = (pickStr(data.phase, payload.phase) ?? "").toLowerCase();
    if (phase === "start" || phase === "started") {
      onEvent({ type: "status", status: "running", ts });
    } else if (phase === "error" || phase === "failed") {
      emitTerminal(state, onEvent, "failed", ts, {
        error:
          pickStr(data.error, payload.error) ??
          "OpenClaw agent lifecycle error",
      });
    } else if (phase === "aborted" || phase === "cancelled") {
      emitTerminal(state, onEvent, "cancelled", ts, {
        error: pickStr(data.reason, data.error),
      });
    } else if (phase === "end" && data.terminal === true) {
      emitTerminal(state, onEvent, "completed", ts, {
        summary:
          pickStr(data.summary, data.output) ??
          (state.accumulatedText || undefined),
      });
    }
  }
}

function handleApprovalEvent(
  state: OpenClawWsWatchState,
  payload: Record<string, unknown>,
  ts: number,
  onEvent: (e: BgAgentEvent) => void,
): void {
  const requestId =
    pickStr(payload.id, payload.requestId, payload.approvalId) ??
    `openclaw-approval-${++state.toolSeq}`;
  const command = asNonEmptyString(payload.command);
  const title =
    asNonEmptyString(payload.title) ??
    (command ? `Run command: ${command}` : "OpenClaw exec approval");
  onEvent({ type: "status", status: "waiting_permission", label: title, ts });
  onEvent({
    type: "permission.requested",
    requestId,
    toolName: pickStr(payload.toolName, payload.tool) ?? "exec",
    kind: "command",
    title,
    command,
    filePath: pickStr(payload.cwd, payload.filePath),
    rawInput: payload,
    options: APPROVAL_OPTIONS.map((o) => ({ ...o })),
    ts,
  });
}

export function handleOpenClawWsEvent(
  state: OpenClawWsWatchState,
  frame: WsEventFrame,
  onEvent: (e: BgAgentEvent) => void,
): boolean {
  const { event, payload } = frame;
  const frameRunId = asNonEmptyString(payload.runId);
  const frameSessionKey = asNonEmptyString(payload.sessionKey);

  if (frameRunId && frameRunId !== state.externalRunId) return false;
  if (frameSessionKey && frameSessionKey !== state.externalSessionId) {
    return false;
  }
  if (event !== "chat" && event !== "agent" && !APPROVAL_EVENTS.has(event)) {
    return false;
  }

  state.consecutiveReconnects = 0;

  const ts = asNumber(payload.ts) ?? Date.now();
  const cursor =
    asCursorStr(payload.seq) ??
    asCursorStr(payload.ts) ??
    asNonEmptyString(payload.id);
  advanceOpenClawCursor(state, cursor, ts, onEvent);

  if (event === "chat") handleChatEvent(state, payload, ts, onEvent);
  else if (event === "agent") handleAgentEvent(state, payload, ts, onEvent);
  else handleApprovalEvent(state, payload, ts, onEvent);
  return true;
}

export async function recoverOpenClawViaChatHistory(
  client: OpenClawWsRequester,
  state: OpenClawWsWatchState,
  rpcTimeoutMs: number,
  onEvent: (e: BgAgentEvent) => void,
): Promise<boolean> {
  let history: Record<string, unknown>;
  try {
    history = await client.request(
      "chat.history",
      {
        sessionKey: state.externalSessionId,
        ...(state.lastCursor ? { after: state.lastCursor } : {}),
      },
      rpcTimeoutMs,
    );
  } catch {
    return false;
  }

  const rawItems: unknown[] =
    (Array.isArray(history.messages) && history.messages) ||
    (Array.isArray(history.history) && history.history) ||
    (Array.isArray(history.items) && history.items) ||
    [];

  const cursorNum = state.lastCursor ? Number(state.lastCursor) : Number.NaN;
  let matchedText: string | undefined;
  let matchedStatus: string | undefined;
  let matchedError: string | undefined;
  let matchedTs = Date.now();

  for (const entry of rawItems) {
    if (!isRecord(entry)) continue;
    const role = asNonEmptyString(entry.role)?.toLowerCase();
    if (role && role !== "assistant") continue;

    const entryRunId = asNonEmptyString(entry.runId);
    const entryTs = asNumber(entry.ts) ?? asNumber(entry.timestamp);
    const isNewerThanCursor =
      !entryRunId &&
      !Number.isNaN(cursorNum) &&
      entryTs !== undefined &&
      entryTs > cursorNum;
    if (
      entryRunId !== state.externalRunId &&
      !isNewerThanCursor &&
      (entryRunId || state.lastCursor)
    ) {
      continue;
    }

    const text = extractOpenClawMessageText(entry);
    if (text) matchedText = text;
    matchedStatus =
      pickStr(entry.status, entry.state) ??
      (entry.final === true ? "completed" : matchedStatus);
    matchedError = asNonEmptyString(entry.error) ?? matchedError;
    if (entryTs !== undefined) {
      matchedTs = entryTs;
      advanceOpenClawCursor(state, String(entryTs), entryTs, onEvent);
    }
  }

  const effectiveStatus = (
    matchedStatus ??
    asNonEmptyString(history.status) ??
    ""
  ).toLowerCase();

  if (effectiveStatus === "failed" || effectiveStatus === "error") {
    emitTerminal(state, onEvent, "failed", matchedTs, {
      error:
        matchedError ??
        asNonEmptyString(history.error) ??
        "OpenClaw run failed (recovered via chat.history)",
      summary: matchedText,
    });
    return true;
  }

  if (effectiveStatus === "aborted" || effectiveStatus === "cancelled") {
    emitTerminal(state, onEvent, "cancelled", matchedTs, {
      error: matchedError,
      summary: matchedText,
    });
    return true;
  }

  if (
    matchedText &&
    (effectiveStatus === "" ||
      effectiveStatus === "completed" ||
      effectiveStatus === "final" ||
      effectiveStatus === "idle")
  ) {
    if (matchedText !== state.accumulatedText) {
      const delta = matchedText.startsWith(state.accumulatedText)
        ? matchedText.slice(state.accumulatedText.length)
        : matchedText;
      if (delta) {
        state.accumulatedText = matchedText;
        onEvent({
          type: "text.delta",
          channel: "output",
          delta,
          ts: matchedTs,
        });
      }
    }
    emitTerminal(state, onEvent, "completed", matchedTs, {
      summary: matchedText,
    });
    return true;
  }

  return false;
}
