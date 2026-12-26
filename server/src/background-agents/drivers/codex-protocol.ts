import {
  buildCodexUserInputs,
  type CodexApprovalPolicy,
  type CodexLineHandlerHooks,
  type CodexSandboxMode,
  type CodexSandboxPolicy,
  type CodexSession,
  type CodexTurnConfig,
  encodeCodexApprovalDecision,
  extractCodexModel,
  extractCodexThreadId,
  extractCodexTurnId,
  formatCodexCommand,
  isCodexTurnSettledError,
  mapCodexPermissionMode,
  type PendingCodexApprovalRequest,
  type PendingCodexRpcCall,
} from "./codex/helpers";
import { handleCodexNotification } from "./codex/notifications";
import {
  asString,
  isRecord,
  type PermissionToolKind,
  parseJsonObject,
} from "./shared/json-utils";

export {
  buildCodexUserInputs,
  type CodexApprovalPolicy,
  type CodexLineHandlerHooks,
  type CodexSandboxMode,
  type CodexSandboxPolicy,
  type CodexSession,
  type CodexTurnConfig,
  encodeCodexApprovalDecision,
  extractCodexModel,
  extractCodexThreadId,
  extractCodexTurnId,
  isCodexTurnSettledError,
  mapCodexPermissionMode,
  type PendingCodexApprovalRequest,
  type PendingCodexRpcCall,
};

const CODEX_APPROVAL_OPTIONS = [
  { id: "accept", label: "Allow once", kind: "allow_once" as const },
  {
    id: "acceptForSession",
    label: "Allow for session",
    kind: "allow_always" as const,
  },
  { id: "decline", label: "Deny", kind: "deny" as const },
];

function emitApprovalRequest(
  session: CodexSession,
  opts: {
    requestId: string;
    rpcId: string | number;
    method: string;
    label: string;
    toolName: string;
    kind: PermissionToolKind;
    title: string;
    command?: string;
    filePath?: string;
    diff?: string;
    rawInput: Record<string, unknown>;
    ts: number;
  },
): void {
  session.pendingApprovals.set(opts.requestId, {
    rpcId: opts.rpcId,
    method: opts.method,
  });
  session.onEvent({
    type: "status",
    status: "waiting_permission",
    label: opts.label,
    ts: opts.ts,
  });
  session.onEvent({
    type: "permission.requested",
    requestId: opts.requestId,
    toolName: opts.toolName,
    kind: opts.kind,
    title: opts.title,
    ...(opts.command ? { command: opts.command } : {}),
    ...(opts.filePath ? { filePath: opts.filePath } : {}),
    ...(opts.diff ? { diff: opts.diff } : {}),
    rawInput: opts.rawInput,
    options: CODEX_APPROVAL_OPTIONS,
    ts: opts.ts,
  });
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
  const reason = asString(params.reason);

  if (method === "item/commandExecution/requestApproval") {
    const command = formatCodexCommand(params.command);
    emitApprovalRequest(session, {
      requestId,
      rpcId,
      method,
      label: reason ?? "Waiting for command approval",
      toolName: asString(params.kind) ?? "command_execution",
      kind: "command",
      title:
        reason ??
        (command ? `Run command: ${command}` : "Approve command execution"),
      command,
      rawInput: params,
      ts,
    });
    return;
  }

  if (method === "item/fileChange/requestApproval") {
    const filePath = asString(params.grantRoot) ?? asString(params.path);
    const diff = asString(params.diff);
    emitApprovalRequest(session, {
      requestId,
      rpcId,
      method,
      label: reason ?? "Waiting for file change approval",
      toolName: "file_change",
      kind: "edit",
      title:
        reason ??
        (filePath ? `Modify files in ${filePath}` : "Approve file changes"),
      filePath,
      diff,
      rawInput: params,
      ts,
    });
    return;
  }

  if (method === "item/permissions/requestApproval") {
    emitApprovalRequest(session, {
      requestId,
      rpcId,
      method,
      label: reason ?? "Waiting for permission approval",
      toolName: "permissions",
      kind: "other",
      title: reason ?? "Approve requested permissions",
      rawInput: params,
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

export function handleCodexIncomingLine(
  session: CodexSession,
  line: string,
  hooks: CodexLineHandlerHooks,
): void {
  const parsed = parseJsonObject(line);
  if (!parsed) return;

  // JSON-RPC-lite: "jsonrpc" is optional and never required on incoming frames.
  const method = asString(parsed.method);
  const rpcId =
    typeof parsed.id === "number" || typeof parsed.id === "string"
      ? parsed.id
      : undefined;

  if (!method && rpcId !== undefined) {
    const numericId = typeof rpcId === "number" ? rpcId : Number(rpcId);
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

  const params = isRecord(parsed.params) ? parsed.params : {};
  if (method && rpcId !== undefined) {
    handleCodexServerRequest(session, rpcId, method, params, hooks);
  } else if (method) {
    handleCodexNotification(session, method, params, hooks);
  }
}
