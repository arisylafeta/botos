import { handleCodexIncomingLine } from "../codex-protocol";
import {
  bindAbortSignal,
  spawnPipedSubprocess,
  terminateSubprocess,
} from "../shared/process-utils";
import {
  readStrictLfLines,
  writeJsonLineToSubprocess,
} from "../shared/stream-utils";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverStartInput,
} from "../types";
import {
  buildAppServerArgv,
  buildCodexChildEnv,
  type CodexAppServerDriverOptions,
} from "./config";
import {
  type CodexApprovalPolicy,
  type CodexSandboxMode,
  type CodexSession,
  extractCodexModel,
  extractCodexThreadId,
  extractCodexTurnId,
} from "./helpers";

export type SendCodexRpcFn = (
  session: CodexSession,
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown>;

export function sendCodexRpc(
  session: CodexSession,
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number,
): Promise<unknown> {
  if (session.disposed) {
    return Promise.reject(new Error("Codex app-server session is disposed"));
  }
  const id = session.nextRpcId++;
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      session.pendingRpcs.delete(id);
      reject(new Error(`Codex RPC "${method}" timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    session.pendingRpcs.set(id, { resolve, reject, timer });
    try {
      // Codex JSON-RPC-lite omits "jsonrpc": "2.0"
      writeJsonLineToSubprocess(
        session.proc,
        { id, method, params },
        "Codex app-server",
      );
    } catch (err) {
      clearTimeout(timer);
      session.pendingRpcs.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function applyCodexTurnStarted(
  session: CodexSession,
  turnRes: unknown,
  fallbackTurnId: string,
): string {
  const turnId = extractCodexTurnId(turnRes, fallbackTurnId);
  session.activeTurnId = turnId;
  session.turnSettled = false;
  session.cancelRequested = false;
  session.lastAssistantText = undefined;
  session.terminalEmittedTurns.delete(turnId);
  return turnId;
}

function rejectPendingCodexRpcs(session: CodexSession, reason: string): void {
  for (const [, pending] of session.pendingRpcs) {
    clearTimeout(pending.timer);
    pending.reject(new Error(reason));
  }
  session.pendingRpcs.clear();
  session.pendingApprovals.clear();
  session.pendingInputs.clear();
  session.abortCleanup?.();
  session.abortCleanup = undefined;
}

export function attachCodexStreamLoops(
  session: CodexSession,
  stderrPromise: Promise<string>,
  hooks: {
    startFollowUpTurn: (instruction: string) => Promise<void>;
    onProcessExit: () => void;
  },
): void {
  const stdout = session.proc.stdout;
  const stdoutDone =
    stdout && typeof stdout !== "number"
      ? readStrictLfLines(
          stdout,
          (line) =>
            handleCodexIncomingLine(session, line, {
              writeJsonLine: (payload) =>
                writeJsonLineToSubprocess(
                  session.proc,
                  payload,
                  "Codex app-server",
                ),
              startFollowUpTurn: hooks.startFollowUpTurn,
            }),
          { ignoreReadErrors: true },
        )
      : Promise.resolve();

  void Promise.all([stdoutDone, stderrPromise]).then(async ([, stderrText]) => {
    const exitCode = await session.proc.exited.catch(() => -1);
    const errMsg =
      stderrText.trim() ||
      `Codex app-server exited unexpectedly with code ${exitCode}`;

    rejectPendingCodexRpcs(session, errMsg);
    hooks.onProcessExit();

    if (!session.disposed && !session.turnSettled) {
      const turnKey = session.activeTurnId ?? "__exit__";
      if (!session.terminalEmittedTurns.has(turnKey)) {
        session.terminalEmittedTurns.add(turnKey);
        session.turnSettled = true;
        const outcome = session.cancelRequested ? "cancelled" : "failed";
        const ts = Date.now();
        session.onEvent({ type: "status", status: outcome, ts });
        session.onEvent({
          type: "run.terminal",
          outcome,
          ...(outcome === "failed" ? { error: errMsg } : {}),
          exitCode,
          ts,
        });
      }
    }
    session.disposed = true;
  });
}

export async function spawnAndInitCodexSession(
  ctx: DriverConnectionContext,
  cwd: string | undefined,
  options: CodexAppServerDriverOptions,
  onEvent: (e: BgAgentEvent) => void,
  signal: AbortSignal,
  hooks: {
    trackProc: (proc: ReturnType<typeof Bun.spawn>) => void;
    sendRpc: SendCodexRpcFn;
    startFollowUpTurn: (
      session: CodexSession,
      instruction: string,
    ) => Promise<void>;
    onProcessExit: (session: CodexSession) => void;
    destroySession: (session: CodexSession) => Promise<void>;
  },
): Promise<CodexSession> {
  const argv = buildAppServerArgv(ctx, options);
  const env = buildCodexChildEnv(ctx);
  const { proc, stderrPromise } = spawnPipedSubprocess({ argv, cwd, env });
  hooks.trackProc(proc);

  const session: CodexSession = {
    connectionId: ctx.connectionId,
    proc,
    externalSessionId: "",
    turnSettled: true,
    cancelRequested: false,
    followUpQueue: [],
    terminalEmittedTurns: new Set(),
    pendingRpcs: new Map(),
    pendingApprovals: new Map(),
    pendingInputs: new Map(),
    nextRpcId: 1,
    onEvent,
    disposed: false,
  };

  session.abortCleanup = bindAbortSignal(signal, () => {
    void hooks.destroySession(session);
  });

  attachCodexStreamLoops(session, stderrPromise, {
    startFollowUpTurn: (instruction) =>
      hooks.startFollowUpTurn(session, instruction),
    onProcessExit: () => hooks.onProcessExit(session),
  });

  try {
    await hooks.sendRpc(session, "initialize", {
      clientInfo: { name: "supabots", title: "SupaBots", version: "1.0.0" },
      capabilities: { experimentalApi: true },
    });
    // JSON-RPC-lite notification (no id, no required jsonrpc field)
    writeJsonLineToSubprocess(
      session.proc,
      { method: "initialized", params: {} },
      "Codex app-server",
    );
  } catch (err) {
    await hooks.destroySession(session);
    throw err;
  }

  return session;
}

export async function openCodexThread(
  session: CodexSession,
  input: DriverStartInput,
  cwd: string | undefined,
  approvalPolicy: CodexApprovalPolicy,
  sandbox: CodexSandboxMode,
  sendRpc: SendCodexRpcFn,
): Promise<{ threadId: string; resolvedModel: string | undefined }> {
  const base = {
    ...(cwd ? { cwd } : {}),
    ...(input.model ? { model: input.model } : {}),
    approvalPolicy,
    sandbox,
  };
  let res: unknown;
  let fallbackId = input.sessionId;
  if (input.forkFromExternalSessionId) {
    res = await sendRpc(session, "thread/fork", {
      threadId: input.forkFromExternalSessionId,
      ...base,
    });
  } else if (input.externalSessionId) {
    fallbackId = input.externalSessionId;
    res = await sendRpc(session, "thread/resume", {
      threadId: input.externalSessionId,
      ...base,
    });
  } else {
    res = await sendRpc(session, "thread/start", {
      ...base,
      ...(input.instructions
        ? { developerInstructions: input.instructions }
        : {}),
    });
  }
  return {
    threadId: extractCodexThreadId(res, fallbackId),
    resolvedModel: extractCodexModel(res) ?? input.model,
  };
}

export async function startCodexFollowUpTurn(
  session: CodexSession,
  instruction: string,
  sendRpc: SendCodexRpcFn,
): Promise<void> {
  const cfg = session.lastTurnConfig;
  const turnRes = await sendRpc(session, "turn/start", {
    threadId: session.externalSessionId,
    input: [{ type: "text", text: instruction }],
    ...(cfg?.cwd ? { cwd: cfg.cwd } : {}),
    ...(cfg?.model ? { model: cfg.model } : {}),
    ...(cfg?.effort ? { effort: cfg.effort } : {}),
    ...(cfg?.approvalPolicy ? { approvalPolicy: cfg.approvalPolicy } : {}),
    ...(cfg?.sandboxPolicy ? { sandboxPolicy: cfg.sandboxPolicy } : {}),
  });
  applyCodexTurnStarted(session, turnRes, `turn_${Date.now()}`);
  session.onEvent({ type: "status", status: "running", ts: Date.now() });
}

export function attachCodexAbortListener(
  session: CodexSession,
  signal: AbortSignal,
  sendRpc: SendCodexRpcFn,
  destroySession: (session: CodexSession) => Promise<void>,
): void {
  session.abortCleanup?.();
  session.abortCleanup = bindAbortSignal(signal, () => {
    session.cancelRequested = true;
    session.followUpQueue.length = 0;
    if (session.activeTurnId && !session.turnSettled && !session.disposed) {
      void sendRpc(session, "turn/interrupt", {
        threadId: session.externalSessionId,
        turnId: session.activeTurnId,
      }).catch(() => {
        void destroySession(session);
      });
    }
  });
}

export async function destroyCodexSession(
  session: CodexSession,
): Promise<void> {
  session.disposed = true;
  rejectPendingCodexRpcs(session, "Codex app-server session disposed");
  await terminateSubprocess(session.proc);
}
