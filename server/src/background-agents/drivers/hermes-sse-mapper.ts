import { mapHermesApprovalChoices } from "./hermes/protocol";
import {
  asNonEmptyString,
  asNumber,
  asString,
  inferPermissionToolKind,
  isRecord,
} from "./shared/json-utils";
import type { BgAgentEvent } from "./types";

export {
  detectSupabotsMcpToolset,
  mapHermesApprovalChoices,
  mapPermissionReplyToHermesChoice,
} from "./hermes/protocol";

const SUBAGENT_INPUT_KEYS = [
  "goal",
  "model",
  "depth",
  "task_count",
  "task_index",
  "child_session_id",
  "preview",
] as const;

export function parseHermesUsageEvent(
  usage: unknown,
  model: string | undefined,
  ts: number,
): Extract<BgAgentEvent, { type: "usage" }> | null {
  if (!isRecord(usage)) return null;
  const inputTokens = asNumber(usage.input_tokens);
  const outputTokens = asNumber(usage.output_tokens);
  const cachedTokens =
    asNumber(usage.cache_read_tokens) ?? asNumber(usage.cached_tokens);
  const reasoningTokens = asNumber(usage.reasoning_tokens);
  const costUsd = asNumber(usage.cost_usd);
  const costUsdMicros =
    costUsd !== undefined ? Math.round(costUsd * 1_000_000) : undefined;

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedTokens === undefined &&
    reasoningTokens === undefined &&
    costUsdMicros === undefined
  ) {
    return null;
  }

  return {
    type: "usage",
    inputTokens,
    outputTokens,
    cachedTokens,
    reasoningTokens,
    costUsdMicros,
    model,
    ts,
  };
}

export interface HermesWatchState {
  currentSessionId: string;
  externalRunId: string;
  lastCursor?: string;
  terminalEmitted: boolean;
  toolSeq: number;
  activeToolsByName: Map<string, string[]>;
}

export function trackHermesSessionRotation(
  state: HermesWatchState,
  candidate: string | null | undefined,
  onEvent: (e: BgAgentEvent) => void,
  model?: string,
): void {
  const trimmed = candidate?.trim();
  if (trimmed && trimmed !== state.currentSessionId) {
    state.currentSessionId = trimmed;
    onEvent({
      type: "session.bound",
      externalSessionId: state.currentSessionId,
      externalRunId: state.externalRunId,
      model,
      ts: Date.now(),
    });
  }
}

export function emitHermesTerminalStatus(
  state: HermesWatchState,
  status: string | undefined,
  payload: Record<string, unknown>,
  model: string | undefined,
  ts: number,
  onEvent: (e: BgAgentEvent) => void,
): boolean {
  switch (status) {
    case "completed": {
      const usageEvent = parseHermesUsageEvent(payload.usage, model, ts);
      if (usageEvent) onEvent(usageEvent);
      onEvent({
        type: "run.terminal",
        outcome: "completed",
        summary: asString(payload.output),
        ts,
      });
      break;
    }
    case "failed":
      onEvent({
        type: "run.terminal",
        outcome: "failed",
        error:
          asNonEmptyString(payload.error) ??
          asNonEmptyString(payload.turn_exit_reason) ??
          "Hermes run failed",
        summary: asString(payload.output),
        ts,
      });
      break;
    case "cancelled":
    case "interrupted":
      onEvent({
        type: "run.terminal",
        outcome: "cancelled",
        error: asNonEmptyString(payload.error),
        ts,
      });
      break;
    default:
      return false;
  }
  state.terminalEmitted = true;
  return true;
}

function mapSubagentEvent(
  state: HermesWatchState,
  eventName: string,
  payload: Record<string, unknown>,
  seqCandidate: string | undefined,
  ts: number,
  onEvent: (e: BgAgentEvent) => void,
): void {
  const callId =
    asNonEmptyString(payload.subagent_id) ??
    asNonEmptyString(payload.delegation_id) ??
    asNonEmptyString(payload.child_session_id) ??
    `hermes-subagent-${seqCandidate ?? ++state.toolSeq}`;
  const subStatus = asNonEmptyString(payload.status)?.toLowerCase();
  const phase: "started" | "updated" | "completed" | "failed" =
    eventName === "subagent.start" || eventName === "subagent.started"
      ? "started"
      : eventName === "subagent.complete" || eventName === "subagent.completed"
        ? subStatus === "failed" || subStatus === "error"
          ? "failed"
          : "completed"
        : eventName === "subagent.failed" || eventName === "subagent.error"
          ? "failed"
          : "updated";

  const inputPayload: Record<string, unknown> = {};
  for (const key of SUBAGENT_INPUT_KEYS) {
    if (payload[key] !== undefined) inputPayload[key] = payload[key];
  }
  const output =
    asNonEmptyString(payload.summary) ??
    asNonEmptyString(payload.output_tail) ??
    asNonEmptyString(payload.preview);

  onEvent({
    type: "tool.activity",
    callId,
    name: asNonEmptyString(payload.tool) ?? "subagent",
    kind: "subagent",
    phase,
    input:
      phase === "started" && Object.keys(inputPayload).length > 0
        ? inputPayload
        : undefined,
    output: phase !== "started" ? output : undefined,
    ts,
  });
}

export function mapHermesSseEvent(
  state: HermesWatchState,
  eventName: string,
  payload: Record<string, unknown>,
  onEvent: (e: BgAgentEvent) => void,
  frameId?: string,
): void {
  const rawTs = asNumber(payload.timestamp);
  const ts =
    rawTs !== undefined
      ? Math.round(rawTs < 1e12 ? rawTs * 1000 : rawTs)
      : Date.now();

  const seqCandidate =
    frameId !== undefined && frameId !== ""
      ? frameId
      : payload.seq !== undefined && payload.seq !== null
        ? String(payload.seq)
        : undefined;
  if (seqCandidate !== undefined && seqCandidate !== state.lastCursor) {
    state.lastCursor = seqCandidate;
    onEvent({ type: "cursor", cursor: state.lastCursor, ts });
  }

  const payloadSessionId = asNonEmptyString(payload.session_id);
  const runtime = isRecord(payload.runtime) ? payload.runtime : undefined;
  const runtimeModel = runtime ? asNonEmptyString(runtime.model) : undefined;
  if (payloadSessionId) {
    trackHermesSessionRotation(state, payloadSessionId, onEvent, runtimeModel);
  }

  switch (eventName) {
    case "message.delta": {
      const delta = asString(payload.delta) ?? asString(payload.text);
      if (delta) onEvent({ type: "text.delta", channel: "output", delta, ts });
      break;
    }
    case "message.interim": {
      const text = asNonEmptyString(payload.text);
      if (payload.already_streamed !== true && text) {
        onEvent({ type: "text.delta", channel: "output", delta: text, ts });
      }
      break;
    }
    case "reasoning.available": {
      const text = asNonEmptyString(payload.text);
      if (text) {
        onEvent({ type: "text.delta", channel: "thought", delta: text, ts });
      }
      break;
    }
    case "tool.started": {
      const toolName = asNonEmptyString(payload.tool) ?? "tool";
      const callId =
        asNonEmptyString(payload.call_id) ??
        asNonEmptyString(payload.tool_call_id) ??
        `hermes-tool-${++state.toolSeq}`;
      const stack = state.activeToolsByName.get(toolName) ?? [];
      stack.push(callId);
      state.activeToolsByName.set(toolName, stack);
      const preview = asNonEmptyString(payload.preview);
      onEvent({
        type: "tool.activity",
        callId,
        name: toolName,
        phase: "started",
        input: preview ? { preview } : undefined,
        ts,
      });
      break;
    }
    case "tool.completed": {
      const toolName = asNonEmptyString(payload.tool) ?? "tool";
      const popped = state.activeToolsByName.get(toolName)?.pop();
      const callId =
        asNonEmptyString(payload.call_id) ??
        asNonEmptyString(payload.tool_call_id) ??
        popped ??
        `hermes-tool-${++state.toolSeq}`;
      onEvent({
        type: "tool.activity",
        callId,
        name: toolName,
        phase: payload.error ? "failed" : "completed",
        output: asString(payload.preview),
        ts,
      });
      break;
    }
    case "approval.request": {
      const requestId =
        asNonEmptyString(payload.request_id) ??
        asNonEmptyString(payload.id) ??
        `hermes-approval-${seqCandidate ?? ++state.toolSeq}`;
      const command = asNonEmptyString(payload.command);
      const toolName =
        asNonEmptyString(payload.tool) ??
        asNonEmptyString(payload.tool_name) ??
        "exec";
      const title =
        asNonEmptyString(payload.title) ??
        (command ? `Run command: ${command}` : "Hermes approval requested");
      onEvent({
        type: "status",
        status: "waiting_permission",
        label: title,
        ts,
      });
      onEvent({
        type: "permission.requested",
        requestId,
        toolName,
        kind: inferPermissionToolKind(toolName, {
          hasCommand: typeof payload.command === "string",
        }),
        title,
        command,
        filePath:
          asNonEmptyString(payload.file_path) ?? asNonEmptyString(payload.path),
        rawInput: payload,
        options: mapHermesApprovalChoices(payload.choices),
        ts,
      });
      break;
    }
    case "approval.responded":
      onEvent({
        type: "status",
        status: "running",
        label: "Approval resolved",
        ts,
      });
      break;
    case "run.steered":
      onEvent({ type: "status", status: "running", label: "Steered", ts });
      break;
    case "run.completed":
    case "run.failed":
    case "run.cancelled":
    case "run.interrupted":
      emitHermesTerminalStatus(
        state,
        eventName.slice(4),
        payload,
        runtimeModel,
        ts,
        onEvent,
      );
      break;
    default:
      if (eventName.startsWith("subagent.")) {
        mapSubagentEvent(state, eventName, payload, seqCandidate, ts, onEvent);
      }
      break;
  }
}
