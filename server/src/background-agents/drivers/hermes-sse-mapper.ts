import {
  asNonEmptyString,
  asNumber,
  inferPermissionToolKind,
  isRecord,
} from "./shared/json-utils";
import type { BgAgentEvent, PermissionReply } from "./types";

export function detectSupabotsMcpToolset(payload: unknown): boolean {
  const items: unknown[] = Array.isArray(payload)
    ? payload
    : isRecord(payload)
      ? Array.isArray(payload.data)
        ? payload.data
        : Array.isArray(payload.toolsets)
          ? payload.toolsets
          : []
      : [];

  for (const item of items) {
    if (typeof item === "string") {
      if (item === "mcp_supabots" || item.startsWith("mcp_supabots_")) {
        return true;
      }
      continue;
    }
    if (!isRecord(item)) continue;
    if (item.enabled === false || item.configured === false) continue;
    const name = asNonEmptyString(item.name);
    if (name && (name === "mcp_supabots" || name.startsWith("mcp_supabots_"))) {
      return true;
    }
    if (Array.isArray(item.tools)) {
      for (const tool of item.tools) {
        if (typeof tool === "string" && tool.startsWith("mcp_supabots_")) {
          return true;
        }
      }
    }
  }

  if (isRecord(payload) && Array.isArray(payload.tools)) {
    for (const tool of payload.tools) {
      if (typeof tool === "string" && tool.startsWith("mcp_supabots_")) {
        return true;
      }
    }
  }

  return false;
}

export function mapHermesApprovalChoices(rawChoices: unknown): Array<{
  id: string;
  label: string;
  kind: "allow_once" | "allow_always" | "deny";
}> {
  const list = Array.isArray(rawChoices)
    ? rawChoices.filter((c): c is string => typeof c === "string")
    : ["once", "session", "always", "deny"];

  const mapped: Array<{
    id: string;
    label: string;
    kind: "allow_once" | "allow_always" | "deny";
  }> = [];

  for (const choice of list) {
    switch (choice) {
      case "once":
        mapped.push({ id: "once", label: "Allow once", kind: "allow_once" });
        break;
      case "session":
        mapped.push({
          id: "session",
          label: "Allow for session",
          kind: "allow_always",
        });
        break;
      case "always":
        mapped.push({
          id: "always",
          label: "Always allow",
          kind: "allow_always",
        });
        break;
      case "deny":
        mapped.push({ id: "deny", label: "Deny", kind: "deny" });
        break;
      default:
        mapped.push({
          id: choice,
          label: choice,
          kind: choice.includes("deny") ? "deny" : "allow_once",
        });
        break;
    }
  }

  if (mapped.length === 0) {
    return [
      { id: "once", label: "Allow once", kind: "allow_once" },
      { id: "deny", label: "Deny", kind: "deny" },
    ];
  }
  return mapped;
}

export function mapPermissionReplyToHermesChoice(
  reply: PermissionReply,
): string {
  if (reply.decision === "deny" || reply.decision === "cancel") {
    return "deny";
  }
  if (
    reply.optionId === "once" ||
    reply.optionId === "session" ||
    reply.optionId === "always" ||
    reply.optionId === "deny"
  ) {
    return reply.optionId;
  }
  switch (reply.decision) {
    case "allow_once":
      return "once";
    case "allow_session":
      return "session";
    case "allow_always":
      return "always";
  }
}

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
      ? rawTs < 1e12
        ? Math.round(rawTs * 1000)
        : Math.round(rawTs)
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
      const delta =
        typeof payload.delta === "string"
          ? payload.delta
          : typeof payload.text === "string"
            ? payload.text
            : undefined;
      if (delta) {
        onEvent({ type: "text.delta", channel: "output", delta, ts });
      }
      break;
    }
    case "message.interim": {
      if (
        payload.already_streamed !== true &&
        typeof payload.text === "string" &&
        payload.text.length > 0
      ) {
        onEvent({
          type: "text.delta",
          channel: "output",
          delta: payload.text,
          ts,
        });
      }
      break;
    }
    case "reasoning.available": {
      if (typeof payload.text === "string" && payload.text.length > 0) {
        onEvent({
          type: "text.delta",
          channel: "thought",
          delta: payload.text,
          ts,
        });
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
      const stack = state.activeToolsByName.get(toolName);
      const popped = stack?.pop();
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
        output:
          typeof payload.preview === "string" ? payload.preview : undefined,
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
    case "approval.responded": {
      onEvent({
        type: "status",
        status: "running",
        label: "Approval resolved",
        ts,
      });
      break;
    }
    case "run.steered": {
      onEvent({
        type: "status",
        status: "running",
        label: "Steered",
        ts,
      });
      break;
    }
    case "run.completed": {
      const usageEvent = parseHermesUsageEvent(payload.usage, runtimeModel, ts);
      if (usageEvent) {
        onEvent(usageEvent);
      }
      onEvent({
        type: "run.terminal",
        outcome: "completed",
        summary:
          typeof payload.output === "string" ? payload.output : undefined,
        ts,
      });
      state.terminalEmitted = true;
      break;
    }
    case "run.failed": {
      onEvent({
        type: "run.terminal",
        outcome: "failed",
        error:
          asNonEmptyString(payload.error) ??
          asNonEmptyString(payload.turn_exit_reason) ??
          "Hermes run failed",
        summary:
          typeof payload.output === "string" ? payload.output : undefined,
        ts,
      });
      state.terminalEmitted = true;
      break;
    }
    case "run.cancelled":
    case "run.interrupted": {
      onEvent({
        type: "run.terminal",
        outcome: "cancelled",
        error: asNonEmptyString(payload.error),
        ts,
      });
      state.terminalEmitted = true;
      break;
    }
    default: {
      if (eventName.startsWith("subagent.")) {
        const callId =
          asNonEmptyString(payload.subagent_id) ??
          asNonEmptyString(payload.delegation_id) ??
          asNonEmptyString(payload.child_session_id) ??
          `hermes-subagent-${seqCandidate ?? ++state.toolSeq}`;
        const subStatus = asNonEmptyString(payload.status)?.toLowerCase();
        let phase: "started" | "updated" | "completed" | "failed";
        if (
          eventName === "subagent.start" ||
          eventName === "subagent.started"
        ) {
          phase = "started";
        } else if (
          eventName === "subagent.complete" ||
          eventName === "subagent.completed"
        ) {
          phase =
            subStatus === "failed" || subStatus === "error"
              ? "failed"
              : "completed";
        } else if (
          eventName === "subagent.failed" ||
          eventName === "subagent.error"
        ) {
          phase = "failed";
        } else {
          phase = "updated";
        }
        const inputPayload: Record<string, unknown> = {};
        for (const key of [
          "goal",
          "model",
          "depth",
          "task_count",
          "task_index",
          "child_session_id",
          "preview",
        ]) {
          if (payload[key] !== undefined) {
            inputPayload[key] = payload[key];
          }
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
      break;
    }
  }
}
