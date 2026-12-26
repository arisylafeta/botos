import {
  asNumber,
  asString,
  errorMessage,
  isRecord,
} from "../shared/json-utils";
import {
  type CodexLineHandlerHooks,
  type CodexSession,
  formatCodexCommand,
} from "./helpers";

function emitCodexItemEvent(
  session: CodexSession,
  isStarted: boolean,
  item: Record<string, unknown>,
  ts: number,
): void {
  const type = asString(item.type) ?? "";
  const callId = asString(item.id) ?? "item";
  const status = asString(item.status);
  const phase = isStarted
    ? "started"
    : status === "failed" || status === "declined"
      ? "failed"
      : "completed";

  if (type === "agentMessage" || type === "agent_message") {
    const text = asString(item.text);
    if (!isStarted && text) session.lastAssistantText = text;
    return;
  }

  if (type === "commandExecution" || type === "command_execution") {
    const command = formatCodexCommand(item.command);
    const output =
      asString(item.aggregatedOutput) ?? asString(item.aggregated_output);
    session.onEvent({
      type: "tool.activity",
      callId,
      name: command ?? "command_execution",
      kind: "command",
      phase,
      input: { command, cwd: item.cwd },
      ...(output !== undefined ? { output } : {}),
      ts,
    });
    return;
  }

  if (type === "fileChange" || type === "file_change") {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const first = isRecord(changes[0]) ? changes[0] : undefined;
    const path = asString(first?.path) ?? asString(item.path);
    const unified = asString(first?.diff) ?? asString(item.diff);
    session.onEvent({
      type: "tool.activity",
      callId,
      name: "file_change",
      kind: "edit",
      phase,
      input: changes.length > 0 ? changes : item,
      ...(path ? { diff: { path, ...(unified ? { unified } : {}) } } : {}),
      ts,
    });
    return;
  }

  if (
    type === "mcpToolCall" ||
    type === "mcp_tool_call" ||
    type === "toolCall" ||
    type === "tool_call"
  ) {
    const name = asString(item.tool) ?? asString(item.name) ?? "mcp_tool_call";
    session.onEvent({
      type: "tool.activity",
      callId,
      name,
      kind: type.toLowerCase().includes("mcp") ? "mcp" : "tool",
      phase,
      input: item.arguments ?? item.input,
      ...(typeof item.output === "string" ? { output: item.output } : {}),
      ts,
    });
    return;
  }

  if (type === "todoList" || type === "todo_list" || type === "plan") {
    const rawSteps = Array.isArray(item.items)
      ? item.items
      : Array.isArray(item.steps)
        ? item.steps
        : [];
    const steps = rawSteps.filter(isRecord).map((step, i) => {
      const s = asString(step.status);
      const mappedStatus: "pending" | "in_progress" | "completed" | "failed" =
        s === "completed" || step.completed === true
          ? "completed"
          : s === "in_progress" || s === "inProgress"
            ? "in_progress"
            : s === "failed"
              ? "failed"
              : "pending";
      return {
        id: asString(step.id) ?? String(i + 1),
        title: asString(step.title) ?? asString(step.text) ?? `Step ${i + 1}`,
        status: mappedStatus,
      };
    });
    if (steps.length > 0) session.onEvent({ type: "plan.updated", steps, ts });
  }
}

export function handleCodexNotification(
  session: CodexSession,
  method: string,
  params: Record<string, unknown>,
  hooks: CodexLineHandlerHooks,
): void {
  const ts = Date.now();

  switch (method) {
    case "turn/started": {
      const turn = isRecord(params.turn) ? params.turn : undefined;
      const turnId = asString(turn?.id) ?? asString(params.turnId);
      if (turnId) session.activeTurnId = turnId;
      session.turnSettled = false;
      session.onEvent({ type: "status", status: "running", ts });
      return;
    }

    case "item/agentMessage/delta": {
      const delta = asString(params.delta);
      if (delta) {
        session.lastAssistantText = (session.lastAssistantText ?? "") + delta;
        session.onEvent({ type: "text.delta", channel: "output", delta, ts });
      }
      return;
    }

    case "item/reasoning/textDelta":
    case "item/reasoning/summaryTextDelta":
    case "item/reasoning/summaryPartAdded": {
      const delta =
        method === "item/reasoning/summaryPartAdded"
          ? (asString(params.text) ?? asString(params.delta))
          : asString(params.delta);
      if (delta) {
        session.onEvent({ type: "text.delta", channel: "thought", delta, ts });
      }
      return;
    }

    case "item/commandExecution/outputDelta": {
      const delta = asString(params.delta);
      if (delta !== undefined) {
        session.onEvent({
          type: "tool.activity",
          callId: asString(params.itemId) ?? "command",
          name: "command_execution",
          kind: "command",
          phase: "updated",
          output: delta,
          ts,
        });
      }
      return;
    }

    case "item/started":
    case "item/completed": {
      const item = isRecord(params.item) ? params.item : undefined;
      if (item)
        emitCodexItemEvent(session, method === "item/started", item, ts);
      return;
    }

    case "thread/tokenUsage/updated": {
      const usage = isRecord(params.tokenUsage) ? params.tokenUsage : params;
      const totals = isRecord(usage.total)
        ? usage.total
        : isRecord(usage.last)
          ? usage.last
          : usage;
      const inputTokens =
        asNumber(totals.inputTokens) ?? asNumber(totals.input_tokens);
      const outputTokens =
        asNumber(totals.outputTokens) ?? asNumber(totals.output_tokens);
      const cachedTokens =
        asNumber(totals.cachedInputTokens) ??
        asNumber(totals.cached_input_tokens) ??
        asNumber(totals.cachedTokens);
      const reasoningTokens =
        asNumber(totals.reasoningOutputTokens) ??
        asNumber(totals.reasoning_output_tokens) ??
        asNumber(totals.reasoningTokens);
      const contextWindow =
        asNumber(usage.modelContextWindow) ??
        asNumber(usage.contextWindow) ??
        asNumber(totals.contextWindow);
      session.onEvent({
        type: "usage",
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(cachedTokens !== undefined ? { cachedTokens } : {}),
        ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(session.lastTurnConfig?.model
          ? { model: session.lastTurnConfig.model }
          : {}),
        ts,
      });
      return;
    }

    case "serverRequest/resolved": {
      const reqId = asString(params.requestId);
      if (reqId) {
        session.pendingApprovals.delete(reqId);
        session.pendingInputs.delete(reqId);
      }
      return;
    }

    case "turn/completed": {
      const turn = isRecord(params.turn) ? params.turn : {};
      const turnId =
        asString(turn.id) ??
        asString(params.turnId) ??
        session.activeTurnId ??
        "__turn__";
      const status = asString(turn.status) ?? "completed";
      session.turnSettled = true;
      session.activeTurnId = undefined;

      const nextFollowUp =
        status === "completed" ? session.followUpQueue.shift() : undefined;
      if (nextFollowUp) {
        void hooks.startFollowUpTurn(nextFollowUp).catch((err) => {
          session.onEvent({
            type: "run.terminal",
            outcome: "failed",
            error: errorMessage(err),
            ts: Date.now(),
          });
        });
        return;
      }

      if (session.terminalEmittedTurns.has(turnId)) return;
      session.terminalEmittedTurns.add(turnId);
      session.abortCleanup?.();
      session.abortCleanup = undefined;

      const outcome =
        status === "interrupted" || session.cancelRequested
          ? "cancelled"
          : status === "failed"
            ? "failed"
            : "completed";
      const errObj = isRecord(turn.error) ? turn.error : undefined;
      const error =
        asString(errObj?.message) ??
        asString(params.error) ??
        "Codex turn failed";
      session.onEvent({ type: "status", status: outcome, ts });
      session.onEvent({
        type: "run.terminal",
        outcome,
        ...(outcome === "failed" ? { error } : {}),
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
