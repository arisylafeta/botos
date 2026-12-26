import { asString, errorMessage, isRecord } from "../shared/json-utils";
import type { BgAgentEvent, DriverStartInput, PermissionReply } from "../types";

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
  if (mode === "read_only") {
    return {
      sandbox: "read-only",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
      approvalPolicy: "on-request",
    };
  }
  if (mode === "full_auto_sandbox") {
    return {
      sandbox: "danger-full-access",
      sandboxPolicy: { type: "dangerFullAccess" },
      approvalPolicy: "never",
    };
  }
  return {
    sandbox: "workspace-write",
    sandboxPolicy: {
      type: "workspaceWrite",
      writableRoots: cwd ? [cwd] : [],
      networkAccess: false,
    },
    approvalPolicy: mode === "ask_always" ? "untrusted" : "on-request",
  };
}

export function encodeCodexApprovalDecision(reply: PermissionReply): unknown {
  const isAllow =
    reply.decision === "allow_once" ||
    reply.decision === "allow_session" ||
    reply.decision === "allow_always";

  if (reply.policyAmendment !== undefined && isAllow) {
    const amendment = reply.policyAmendment;
    if (Array.isArray(amendment)) {
      return {
        acceptWithExecpolicyAmendment: { execpolicy_amendment: amendment },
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
        acceptWithExecpolicyAmendment: { execpolicy_amendment: amendment },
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
  return /settled|not in progress|already completed|already finished|no active turn|expectedTurnId|turn.*(not active|ended|completed|interrupted|failed|mismatch)|invalid.*turn/i.test(
    errorMessage(err),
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
    if (!att.mimeType.startsWith("image/")) continue;
    if (att.localPath) items.push({ type: "localImage", path: att.localPath });
    else if (att.url) items.push({ type: "image", url: att.url });
  }
  return items;
}

export function extractCodexThreadId(res: unknown, fallback: string): string {
  if (isRecord(res)) {
    if (isRecord(res.thread) && typeof res.thread.id === "string") {
      return res.thread.id;
    }
    if (typeof res.threadId === "string") return res.threadId;
  }
  return fallback;
}

export function extractCodexTurnId(res: unknown, fallback: string): string {
  if (isRecord(res)) {
    if (isRecord(res.turn) && typeof res.turn.id === "string") {
      return res.turn.id;
    }
    if (typeof res.turnId === "string") return res.turnId;
  }
  return fallback;
}

export function extractCodexModel(res: unknown): string | undefined {
  return isRecord(res) && typeof res.model === "string" ? res.model : undefined;
}

export function formatCodexCommand(rawCommand: unknown): string | undefined {
  return Array.isArray(rawCommand)
    ? rawCommand.map(String).join(" ")
    : asString(rawCommand);
}
