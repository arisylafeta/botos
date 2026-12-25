import { asNumber, asString, isRecord } from "./shared/json-utils";
import type { BgAgentEvent, DriverStartInput, PermissionReply } from "./types";

export type CodexSandboxMode =
  | "read-only"
  | "workspace-write"
  | "danger-full-access";

export type CodexSandboxPolicy =
  | { type: "readOnly"; networkAccess: boolean }
  | { type: "workspaceWrite"; writableRoots: string[]; networkAccess: boolean }
  | { type: "dangerFullAccess" };

export type CodexApprovalPolicy = "untrusted" | "on-request" | "never";

export interface PendingCodexRpcCall {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface PendingCodexApprovalRequest {
  rpcId: string | number;
  method: string;
}

export interface CodexTurnConfig {
  cwd?: string;
  model?: string;
  effort?: string;
  approvalPolicy: CodexApprovalPolicy;
  sandboxPolicy: CodexSandboxPolicy;
}

export interface CodexSession {
  connectionId: string;
  proc: ReturnType<typeof Bun.spawn>;
  externalSessionId: string;
  activeTurnId?: string;
  turnSettled: boolean;
  cancelRequested: boolean;
  lastAssistantText?: string;
  lastTurnConfig?: CodexTurnConfig;
  followUpQueue: string[];
  terminalEmittedTurns: Set<string>;
  pendingRpcs: Map<number, PendingCodexRpcCall>;
  pendingApprovals: Map<string, PendingCodexApprovalRequest>;
  pendingInputs: Map<string, PendingCodexApprovalRequest>;
  nextRpcId: number;
  onEvent: (e: BgAgentEvent) => void;
  abortCleanup?: () => void;
  disposed: boolean;
}

export interface CodexLineHandlerHooks {
  writeJsonLine: (payload: Record<string, unknown>) => void;
  startFollowUpTurn: (instruction: string) => Promise<void>;
}

export function mapCodexPermissionMode(
  mode: DriverStartInput["permissionMode"],
  cwd?: string,
): {
  sandbox: CodexSandboxMode;
  sandboxPolicy: CodexSandboxPolicy;
  approvalPolicy: CodexApprovalPolicy;
} {
  switch (mode) {
    case "read_only":
      return {
        sandbox: "read-only",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
        approvalPolicy: "on-request",
      };
    case "ask_always":
      return {
        sandbox: "workspace-write",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: cwd ? [cwd] : [],
          networkAccess: false,
        },
        approvalPolicy: "untrusted",
      };
    case "full_auto_sandbox":
      return {
        sandbox: "danger-full-access",
        sandboxPolicy: { type: "dangerFullAccess" },
        approvalPolicy: "never",
      };
    default:
      return {
        sandbox: "workspace-write",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: cwd ? [cwd] : [],
          networkAccess: false,
        },
        approvalPolicy: "on-request",
      };
  }
}

export function encodeCodexApprovalDecision(reply: PermissionReply): unknown {
  if (
    reply.policyAmendment !== undefined &&
    (reply.decision === "allow_once" ||
      reply.decision === "allow_session" ||
      reply.decision === "allow_always")
  ) {
    const amendment = reply.policyAmendment;
    if (Array.isArray(amendment)) {
      return {
        acceptWithExecpolicyAmendment: {
          execpolicy_amendment: amendment,
        },
      };
    }
    if (isRecord(amendment)) {
      if (
        "acceptWithExecpolicyAmendment" in amendment ||
        "applyNetworkPolicyAmendment" in amendment
      ) {
        return amendment;
      }
      if ("execpolicy_amendment" in amendment) {
        return { acceptWithExecpolicyAmendment: amendment };
      }
      if ("network_policy_amendment" in amendment) {
        return { applyNetworkPolicyAmendment: amendment };
      }
      return {
        acceptWithExecpolicyAmendment: {
          execpolicy_amendment: amendment,
        },
      };
    }
  }

  switch (reply.decision) {
    case "allow_once":
      return "accept";
    case "allow_session":
    case "allow_always":
      return "acceptForSession";
    case "deny":
      return "decline";
    case "cancel":
      return "cancel";
  }
}

export function isCodexTurnSettledError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /settled|not in progress|already completed|already finished|no active turn|expectedTurnId|turn.*(not active|ended|completed|interrupted|failed|mismatch)|invalid.*turn/i.test(
    msg,
  );
}

export function buildCodexUserInputs(input: {
  prompt: string;
  attachments?: DriverStartInput["attachments"];
}): Array<Record<string, unknown>> {
  const items: Array<Record<string, unknown>> = [
    { type: "text", text: input.prompt },
  ];
  for (const att of input.attachments ?? []) {
    if (att.mimeType.startsWith("image/")) {
      if (att.localPath) {
        items.push({ type: "localImage", path: att.localPath });
      } else if (att.url) {
        items.push({ type: "image", url: att.url });
      }
    }
  }
  return items;
}

export function extractCodexThreadId(res: unknown, fallback: string): string {
  if (isRecord(res)) {
    if (isRecord(res.thread) && typeof res.thread.id === "string") {
      return res.thread.id;
    }
    if (typeof res.threadId === "string") {
      return res.threadId;
    }
  }
  return fallback;
}

export function extractCodexTurnId(res: unknown, fallback: string): string {
  if (isRecord(res)) {
    if (isRecord(res.turn) && typeof res.turn.id === "string") {
      return res.turn.id;
    }
    if (typeof res.turnId === "string") {
      return res.turnId;
    }
  }
  return fallback;
}

export function extractCodexModel(res: unknown): string | undefined {
  if (isRecord(res) && typeof res.model === "string") {
    return res.model;
  }
  return undefined;
}

export function handleCodexIncomingLine(
  session: CodexSession,
  line: string,
  hooks: CodexLineHandlerHooks,
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return;
  }
  if (!isRecord(parsed)) return;

  // JSON-RPC-lite: "jsonrpc" is optional and never required on incoming frames.
  const method = asString(parsed.method);
  const hasId =
    parsed.id !== undefined &&
    parsed.id !== null &&
    (typeof parsed.id === "number" || typeof parsed.id === "string");

  // 1. Response to a pending client request (has id, no method)
  if (!method && hasId) {
    const numericId =
      typeof parsed.id === "number" ? parsed.id : Number(parsed.id);
    const pending = session.pendingRpcs.get(numericId);
    if (!pending) return;
    session.pendingRpcs.delete(numericId);
    clearTimeout(pending.timer);
    if (isRecord(parsed.error)) {
      const message =
        asString(parsed.error.message) ??
        `Codex RPC error ${String(parsed.error.code ?? "unknown")}`;
      pending.reject(new Error(message));
    } else {
      pending.resolve(parsed.result);
    }
    return;
  }

  // 2. Server-to-Client Request (has BOTH method and id)
  if (method && hasId) {
    const rpcId = parsed.id as string | number;
    const params = isRecord(parsed.params) ? parsed.params : {};
    handleCodexServerRequest(session, rpcId, method, params, hooks);
    return;
  }

  // 3. Server-to-Client Notification (has method, no id)
  if (method) {
    const params = isRecord(parsed.params) ? parsed.params : {};
    handleCodexNotification(session, method, params, hooks);
  }
}

function handleCodexServerRequest(
  session: CodexSession,
  rpcId: string | number,
  method: string,
  params: Record<string, unknown>,
  hooks: CodexLineHandlerHooks,
): void {
  const ts = Date.now();
  const requestId = asString(params.approvalId) ?? String(rpcId);

  if (method === "item/commandExecution/requestApproval") {
    session.pendingApprovals.set(requestId, { rpcId, method });
    const rawCommand = params.command;
    const command = Array.isArray(rawCommand)
      ? rawCommand.map(String).join(" ")
      : asString(rawCommand);
    const reason = asString(params.reason);
    session.onEvent({
      type: "status",
      status: "waiting_permission",
      label: reason ?? "Waiting for command approval",
      ts,
    });
    session.onEvent({
      type: "permission.requested",
      requestId,
      toolName: asString(params.kind) ?? "command_execution",
      kind: "command",
      title:
        reason ??
        (command ? `Run command: ${command}` : "Approve command execution"),
      ...(command ? { command } : {}),
      rawInput: params,
      options: [
        { id: "accept", label: "Allow once", kind: "allow_once" },
        {
          id: "acceptForSession",
          label: "Allow for session",
          kind: "allow_always",
        },
        { id: "decline", label: "Deny", kind: "deny" },
      ],
      ts,
    });
    return;
  }

  if (method === "item/fileChange/requestApproval") {
    session.pendingApprovals.set(requestId, { rpcId, method });
    const reason = asString(params.reason);
    const filePath = asString(params.grantRoot) ?? asString(params.path);
    const diff = asString(params.diff);
    session.onEvent({
      type: "status",
      status: "waiting_permission",
      label: reason ?? "Waiting for file change approval",
      ts,
    });
    session.onEvent({
      type: "permission.requested",
      requestId,
      toolName: "file_change",
      kind: "edit",
      title:
        reason ??
        (filePath ? `Modify files in ${filePath}` : "Approve file changes"),
      ...(filePath ? { filePath } : {}),
      ...(diff ? { diff } : {}),
      rawInput: params,
      options: [
        { id: "accept", label: "Allow once", kind: "allow_once" },
        {
          id: "acceptForSession",
          label: "Allow for session",
          kind: "allow_always",
        },
        { id: "decline", label: "Deny", kind: "deny" },
      ],
      ts,
    });
    return;
  }

  if (method === "item/permissions/requestApproval") {
    session.pendingApprovals.set(requestId, { rpcId, method });
    const reason = asString(params.reason);
    session.onEvent({
      type: "status",
      status: "waiting_permission",
      label: reason ?? "Waiting for permission approval",
      ts,
    });
    session.onEvent({
      type: "permission.requested",
      requestId,
      toolName: "permissions",
      kind: "other",
      title: reason ?? "Approve requested permissions",
      rawInput: params,
      options: [
        { id: "accept", label: "Allow once", kind: "allow_once" },
        {
          id: "acceptForSession",
          label: "Allow for session",
          kind: "allow_always",
        },
        { id: "decline", label: "Deny", kind: "deny" },
      ],
      ts,
    });
    return;
  }

  if (
    method === "item/tool/requestUserInput" ||
    method === "mcpServer/elicitation/request"
  ) {
    session.pendingInputs.set(requestId, { rpcId, method });
    const prompt =
      asString(params.prompt) ??
      asString(params.message) ??
      asString(params.question) ??
      "Codex requested user input";
    const choices = Array.isArray(params.options)
      ? params.options.map((opt) =>
          isRecord(opt)
            ? (asString(opt.label) ?? String(opt.value ?? ""))
            : String(opt),
        )
      : undefined;
    session.onEvent({
      type: "status",
      status: "waiting_input",
      label: prompt,
      ts,
    });
    session.onEvent({
      type: "input.requested",
      requestId,
      prompt,
      ...(choices && choices.length > 0 ? { choices } : {}),
      inputKind: choices && choices.length > 0 ? "select" : "question",
      ts,
    });
    return;
  }

  // Unknown server request: reply cleanly with method-not-found so server never hangs.
  hooks.writeJsonLine({
    id: rpcId,
    error: { code: -32601, message: `Unsupported client request: ${method}` },
  });
}

function handleCodexNotification(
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
      if (turnId) {
        session.activeTurnId = turnId;
      }
      session.turnSettled = false;
      session.onEvent({ type: "status", status: "running", ts });
      return;
    }

    case "item/agentMessage/delta": {
      const delta = asString(params.delta);
      if (delta) {
        session.lastAssistantText = (session.lastAssistantText ?? "") + delta;
        session.onEvent({
          type: "text.delta",
          channel: "output",
          delta,
          ts,
        });
      }
      return;
    }

    case "item/reasoning/textDelta":
    case "item/reasoning/summaryTextDelta": {
      const delta = asString(params.delta);
      if (delta) {
        session.onEvent({
          type: "text.delta",
          channel: "thought",
          delta,
          ts,
        });
      }
      return;
    }

    case "item/reasoning/summaryPartAdded": {
      const text = asString(params.text) ?? asString(params.delta);
      if (text) {
        session.onEvent({
          type: "text.delta",
          channel: "thought",
          delta: text,
          ts,
        });
      }
      return;
    }

    case "item/commandExecution/outputDelta": {
      const delta = asString(params.delta);
      const callId = asString(params.itemId) ?? "command";
      if (delta !== undefined) {
        session.onEvent({
          type: "tool.activity",
          callId,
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
      if (!item) return;
      emitCodexItemEvent(session, method === "item/started", item, ts);
      return;
    }

    case "thread/tokenUsage/updated": {
      const usageObj = isRecord(params.tokenUsage) ? params.tokenUsage : params;
      const totals = isRecord(usageObj.total)
        ? usageObj.total
        : isRecord(usageObj.last)
          ? usageObj.last
          : usageObj;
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
        asNumber(usageObj.modelContextWindow) ??
        asNumber(usageObj.contextWindow) ??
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
            error: err instanceof Error ? err.message : String(err),
            ts: Date.now(),
          });
        });
        return;
      }

      if (session.terminalEmittedTurns.has(turnId)) return;
      session.terminalEmittedTurns.add(turnId);
      session.abortCleanup?.();
      session.abortCleanup = undefined;

      if (status === "interrupted" || session.cancelRequested) {
        session.onEvent({ type: "status", status: "cancelled", ts });
        session.onEvent({
          type: "run.terminal",
          outcome: "cancelled",
          ts,
        });
      } else if (status === "failed") {
        const errObj = isRecord(turn.error) ? turn.error : undefined;
        const error =
          asString(errObj?.message) ??
          asString(params.error) ??
          "Codex turn failed";
        session.onEvent({ type: "status", status: "failed", ts });
        session.onEvent({
          type: "run.terminal",
          outcome: "failed",
          error,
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
    if (!isStarted && text) {
      session.lastAssistantText = text;
    }
    return;
  }

  if (type === "commandExecution" || type === "command_execution") {
    const rawCommand = item.command;
    const command = Array.isArray(rawCommand)
      ? rawCommand.map(String).join(" ")
      : asString(rawCommand);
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
    const firstChange = isRecord(changes[0]) ? changes[0] : undefined;
    const filePath = asString(firstChange?.path) ?? asString(item.path);
    const unified =
      asString(firstChange?.diff) ?? asString(item.diff) ?? undefined;
    session.onEvent({
      type: "tool.activity",
      callId,
      name: "file_change",
      kind: "edit",
      phase,
      input: changes.length > 0 ? changes : item,
      ...(filePath
        ? {
            diff: {
              path: filePath,
              ...(unified ? { unified } : {}),
            },
          }
        : {}),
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
    const steps = rawSteps.filter(isRecord).map((step, index) => {
      const rawStatus = asString(step.status);
      const mappedStatus: "pending" | "in_progress" | "completed" | "failed" =
        rawStatus === "completed" || step.completed === true
          ? "completed"
          : rawStatus === "in_progress" || rawStatus === "inProgress"
            ? "in_progress"
            : rawStatus === "failed"
              ? "failed"
              : "pending";
      return {
        id: asString(step.id) ?? String(index + 1),
        title:
          asString(step.title) ?? asString(step.text) ?? `Step ${index + 1}`,
        status: mappedStatus,
      };
    });
    if (steps.length > 0) {
      session.onEvent({ type: "plan.updated", steps, ts });
    }
  }
}
