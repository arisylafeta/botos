import {
  asNumber,
  asString,
  inferPermissionToolKind,
  isRecord,
} from "./shared/json-utils";
import type { BgAgentEvent } from "./types";

export interface PendingClaudePermission {
  requestId: string;
  toolName: string;
  rawInput: unknown;
  suggestions?: unknown;
}

export interface ClaudeSession {
  connectionId: string;
  proc: ReturnType<typeof Bun.spawn>;
  provisionalSessionId: string;
  runId: string;
  externalSessionId: string;
  model?: string;
  initReceived: boolean;
  initReady: Promise<void>;
  resolveInit: () => void;
  rejectInit: (err: unknown) => void;
  turnActive: boolean;
  cancelRequested: boolean;
  steerInterruptPending: boolean;
  receivedPartialText: boolean;
  receivedPartialThought: boolean;
  seenToolCallIds: Set<string>;
  toolNamesById: Map<string, string>;
  lastAssistantText?: string;
  turnSettledWaiters: Array<() => void>;
  pendingPermissions: Map<string, PendingClaudePermission>;
  nextControlReqId: number;
  onEvent: (e: BgAgentEvent) => void;
  abortCleanup?: () => void;
  disposed: boolean;
}

export interface ClaudeLineHandlerCallbacks {
  onSessionIdBound: (sessionId: string) => void;
  onTurnSettled: () => void;
}

export function extractClaudeToolResultText(
  content: unknown,
): string | undefined {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = content
      .map((item) => {
        if (typeof item === "string") return item;
        if (isRecord(item) && typeof item.text === "string") return item.text;
        return "";
      })
      .filter(Boolean);
    return parts.length > 0 ? parts.join("\n") : undefined;
  }
  return undefined;
}

/**
 * Parses and normalizes a single LF-delimited `stream-json` line from Claude Code.
 */
export function handleClaudeIncomingLine(
  session: ClaudeSession,
  line: string,
  callbacks: ClaudeLineHandlerCallbacks,
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return;
  }
  if (!isRecord(parsed)) return;

  const ts = Date.now();
  const type = asString(parsed.type);

  switch (type) {
    case "system": {
      const subtype = asString(parsed.subtype);
      if (subtype === "init") {
        const sid = asString(parsed.session_id) ?? session.externalSessionId;
        const model = asString(parsed.model) ?? session.model;
        session.externalSessionId = sid;
        session.model = model;
        callbacks.onSessionIdBound(sid);
        if (!session.initReceived) {
          session.initReceived = true;
          session.onEvent({
            type: "session.bound",
            externalSessionId: sid,
            externalRunId: session.runId,
            ...(model ? { model } : {}),
            ts,
          });
          session.onEvent({ type: "status", status: "running", ts });
          session.resolveInit();
        }
      } else if (subtype === "compact_boundary" || subtype === "status") {
        session.onEvent({
          type: "status",
          status: "running",
          label: asString(parsed.status) ?? subtype,
          ts,
        });
      }
      return;
    }

    case "control_request": {
      const requestId = asString(parsed.request_id);
      const req = isRecord(parsed.request) ? parsed.request : undefined;
      if (!requestId || !req) return;

      const subtype = asString(req.subtype);
      if (subtype === "can_use_tool") {
        const toolName = asString(req.tool_name) ?? "unknown";
        const rawInput = req.input;
        const inputRec = isRecord(rawInput) ? rawInput : undefined;
        const command = asString(inputRec?.command);
        const filePath =
          asString(inputRec?.file_path) ?? asString(inputRec?.path);
        const reason = asString(req.decision_reason);

        session.pendingPermissions.set(requestId, {
          requestId,
          toolName,
          rawInput,
          suggestions: req.permission_suggestions,
        });

        session.onEvent({
          type: "status",
          status: "waiting_permission",
          label: reason ?? `Approve ${toolName}`,
          ts,
        });
        session.onEvent({
          type: "permission.requested",
          requestId,
          toolName,
          kind: inferPermissionToolKind(toolName),
          title:
            reason ??
            (command ? `${toolName}: ${command}` : `Allow ${toolName}`),
          ...(command ? { command } : {}),
          ...(filePath ? { filePath } : {}),
          rawInput,
          options: [
            { id: "allow", label: "Allow once", kind: "allow_once" },
            {
              id: "allow_always",
              label: "Allow always",
              kind: "allow_always",
            },
            { id: "deny", label: "Deny", kind: "deny" },
          ],
          ts,
        });
      }
      return;
    }

    case "stream_event": {
      const ev = isRecord(parsed.event) ? parsed.event : undefined;
      if (!ev) return;
      const evType = asString(ev.type);
      if (evType === "content_block_delta" && isRecord(ev.delta)) {
        const deltaType = asString(ev.delta.type);
        if (deltaType === "text_delta") {
          const text = asString(ev.delta.text);
          if (text) {
            session.receivedPartialText = true;
            session.lastAssistantText =
              (session.lastAssistantText ?? "") + text;
            session.onEvent({
              type: "text.delta",
              channel: "output",
              delta: text,
              ts,
            });
          }
        } else if (deltaType === "thinking_delta") {
          const thinking = asString(ev.delta.thinking);
          if (thinking) {
            session.receivedPartialThought = true;
            session.onEvent({
              type: "text.delta",
              channel: "thought",
              delta: thinking,
              ts,
            });
          }
        }
      } else if (
        evType === "content_block_start" &&
        isRecord(ev.content_block) &&
        ev.content_block.type === "tool_use"
      ) {
        const callId = asString(ev.content_block.id) ?? `tool_${ts}`;
        const name = asString(ev.content_block.name) ?? "tool";
        session.seenToolCallIds.add(callId);
        session.toolNamesById.set(callId, name);
        session.onEvent({
          type: "tool.activity",
          callId,
          name,
          kind: inferPermissionToolKind(name),
          phase: "started",
          input: ev.content_block.input,
          ts,
        });
      }
      return;
    }

    case "assistant": {
      const msg = isRecord(parsed.message) ? parsed.message : undefined;
      const content = Array.isArray(msg?.content) ? msg.content : [];
      for (const block of content) {
        if (!isRecord(block)) continue;
        const bType = asString(block.type);
        if (bType === "text") {
          const text = asString(block.text);
          if (text) {
            session.lastAssistantText = text;
            if (!session.receivedPartialText) {
              session.onEvent({
                type: "text.delta",
                channel: "output",
                delta: text,
                ts,
              });
            }
          }
        } else if (bType === "thinking") {
          const thinking = asString(block.thinking);
          if (thinking && !session.receivedPartialThought) {
            session.onEvent({
              type: "text.delta",
              channel: "thought",
              delta: thinking,
              ts,
            });
          }
        } else if (bType === "tool_use") {
          const callId = asString(block.id) ?? `tool_${ts}`;
          const name = asString(block.name) ?? "tool";
          const alreadySeen = session.seenToolCallIds.has(callId);
          session.seenToolCallIds.add(callId);
          session.toolNamesById.set(callId, name);
          session.onEvent({
            type: "tool.activity",
            callId,
            name,
            kind: inferPermissionToolKind(name),
            phase: alreadySeen ? "updated" : "started",
            input: block.input,
            ts,
          });
        }
      }
      return;
    }

    case "user": {
      const msg = isRecord(parsed.message) ? parsed.message : undefined;
      const content = Array.isArray(msg?.content) ? msg.content : [];
      for (const block of content) {
        if (!isRecord(block) || block.type !== "tool_result") continue;
        const callId = asString(block.tool_use_id) ?? `tool_${ts}`;
        const name = session.toolNamesById.get(callId) ?? "tool";
        const output = extractClaudeToolResultText(block.content);
        session.onEvent({
          type: "tool.activity",
          callId,
          name,
          kind: inferPermissionToolKind(name),
          phase: block.is_error === true ? "failed" : "completed",
          ...(output !== undefined ? { output } : {}),
          ts,
        });
      }
      return;
    }

    case "result": {
      const totalCostUsd = asNumber(parsed.total_cost_usd);
      const usageRec = isRecord(parsed.usage) ? parsed.usage : undefined;
      const inputTokens = asNumber(usageRec?.input_tokens);
      const outputTokens = asNumber(usageRec?.output_tokens);
      const cacheRead = asNumber(usageRec?.cache_read_input_tokens);
      const cacheCreate = asNumber(usageRec?.cache_creation_input_tokens);
      const cachedTokens =
        cacheRead !== undefined || cacheCreate !== undefined
          ? (cacheRead ?? 0) + (cacheCreate ?? 0)
          : undefined;
      const costUsdMicros =
        totalCostUsd !== undefined
          ? Math.round(totalCostUsd * 1_000_000)
          : undefined;

      if (
        costUsdMicros !== undefined ||
        inputTokens !== undefined ||
        outputTokens !== undefined ||
        cachedTokens !== undefined
      ) {
        session.onEvent({
          type: "usage",
          ...(inputTokens !== undefined ? { inputTokens } : {}),
          ...(outputTokens !== undefined ? { outputTokens } : {}),
          ...(cachedTokens !== undefined ? { cachedTokens } : {}),
          ...(costUsdMicros !== undefined ? { costUsdMicros } : {}),
          ...(session.model ? { model: session.model } : {}),
          ts,
        });
      }

      const subtype = asString(parsed.subtype) ?? "success";
      const isError = parsed.is_error === true || subtype.startsWith("error");
      const resultText = asString(parsed.result);

      session.turnActive = false;

      if (session.steerInterruptPending && !session.cancelRequested) {
        // Expected interrupted ack for an in-flight steerRun(..., "steer"):
        // suppress premature run.terminal: cancelled and preserve AbortSignal.
        session.steerInterruptPending = false;
        callbacks.onTurnSettled();
        return;
      }

      session.abortCleanup?.();
      session.abortCleanup = undefined;
      callbacks.onTurnSettled();

      if (session.cancelRequested || subtype === "interrupted") {
        session.onEvent({ type: "status", status: "cancelled", ts });
        session.onEvent({
          type: "run.terminal",
          outcome: "cancelled",
          ts,
        });
      } else if (isError) {
        session.onEvent({ type: "status", status: "failed", ts });
        session.onEvent({
          type: "run.terminal",
          outcome: "failed",
          error: resultText ?? subtype,
          ts,
        });
      } else {
        session.onEvent({ type: "status", status: "completed", ts });
        session.onEvent({
          type: "run.terminal",
          outcome: "completed",
          ...(resultText || session.lastAssistantText
            ? { summary: resultText ?? session.lastAssistantText }
            : {}),
          ...(parsed.structured_output !== undefined
            ? { structuredOutput: parsed.structured_output }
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
