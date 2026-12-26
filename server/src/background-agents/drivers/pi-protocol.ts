import {
  extractPiDiff,
  extractPiMessageText,
  extractPiMessageUsage,
  extractPiModelFromState,
  handlePiExtensionUiRequest,
  type PendingPiExtensionUiRequest,
  type PendingPiRpcCommand,
  type PiRpcResponse,
  type PiSession,
  parsePiForkTarget,
  stringifyPiToolResult,
} from "./pi/protocol-helpers";
import {
  asString,
  inferActivityToolKind,
  isRecord,
  parseJsonObject,
} from "./shared/json-utils";

export {
  extractPiDiff,
  extractPiMessageText,
  extractPiMessageUsage,
  extractPiModelFromState,
  type PendingPiExtensionUiRequest,
  type PendingPiRpcCommand,
  type PiRpcResponse,
  type PiSession,
  parsePiForkTarget,
  stringifyPiToolResult,
};

/**
 * Parses and normalizes a single strict-LF NDJSON line from `pi --mode rpc`.
 */
export function handlePiIncomingLine(session: PiSession, line: string): void {
  const parsed = parseJsonObject(line);
  if (!parsed) return;

  const ts = Date.now();
  const type = asString(parsed.type);

  if (type === "response") {
    const id = asString(parsed.id);
    const pending = id ? session.pendingRpcs.get(id) : undefined;
    if (!id || !pending) return;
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
    case "agent_start":
      session.turnSettled = false;
      session.terminalEmitted = false;
      session.lastError = undefined;
      session.onEvent({ type: "status", status: "running", ts });
      return;

    case "message_update": {
      const ev = isRecord(parsed.assistantMessageEvent)
        ? parsed.assistantMessageEvent
        : undefined;
      if (!ev) return;
      const evType = asString(ev.type);
      if (evType === "text_delta" || evType === "thinking_delta") {
        const delta = asString(ev.delta);
        if (!delta) return;
        if (evType === "text_delta") {
          session.lastAssistantText = (session.lastAssistantText ?? "") + delta;
        }
        session.onEvent({
          type: "text.delta",
          channel: evType === "text_delta" ? "output" : "thought",
          delta,
          ts,
        });
      } else if (evType === "error") {
        const errMsg =
          asString(ev.errorMessage) ??
          asString(ev.reason) ??
          (isRecord(ev.error) ? asString(ev.error.errorMessage) : undefined);
        if (errMsg) session.lastError = errMsg;
      }
      return;
    }

    case "message_end": {
      const msg = parsed.message;
      if (isRecord(msg) && msg.role === "assistant") {
        const text = extractPiMessageText(msg);
        if (text) session.lastAssistantText = text;
        const usageEv = extractPiMessageUsage(msg, session.model, ts);
        if (usageEv) session.onEvent(usageEv);
      }
      return;
    }

    case "tool_execution_start":
    case "tool_execution_update":
    case "tool_execution_end": {
      const callId = asString(parsed.toolCallId) ?? `tool_${ts}`;
      const name = asString(parsed.toolName) ?? "tool";
      const kind = inferActivityToolKind(name);
      if (type === "tool_execution_start") {
        session.toolArgsByCallId.set(callId, parsed.args);
        session.onEvent({
          type: "tool.activity",
          callId,
          name,
          kind,
          phase: "started",
          input: parsed.args,
          ts,
        });
      } else if (type === "tool_execution_update") {
        const output = stringifyPiToolResult(parsed.partialResult);
        session.onEvent({
          type: "tool.activity",
          callId,
          name,
          kind,
          phase: "updated",
          ...(output !== undefined ? { output } : {}),
          ts,
        });
      } else {
        const args = session.toolArgsByCallId.get(callId);
        session.toolArgsByCallId.delete(callId);
        const output = stringifyPiToolResult(parsed.result);
        const diff = extractPiDiff(name, args, parsed.result);
        session.onEvent({
          type: "tool.activity",
          callId,
          name,
          kind,
          phase: parsed.isError === true ? "failed" : "completed",
          ...(output !== undefined ? { output } : {}),
          ...(diff ? { diff } : {}),
          ts,
        });
      }
      return;
    }

    case "compaction_start":
      session.onEvent({
        type: "status",
        status: "running",
        label: `compaction_start:${asString(parsed.reason) ?? "threshold"}`,
        ts,
      });
      return;

    case "compaction_end": {
      const errMsg = asString(parsed.errorMessage);
      const label =
        parsed.aborted === true
          ? "compaction_aborted"
          : errMsg
            ? `compaction_error:${errMsg}`
            : "compaction_end";
      session.onEvent({ type: "status", status: "running", label, ts });
      return;
    }

    case "auto_retry_start":
    case "auto_retry_end":
    case "extension_error": {
      if (type === "auto_retry_start") session.lastError = undefined;
      const label =
        asString(parsed.errorMessage) ?? asString(parsed.error) ?? type;
      session.onEvent({ type: "status", status: "running", label, ts });
      return;
    }

    case "extension_ui_request":
      handlePiExtensionUiRequest(session, parsed, ts);
      return;

    case "agent_end": {
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (isRecord(msg) && msg.role === "assistant") {
          const text = extractPiMessageText(msg);
          if (text) session.lastAssistantText = text;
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

      const outcome = session.cancelRequested
        ? "cancelled"
        : session.lastError
          ? "failed"
          : "completed";
      session.onEvent({ type: "status", status: outcome, ts });
      session.onEvent({
        type: "run.terminal",
        outcome,
        ...(outcome === "failed" ? { error: session.lastError } : {}),
        ...(outcome === "completed" && session.lastAssistantText
          ? { summary: session.lastAssistantText }
          : {}),
        ts,
      });
      return;
    }

    default:
      return;
  }
}
