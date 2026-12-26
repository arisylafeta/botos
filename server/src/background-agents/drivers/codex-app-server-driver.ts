import {
  buildCodexChildEnv,
  CODEX_APP_SERVER_CAPABILITIES,
  type CodexAppServerDriverOptions,
  probeCodexAppServer,
} from "./codex/config";
import {
  buildCodexUserInputs,
  type CodexSession,
  type CodexTurnConfig,
  encodeCodexApprovalDecision,
  isCodexTurnSettledError,
  mapCodexPermissionMode,
  type PendingCodexApprovalRequest,
} from "./codex/helpers";
import {
  applyCodexTurnStarted,
  attachCodexAbortListener,
  destroyCodexSession,
  openCodexThread,
  sendCodexRpc,
  spawnAndInitCodexSession,
  startCodexFollowUpTurn,
} from "./codex/session";
import { resolveDriverWorkspace } from "./env-guard";
import { buildDriverSessionKey } from "./shared/http-utils";
import { SubprocessRegistry } from "./shared/process-utils";
import { writeJsonLineToSubprocess } from "./shared/stream-utils";
import type {
  BackgroundAgentDriver,
  BgAgentEvent,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRunHandle,
  DriverStartInput,
  PermissionReply,
} from "./types";

export {
  buildCodexChildEnv,
  CODEX_APP_SERVER_CAPABILITIES,
  type CodexAppServerDriverOptions,
};

export class CodexAppServerDriver implements BackgroundAgentDriver {
  readonly id = "codex_app_server" as const;
  private readonly options: CodexAppServerDriverOptions;
  private readonly sessions = new Map<string, CodexSession>();
  private readonly processes = new SubprocessRegistry();

  constructor(options: CodexAppServerDriverOptions = {}) {
    this.options = options;
  }

  private requireSession(
    connectionId: string,
    externalSessionId: string,
  ): CodexSession {
    const session = this.sessions.get(
      buildDriverSessionKey(connectionId, externalSessionId),
    );
    if (!session || session.disposed) {
      throw new Error(
        `No active Codex app-server session found for ${externalSessionId}`,
      );
    }
    return session;
  }

  private removeSessionIfCurrent(session: CodexSession): void {
    if (!session.externalSessionId) return;
    const key = buildDriverSessionKey(
      session.connectionId,
      session.externalSessionId,
    );
    if (this.sessions.get(key) === session) this.sessions.delete(key);
  }

  private sendRpc = (
    session: CodexSession,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> =>
    sendCodexRpc(session, method, params, this.options.rpcTimeoutMs ?? 30_000);

  private destroySession = async (session: CodexSession): Promise<void> => {
    await destroyCodexSession(session);
    this.processes.untrack(session.connectionId, session.proc);
  };

  private replyPending(
    session: CodexSession,
    map: Map<string, PendingCodexApprovalRequest>,
    requestId: string,
    kindLabel: string,
    result: Record<string, unknown>,
  ): void {
    const pending = map.get(requestId);
    if (!pending) {
      throw new Error(
        `No pending Codex ${kindLabel} request found for id "${requestId}"`,
      );
    }
    map.delete(requestId);
    writeJsonLineToSubprocess(
      session.proc,
      { id: pending.rpcId, result },
      "Codex app-server",
    );
    session.onEvent({ type: "status", status: "running", ts: Date.now() });
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    return probeCodexAppServer(ctx, this.options);
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    if (input.signal.aborted) {
      throw new DOMException("Run aborted before start", "AbortError");
    }

    const cwd = resolveDriverWorkspace(input.cwd, ctx.commandConfig);
    const { sandbox, sandboxPolicy, approvalPolicy } = mapCodexPermissionMode(
      input.permissionMode,
      cwd,
    );

    const canReuse =
      Boolean(input.externalSessionId) && !input.forkFromExternalSessionId;
    let session =
      canReuse && input.externalSessionId
        ? this.sessions.get(
            buildDriverSessionKey(ctx.connectionId, input.externalSessionId),
          )
        : undefined;
    let spawnedNew = false;

    if (session && !session.disposed) {
      session.onEvent = onEvent;
      session.cancelRequested = false;
    } else {
      spawnedNew = true;
      session = await spawnAndInitCodexSession(
        ctx,
        cwd,
        this.options,
        onEvent,
        input.signal,
        {
          trackProc: (proc) => this.processes.track(ctx.connectionId, proc),
          sendRpc: this.sendRpc,
          startFollowUpTurn: (s, instruction) =>
            startCodexFollowUpTurn(s, instruction, this.sendRpc),
          onProcessExit: (s) => {
            this.processes.untrack(s.connectionId, s.proc);
            this.removeSessionIfCurrent(s);
          },
          destroySession: this.destroySession,
        },
      );

      let threadId: string;
      let resolvedModel: string | undefined;
      try {
        ({ threadId, resolvedModel } = await openCodexThread(
          session,
          input,
          cwd,
          approvalPolicy,
          sandbox,
          this.sendRpc,
        ));
      } catch (err) {
        await this.destroySession(session);
        throw err;
      }

      session.externalSessionId = threadId;
      this.sessions.set(
        buildDriverSessionKey(ctx.connectionId, threadId),
        session,
      );

      if (resolvedModel && !input.model) {
        session.lastTurnConfig = {
          cwd,
          model: resolvedModel,
          effort: input.effort,
          approvalPolicy,
          sandboxPolicy,
        };
      }
    }

    const turnConfig: CodexTurnConfig = {
      cwd,
      model: input.model ?? session.lastTurnConfig?.model,
      effort: input.effort,
      approvalPolicy,
      sandboxPolicy,
    };
    session.lastTurnConfig = turnConfig;

    let turnRes: unknown;
    try {
      turnRes = await this.sendRpc(session, "turn/start", {
        threadId: session.externalSessionId,
        input: buildCodexUserInputs(input),
        ...(turnConfig.cwd ? { cwd: turnConfig.cwd } : {}),
        ...(turnConfig.model ? { model: turnConfig.model } : {}),
        ...(turnConfig.effort ? { effort: turnConfig.effort } : {}),
        approvalPolicy: turnConfig.approvalPolicy,
        sandboxPolicy: turnConfig.sandboxPolicy,
      });
    } catch (err) {
      if (spawnedNew) {
        this.removeSessionIfCurrent(session);
        await this.destroySession(session);
      }
      throw err;
    }

    const turnId = applyCodexTurnStarted(session, turnRes, input.runId);
    attachCodexAbortListener(
      session,
      input.signal,
      this.sendRpc,
      this.destroySession,
    );

    const ts = Date.now();
    onEvent({
      type: "session.bound",
      externalSessionId: session.externalSessionId,
      externalRunId: turnId,
      ...(turnConfig.model ? { model: turnConfig.model } : {}),
      ts,
    });
    onEvent({ type: "status", status: "running", ts });

    return {
      externalSessionId: session.externalSessionId,
      externalRunId: turnId,
      attachRequired: false,
    };
  }

  async steerRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    instruction: string,
    mode: "auto" | "steer" | "follow_up" = "auto",
  ): Promise<void> {
    const session = this.requireSession(
      ctx.connectionId,
      ref.externalSessionId,
    );

    if (mode === "follow_up" && !session.turnSettled && session.activeTurnId) {
      session.followUpQueue.push(instruction);
      return;
    }

    if (!session.turnSettled && session.activeTurnId) {
      try {
        await this.sendRpc(session, "turn/steer", {
          threadId: session.externalSessionId,
          expectedTurnId: session.activeTurnId,
          input: [{ type: "text", text: instruction }],
        });
        return;
      } catch (err) {
        if (!isCodexTurnSettledError(err)) throw err;
        // Turn already settled before turn/steer arrived; fall back cleanly to turn/start.
        session.turnSettled = true;
      }
    }

    await startCodexFollowUpTurn(session, instruction, this.sendRpc);
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const session = this.requireSession(
      ctx.connectionId,
      ref.externalSessionId,
    );
    this.replyPending(
      session,
      session.pendingApprovals,
      requestId,
      "approval",
      {
        decision: encodeCodexApprovalDecision(reply),
      },
    );
  }

  async respondInput(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    answer: string,
  ): Promise<void> {
    const session = this.requireSession(
      ctx.connectionId,
      ref.externalSessionId,
    );
    this.replyPending(session, session.pendingInputs, requestId, "input", {
      answer,
      text: answer,
    });
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    const session = this.sessions.get(
      buildDriverSessionKey(ctx.connectionId, ref.externalSessionId),
    );
    if (!session || session.disposed) return;

    session.cancelRequested = true;
    session.followUpQueue.length = 0;

    try {
      await this.sendRpc(session, "turn/interrupt", {
        threadId: session.externalSessionId,
        turnId: session.activeTurnId ?? ref.externalRunId,
      });
    } catch {
      // Idempotent if the turn already settled or exited.
    }
  }

  async disposeConnection(connectionId: string): Promise<void> {
    const toDestroy: CodexSession[] = [];
    for (const [key, session] of this.sessions) {
      if (session.connectionId === connectionId) {
        toDestroy.push(session);
        this.sessions.delete(key);
      }
    }
    await Promise.all(toDestroy.map((s) => this.destroySession(s)));
    await this.processes.disposeConnection(connectionId);
  }
}

export function createCodexAppServerDriver(
  options: CodexAppServerDriverOptions = {},
): CodexAppServerDriver {
  return new CodexAppServerDriver(options);
}
