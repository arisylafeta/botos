import {
  asNumber,
  asString,
  inferActivityToolKind,
  isRecord,
} from "./shared/json-utils";
import type { BgAgentEvent, DriverStartInput } from "./types";

export interface PiRpcResponse {
  type: "response";
  id?: string;
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

export interface PendingPiRpcCommand {
  resolve: (res: PiRpcResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface PendingPiExtensionUiRequest {
  id: string;
  method: "confirm" | "select" | "input" | "editor";
  options?: string[];
}

export interface PiSession {
  connectionId: string;
  proc: ReturnType<typeof Bun.spawn>;
  externalSessionId: string;
  sessionFilePath?: string;
  model?: string;
  runId: string;
  turnSettled: boolean;
  promptInFlight: boolean;
  cancelRequested: boolean;
  terminalEmitted: boolean;
  lastAssistantText?: string;
  lastError?: string;
  pendingRpcs: Map<string, PendingPiRpcCommand>;
  pendingUiRequests: Map<string, PendingPiExtensionUiRequest>;
  toolArgsByCallId: Map<string, unknown>;
  nextReqId: number;
  onEvent: (e: BgAgentEvent) => void;
  abortCleanup?: () => void;
  disposed: boolean;
}

export function stringifyPiToolResult(result: unknown): string | undefined {
  if (result === undefined || result === null) return undefined;
  if (typeof result === "string") return result;
  if (isRecord(result) && Array.isArray(result.content)) {
    const texts = result.content
      .filter(isRecord)
      .map((item) => asString(item.text))
      .filter((t): t is string => Boolean(t));
    if (texts.length > 0) return texts.join("\n");
  }
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

export function extractPiDiff(
  toolName: string,
  args: unknown,
  result: unknown,
):
  | { path: string; oldText?: string; newText?: string; unified?: string }
  | undefined {
  const lower = toolName.toLowerCase();
  if (lower !== "edit" && lower !== "write") return undefined;
  const argRec = isRecord(args) ? args : undefined;
  const resRec = isRecord(result) ? result : undefined;
  const details = isRecord(resRec?.details) ? resRec.details : undefined;
  const filePath =
    asString(argRec?.path) ??
    asString(argRec?.file_path) ??
    asString(details?.path);
  if (!filePath) return undefined;
  const unified = asString(details?.diff);
  const oldText = asString(argRec?.oldText) ?? asString(argRec?.old_string);
  const newText =
    asString(argRec?.newText) ??
    asString(argRec?.new_string) ??
    asString(argRec?.content);
  return {
    path: filePath,
    ...(oldText !== undefined ? { oldText } : {}),
    ...(newText !== undefined ? { newText } : {}),
    ...(unified !== undefined ? { unified } : {}),
  };
}

export function parsePiForkTarget(input: DriverStartInput): {
  sessionArg?: string;
  forkEntryId?: string;
  lookupForkMessage?: boolean;
} {
  const forkRef = input.forkFromExternalSessionId;
  if (!forkRef) {
    return { sessionArg: input.externalSessionId };
  }
  const hashIdx = forkRef.indexOf("#");
  if (hashIdx > 0) {
    return {
      sessionArg: forkRef.slice(0, hashIdx),
      forkEntryId: forkRef.slice(hashIdx + 1),
    };
  }
  if (input.externalSessionId) {
    return {
      sessionArg: input.externalSessionId,
      forkEntryId: forkRef,
    };
  }
  if (forkRef.endsWith(".jsonl") || forkRef.includes("/")) {
    return {
      sessionArg: forkRef,
      lookupForkMessage: true,
    };
  }
  return {
    forkEntryId: forkRef,
  };
}

export function extractPiModelFromState(
  data: Record<string, unknown>,
): string | undefined {
  if (typeof data.model === "string") return data.model;
  if (isRecord(data.model)) {
    const id = asString(data.model.id);
    const provider = asString(data.model.provider);
    if (id && provider) return `${provider}/${id}`;
    return id;
  }
  return undefined;
}

export function extractPiMessageText(message: unknown): string | undefined {
  if (!isRecord(message)) return undefined;
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const texts = content
      .filter(isRecord)
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string);
    return texts.length > 0 ? texts.join("") : undefined;
  }
  return undefined;
}

export function extractPiMessageUsage(
  message: unknown,
  model: string | undefined,
  ts: number,
): BgAgentEvent | undefined {
  if (!isRecord(message) || !isRecord(message.usage)) return undefined;
  const u = message.usage;
  const inputTokens = asNumber(u.input) ?? asNumber(u.inputTokens);
  const outputTokens = asNumber(u.output) ?? asNumber(u.outputTokens);
  const cacheRead = asNumber(u.cacheRead);
  const cacheWrite = asNumber(u.cacheWrite);
  const cachedTokens =
    cacheRead !== undefined || cacheWrite !== undefined
      ? (cacheRead ?? 0) + (cacheWrite ?? 0)
      : asNumber(u.cachedTokens);
  const costObj = isRecord(u.cost) ? u.cost : undefined;
  const costTotal = asNumber(costObj?.total) ?? asNumber(u.costUsd);
  const costUsdMicros =
    costTotal !== undefined ? Math.round(costTotal * 1_000_000) : undefined;

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedTokens === undefined &&
    costUsdMicros === undefined
  ) {
    return undefined;
  }

  return {
    type: "usage",
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(costUsdMicros !== undefined ? { costUsdMicros } : {}),
    ...(model ? { model } : {}),
    ts,
  };
}

/**
 * Parses and normalizes a single strict-LF NDJSON line from `pi --mode rpc`.
 */
export function handlePiIncomingLine(session: PiSession, line: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return;
  }
  if (!isRecord(parsed)) return;

  const ts = Date.now();
  const type = asString(parsed.type);

  if (type === "response") {
    const id = asString(parsed.id);
    if (!id) return;
    const pending = session.pendingRpcs.get(id);
    if (!pending) return;
    session.pendingRpcs.delete(id);
    clearTimeout(pending.timer);
    pending.resolve({
      type: "response",
      id,
      command: asString(parsed.command) ?? "",
      success: parsed.success === true,
      data: parsed.data,
      error: asString(parsed.error),
    });
    return;
  }

  switch (type) {
    case "agent_start": {
      session.turnSettled = false;
      session.terminalEmitted = false;
      session.lastError = undefined;
      session.onEvent({ type: "status", status: "running", ts });
      return;
    }

    case "message_update": {
      const ev = isRecord(parsed.assistantMessageEvent)
        ? parsed.assistantMessageEvent
        : undefined;
      if (!ev) return;
      const evType = asString(ev.type);
      if (evType === "text_delta") {
        const delta = asString(ev.delta);
        if (delta) {
          session.lastAssistantText = (session.lastAssistantText ?? "") + delta;
          session.onEvent({
            type: "text.delta",
            channel: "output",
            delta,
            ts,
          });
        }
      } else if (evType === "thinking_delta") {
        const delta = asString(ev.delta);
        if (delta) {
          session.onEvent({
            type: "text.delta",
            channel: "thought",
            delta,
            ts,
          });
        }
      } else if (evType === "error") {
        const errMsg =
          asString(ev.errorMessage) ??
          asString(ev.reason) ??
          (isRecord(ev.error) ? asString(ev.error.errorMessage) : undefined);
        if (errMsg) {
          session.lastError = errMsg;
        }
      }
      return;
    }

    case "message_end": {
      const msg = parsed.message;
      if (isRecord(msg) && msg.role === "assistant") {
        const text = extractPiMessageText(msg);
        if (text) {
          session.lastAssistantText = text;
        }
        const usageEv = extractPiMessageUsage(msg, session.model, ts);
        if (usageEv) {
          session.onEvent(usageEv);
        }
      }
      return;
    }

    case "tool_execution_start": {
      const callId = asString(parsed.toolCallId) ?? `tool_${ts}`;
      const toolName = asString(parsed.toolName) ?? "tool";
      session.toolArgsByCallId.set(callId, parsed.args);
      session.onEvent({
        type: "tool.activity",
        callId,
        name: toolName,
        kind: inferActivityToolKind(toolName),
        phase: "started",
        input: parsed.args,
        ts,
      });
      return;
    }

    case "tool_execution_update": {
      const callId = asString(parsed.toolCallId) ?? `tool_${ts}`;
      const toolName = asString(parsed.toolName) ?? "tool";
      const output = stringifyPiToolResult(parsed.partialResult);
      session.onEvent({
        type: "tool.activity",
        callId,
        name: toolName,
        kind: inferActivityToolKind(toolName),
        phase: "updated",
        ...(output !== undefined ? { output } : {}),
        ts,
      });
      return;
    }

    case "tool_execution_end": {
      const callId = asString(parsed.toolCallId) ?? `tool_${ts}`;
      const toolName = asString(parsed.toolName) ?? "tool";
      const args = session.toolArgsByCallId.get(callId);
      session.toolArgsByCallId.delete(callId);
      const output = stringifyPiToolResult(parsed.result);
      const diff = extractPiDiff(toolName, args, parsed.result);
      session.onEvent({
        type: "tool.activity",
        callId,
        name: toolName,
        kind: inferActivityToolKind(toolName),
        phase: parsed.isError === true ? "failed" : "completed",
        ...(output !== undefined ? { output } : {}),
        ...(diff ? { diff } : {}),
        ts,
      });
      return;
    }

    case "compaction_start": {
      const reason = asString(parsed.reason) ?? "threshold";
      session.onEvent({
        type: "status",
        status: "running",
        label: `compaction_start:${reason}`,
        ts,
      });
      return;
    }

    case "compaction_end": {
      const errorMessage = asString(parsed.errorMessage);
      const label =
        parsed.aborted === true
          ? "compaction_aborted"
          : errorMessage
            ? `compaction_error:${errorMessage}`
            : "compaction_end";
      session.onEvent({
        type: "status",
        status: "running",
        label,
        ts,
      });
      return;
    }

    case "auto_retry_start":
    case "auto_retry_end":
    case "extension_error": {
      if (type === "auto_retry_start") {
        session.lastError = undefined;
      }
      const detail =
        asString(parsed.errorMessage) ?? asString(parsed.error) ?? type;
      session.onEvent({
        type: "status",
        status: "running",
        label: detail,
        ts,
      });
      return;
    }

    case "extension_ui_request": {
      handlePiExtensionUiRequest(session, parsed, ts);
      return;
    }

    case "agent_end": {
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (isRecord(msg) && msg.role === "assistant") {
          const text = extractPiMessageText(msg);
          if (text) {
            session.lastAssistantText = text;
          }
          if (typeof msg.errorMessage === "string" && msg.errorMessage) {
            session.lastError = msg.errorMessage;
          }
          break;
        }
      }
      return;
    }

    case "agent_settled": {
      if (session.terminalEmitted) return;
      session.turnSettled = true;
      session.terminalEmitted = true;
      session.abortCleanup?.();
      session.abortCleanup = undefined;

      if (session.cancelRequested) {
        session.onEvent({ type: "status", status: "cancelled", ts });
        session.onEvent({
          type: "run.terminal",
          outcome: "cancelled",
          ts,
        });
      } else if (session.lastError) {
        session.onEvent({ type: "status", status: "failed", ts });
        session.onEvent({
          type: "run.terminal",
          outcome: "failed",
          error: session.lastError,
          ts,
        });
      } else {
        session.onEvent({ type: "status", status: "completed", ts });
        session.onEvent({
          type: "run.terminal",
          outcome: "completed",
          ...(session.lastAssistantText
            ? { summary: session.lastAssistantText }
            : {}),
          ts,
        });
      }
      return;
    }

    default:
      return;
  }
}

function handlePiExtensionUiRequest(
  session: PiSession,
  msg: Record<string, unknown>,
  ts: number,
): void {
  const method = asString(msg.method);
  const id = asString(msg.id);

  // Fire-and-forget extension UI notifications (no response required)
  if (
    method === "notify" ||
    method === "setStatus" ||
    method === "setWidget" ||
    method === "setTitle" ||
    method === "set_editor_text"
  ) {
    const label =
      asString(msg.message) ?? asString(msg.statusText) ?? asString(msg.title);
    if (label) {
      session.onEvent({ type: "status", status: "running", label, ts });
    }
    return;
  }

  if (!id) return;

  if (method === "confirm") {
    const title = asString(msg.title) ?? "Confirm extension action";
    const message = asString(msg.message);
    session.pendingUiRequests.set(id, { id, method: "confirm" });
    session.onEvent({
      type: "status",
      status: "waiting_permission",
      label: title,
      ts,
    });
    session.onEvent({
      type: "permission.requested",
      requestId: id,
      toolName: "extension_confirm",
      kind: "other",
      title: message ? `${title}: ${message}` : title,
      rawInput: msg,
      options: [
        { id: "confirm", label: "Confirm", kind: "allow_once" },
        { id: "deny", label: "Deny", kind: "deny" },
      ],
      ts,
    });
    return;
  }

  if (method === "select") {
    const title = asString(msg.title) ?? "Select an option";
    const rawOptions = Array.isArray(msg.options) ? msg.options : [];
    const choices = rawOptions.map((opt) =>
      isRecord(opt)
        ? (asString(opt.label) ?? asString(opt.value) ?? String(opt))
        : String(opt),
    );
    session.pendingUiRequests.set(id, {
      id,
      method: "select",
      options: choices,
    });
    session.onEvent({
      type: "status",
      status: "waiting_input",
      label: title,
      ts,
    });
    session.onEvent({
      type: "input.requested",
      requestId: id,
      prompt: title,
      choices,
      inputKind: "select",
      ts,
    });
    return;
  }

  if (method === "input" || method === "editor") {
    const title = asString(msg.title) ?? "Input requested";
    const extra = asString(msg.placeholder) ?? asString(msg.prefill);
    session.pendingUiRequests.set(id, { id, method });
    session.onEvent({
      type: "status",
      status: "waiting_input",
      label: title,
      ts,
    });
    session.onEvent({
      type: "input.requested",
      requestId: id,
      prompt: extra ? `${title} (${extra})` : title,
      inputKind: "text",
      ts,
    });
  }
}
