import {
  buildCodexUserInputs,
  type CodexSession,
  type CodexTurnConfig,
  encodeCodexApprovalDecision,
  extractCodexModel,
  extractCodexThreadId,
  extractCodexTurnId,
  handleCodexIncomingLine,
  isCodexTurnSettledError,
  mapCodexPermissionMode,
} from "./codex-protocol";
import { buildSafeChildEnv, resolveDriverWorkspace } from "./env-guard";
import { buildDriverSessionKey } from "./shared/http-utils";
import {
  bindAbortSignal,
  resolveCommandParts,
  runQuickCommand,
  SubprocessRegistry,
  spawnPipedSubprocess,
  terminateSubprocess,
} from "./shared/process-utils";
import {
  readStrictLfLines,
  writeJsonLineToSubprocess,
} from "./shared/stream-utils";
import type {
  BackgroundAgentDriver,
  BgAgentEvent,
  DriverCapabilities,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRunHandle,
  DriverStartInput,
  PermissionReply,
} from "./types";

const CODEX_EXTRA_SAFE_ENV_KEYS = [
  "CODEX_HOME",
  "CODEX_PATH",
  "OPENAI_BASE_URL",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
] as const;

const CODEX_API_KEY_ENV_KEYS = ["OPENAI_API_KEY", "CODEX_API_KEY"] as const;

export const CODEX_APP_SERVER_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: true,
  sessionResume: true,
  sessionFork: true,
  gitWorktree: true,
  interactivePermissions: true,
  structuredDiffs: true,
  mcpInjection: false,
  httpPushHooks: false,
  pushWebhooks: false,
  costTelemetry: "tokens_only",
  resumableWatchCursor: false,
  modes: ["read-only", "workspace-write", "danger-full-access"],
};

export interface CodexAppServerDriverOptions {
  binary?: string;
  binaryArgs?: readonly string[];
  rpcTimeoutMs?: number;
  probeTimeoutMs?: number;
}

export function buildCodexChildEnv(
  ctx: Pick<DriverConnectionContext, "authMode" | "commandConfig" | "secrets">,
  sourceEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const allowlist: string[] = [
    ...CODEX_EXTRA_SAFE_ENV_KEYS,
    ...(ctx.authMode !== "consumer_oauth" ? CODEX_API_KEY_ENV_KEYS : []),
    ...(ctx.commandConfig?.envAllowlist ?? []),
  ];

  const extras: Record<string, string | undefined> = {};
  if (
    ctx.authMode === "api_key" &&
    ctx.secrets?.outboundToken &&
    ctx.secrets.outboundToken.length > 0
  ) {
    extras.CODEX_API_KEY = ctx.secrets.outboundToken;
    extras.OPENAI_API_KEY = ctx.secrets.outboundToken;
  }

  return buildSafeChildEnv(
    allowlist,
    extras,
    ctx.authMode,
    sourceEnv,
    ctx.authMode === "consumer_oauth" ? CODEX_API_KEY_ENV_KEYS : undefined,
  );
}

function buildAppServerArgv(
  ctx: DriverConnectionContext,
  options: CodexAppServerDriverOptions,
): string[] {
  const { command, prefixArgs } = resolveCommandParts(ctx, {
    binary: options.binary,
    binaryArgs: options.binaryArgs,
    fallbackBinary: "codex",
  });
  const argv = [command, ...prefixArgs];
  if (!prefixArgs.includes("app-server")) {
    argv.push("app-server", "--listen", "stdio://");
  } else if (
    !prefixArgs.includes("--listen") &&
    !prefixArgs.includes("--stdio")
  ) {
    argv.push("--listen", "stdio://");
  }
  return argv;
}

export class CodexAppServerDriver implements BackgroundAgentDriver {
  readonly id = "codex_app_server" as const;
  private readonly options: CodexAppServerDriverOptions;
  private readonly sessions = new Map<string, CodexSession>();
  private readonly processes = new SubprocessRegistry();

  constructor(options: CodexAppServerDriverOptions = {}) {
    this.options = options;
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    const { command, prefixArgs } = resolveCommandParts(ctx, {
      binary: this.options.binary,
      binaryArgs: this.options.binaryArgs,
      fallbackBinary: "codex",
    });
    const env = buildCodexChildEnv(ctx);
    const timeoutMs = this.options.probeTimeoutMs ?? 5_000;

    let versionOutput: Awaited<ReturnType<typeof runQuickCommand>>;
    try {
      versionOutput = await runQuickCommand(
        [command, ...prefixArgs, "--version"],
        env,
        timeoutMs,
      );
    } catch (err) {
      return {
        ok: false,
        status: "offline",
        capabilities: CODEX_APP_SERVER_CAPABILITIES,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (versionOutput.timedOut) {
      return {
        ok: false,
        status: "offline",
        capabilities: CODEX_APP_SERVER_CAPABILITIES,
        error: `Command timed out after ${timeoutMs}ms`,
      };
    }

    if (versionOutput.exitCode !== 0) {
      return {
        ok: false,
        status: "error",
        binaryPath: command,
        capabilities: CODEX_APP_SERVER_CAPABILITIES,
        error:
          versionOutput.stderr ||
          versionOutput.stdout ||
          `codex --version exited with code ${versionOutput.exitCode}`,
      };
    }

    const version = versionOutput.stdout.split("\n")[0]?.trim() || undefined;

    if (ctx.authMode === "api_key") {
      const hasKey = Boolean(env.CODEX_API_KEY || env.OPENAI_API_KEY);
      if (!hasKey) {
        return {
          ok: false,
          status: "needs_auth",
          version,
          binaryPath: command,
          capabilities: CODEX_APP_SERVER_CAPABILITIES,
          authInstructions:
            "Provide OPENAI_API_KEY or CODEX_API_KEY to authenticate Codex in api_key mode.",
        };
      }
      return {
        ok: true,
        status: "online",
        version,
        binaryPath: command,
        capabilities: CODEX_APP_SERVER_CAPABILITIES,
      };
    }

    if (ctx.authMode === "consumer_oauth") {
      try {
        const loginCheck = await runQuickCommand(
          [command, ...prefixArgs, "login", "status"],
          env,
          timeoutMs,
        );
        if (loginCheck.timedOut || loginCheck.exitCode !== 0) {
          return {
            ok: false,
            status: "needs_auth",
            version,
            binaryPath: command,
            capabilities: CODEX_APP_SERVER_CAPABILITIES,
            authInstructions:
              "Run `codex login` (or `codex login --device-auth`) to authenticate.",
          };
        }
      } catch {
        return {
          ok: false,
          status: "needs_auth",
          version,
          binaryPath: command,
          capabilities: CODEX_APP_SERVER_CAPABILITIES,
          authInstructions:
            "Run `codex login` (or `codex login --device-auth`) to authenticate.",
        };
      }
    }

    return {
      ok: true,
      status: "online",
      version,
      binaryPath: command,
      capabilities: CODEX_APP_SERVER_CAPABILITIES,
    };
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
      session = await this.spawnAndInitialize(ctx, cwd, onEvent, input.signal);
      let threadId: string;
      let resolvedModel = input.model;
      try {
        if (input.forkFromExternalSessionId) {
          const forkRes = await this.sendRpc(session, "thread/fork", {
            threadId: input.forkFromExternalSessionId,
            ...(cwd ? { cwd } : {}),
            ...(input.model ? { model: input.model } : {}),
            approvalPolicy,
            sandbox,
          });
          threadId = extractCodexThreadId(forkRes, input.sessionId);
          resolvedModel = extractCodexModel(forkRes) ?? resolvedModel;
        } else if (input.externalSessionId) {
          const resumeRes = await this.sendRpc(session, "thread/resume", {
            threadId: input.externalSessionId,
            ...(cwd ? { cwd } : {}),
            ...(input.model ? { model: input.model } : {}),
            approvalPolicy,
            sandbox,
          });
          threadId = extractCodexThreadId(resumeRes, input.externalSessionId);
          resolvedModel = extractCodexModel(resumeRes) ?? resolvedModel;
        } else {
          const startRes = await this.sendRpc(session, "thread/start", {
            ...(cwd ? { cwd } : {}),
            ...(input.model ? { model: input.model } : {}),
            approvalPolicy,
            sandbox,
            ...(input.instructions
              ? { developerInstructions: input.instructions }
              : {}),
          });
          threadId = extractCodexThreadId(startRes, input.sessionId);
          resolvedModel = extractCodexModel(startRes) ?? resolvedModel;
        }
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
        const key = buildDriverSessionKey(
          ctx.connectionId,
          session.externalSessionId,
        );
        if (this.sessions.get(key) === session) {
          this.sessions.delete(key);
        }
        await this.destroySession(session);
      }
      throw err;
    }

    const turnId = extractCodexTurnId(turnRes, input.runId);
    session.activeTurnId = turnId;
    session.turnSettled = false;
    session.cancelRequested = false;
    session.lastAssistantText = undefined;
    session.terminalEmittedTurns.delete(turnId);

    this.attachAbortListener(session, input.signal);

    onEvent({
      type: "session.bound",
      externalSessionId: session.externalSessionId,
      externalRunId: turnId,
      ...(turnConfig.model ? { model: turnConfig.model } : {}),
      ts: Date.now(),
    });
    onEvent({
      type: "status",
      status: "running",
      ts: Date.now(),
    });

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
    const session = this.sessions.get(
      buildDriverSessionKey(ctx.connectionId, ref.externalSessionId),
    );
    if (!session || session.disposed) {
      throw new Error(
        `No active Codex app-server session found for ${ref.externalSessionId}`,
      );
    }

    const userInput = [{ type: "text", text: instruction }];

    if (mode === "follow_up" && !session.turnSettled && session.activeTurnId) {
      session.followUpQueue.push(instruction);
      return;
    }

    if (!session.turnSettled && session.activeTurnId) {
      try {
        await this.sendRpc(session, "turn/steer", {
          threadId: session.externalSessionId,
          expectedTurnId: session.activeTurnId,
          input: userInput,
        });
        return;
      } catch (err) {
        if (!isCodexTurnSettledError(err)) {
          throw err;
        }
        // Turn already settled before turn/steer arrived; fall back cleanly to turn/start.
        session.turnSettled = true;
      }
    }

    await this.startFollowUpTurn(session, instruction);
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const session = this.sessions.get(
      buildDriverSessionKey(ctx.connectionId, ref.externalSessionId),
    );
    if (!session || session.disposed) {
      throw new Error(
        `No active Codex app-server session found for ${ref.externalSessionId}`,
      );
    }

    const pending = session.pendingApprovals.get(requestId);
    if (!pending) {
      throw new Error(
        `No pending Codex approval request found for id "${requestId}"`,
      );
    }
    session.pendingApprovals.delete(requestId);

    const decision = encodeCodexApprovalDecision(reply);
    writeJsonLineToSubprocess(
      session.proc,
      { id: pending.rpcId, result: { decision } },
      "Codex app-server",
    );

    session.onEvent({
      type: "status",
      status: "running",
      ts: Date.now(),
    });
  }

  async respondInput(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    answer: string,
  ): Promise<void> {
    const session = this.sessions.get(
      buildDriverSessionKey(ctx.connectionId, ref.externalSessionId),
    );
    if (!session || session.disposed) {
      throw new Error(
        `No active Codex app-server session found for ${ref.externalSessionId}`,
      );
    }

    const pending = session.pendingInputs.get(requestId);
    if (!pending) {
      throw new Error(
        `No pending Codex input request found for id "${requestId}"`,
      );
    }
    session.pendingInputs.delete(requestId);

    writeJsonLineToSubprocess(
      session.proc,
      { id: pending.rpcId, result: { answer, text: answer } },
      "Codex app-server",
    );

    session.onEvent({
      type: "status",
      status: "running",
      ts: Date.now(),
    });
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    const session = this.sessions.get(
      buildDriverSessionKey(ctx.connectionId, ref.externalSessionId),
    );
    if (!session || session.disposed) {
      return;
    }
    session.cancelRequested = true;
    session.followUpQueue.length = 0;

    const turnId = session.activeTurnId ?? ref.externalRunId;
    try {
      await this.sendRpc(session, "turn/interrupt", {
        threadId: session.externalSessionId,
        turnId,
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

  private async spawnAndInitialize(
    ctx: DriverConnectionContext,
    cwd: string | undefined,
    onEvent: (e: BgAgentEvent) => void,
    signal: AbortSignal,
  ): Promise<CodexSession> {
    const argv = buildAppServerArgv(ctx, this.options);
    const env = buildCodexChildEnv(ctx);
    const { proc, stderrPromise } = spawnPipedSubprocess({ argv, cwd, env });
    this.processes.track(ctx.connectionId, proc);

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
      void this.destroySession(session);
    });

    this.attachStreamLoops(session, stderrPromise);

    try {
      await this.sendRpc(session, "initialize", {
        clientInfo: {
          name: "supabots",
          title: "SupaBots",
          version: "1.0.0",
        },
        capabilities: {
          experimentalApi: true,
        },
      });
      // JSON-RPC-lite notification (no id, no required jsonrpc field)
      writeJsonLineToSubprocess(
        session.proc,
        { method: "initialized", params: {} },
        "Codex app-server",
      );
    } catch (err) {
      await this.destroySession(session);
      throw err;
    }

    return session;
  }

  private attachStreamLoops(
    session: CodexSession,
    stderrPromise: Promise<string>,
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
                startFollowUpTurn: (instruction) =>
                  this.startFollowUpTurn(session, instruction),
              }),
            { ignoreReadErrors: true },
          )
        : Promise.resolve();

    void Promise.all([stdoutDone, stderrPromise]).then(
      async ([, stderrText]) => {
        const exitCode = await session.proc.exited.catch(() => -1);
        this.processes.untrack(session.connectionId, session.proc);

        const errMsg =
          stderrText.trim() ||
          `Codex app-server exited unexpectedly with code ${exitCode}`;

        for (const [, pending] of session.pendingRpcs) {
          clearTimeout(pending.timer);
          pending.reject(new Error(errMsg));
        }
        session.pendingRpcs.clear();
        session.pendingApprovals.clear();
        session.pendingInputs.clear();
        session.abortCleanup?.();
        session.abortCleanup = undefined;

        if (session.externalSessionId) {
          const key = buildDriverSessionKey(
            session.connectionId,
            session.externalSessionId,
          );
          if (this.sessions.get(key) === session) {
            this.sessions.delete(key);
          }
        }

        if (!session.disposed && !session.turnSettled) {
          const turnKey = session.activeTurnId ?? "__exit__";
          if (!session.terminalEmittedTurns.has(turnKey)) {
            session.terminalEmittedTurns.add(turnKey);
            session.turnSettled = true;
            const outcome = session.cancelRequested ? "cancelled" : "failed";
            session.onEvent({
              type: "status",
              status: outcome,
              ts: Date.now(),
            });
            session.onEvent({
              type: "run.terminal",
              outcome,
              ...(outcome === "failed" ? { error: errMsg } : {}),
              exitCode,
              ts: Date.now(),
            });
          }
        }
        session.disposed = true;
      },
    );
  }

  private sendRpc(
    session: CodexSession,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (session.disposed) {
      return Promise.reject(new Error("Codex app-server session is disposed"));
    }
    const id = session.nextRpcId++;
    const timeoutMs = this.options.rpcTimeoutMs ?? 30_000;

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pendingRpcs.delete(id);
        reject(
          new Error(`Codex RPC "${method}" timed out after ${timeoutMs}ms`),
        );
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

  private async startFollowUpTurn(
    session: CodexSession,
    instruction: string,
  ): Promise<void> {
    const cfg = session.lastTurnConfig;
    const turnRes = await this.sendRpc(session, "turn/start", {
      threadId: session.externalSessionId,
      input: [{ type: "text", text: instruction }],
      ...(cfg?.cwd ? { cwd: cfg.cwd } : {}),
      ...(cfg?.model ? { model: cfg.model } : {}),
      ...(cfg?.effort ? { effort: cfg.effort } : {}),
      ...(cfg?.approvalPolicy ? { approvalPolicy: cfg.approvalPolicy } : {}),
      ...(cfg?.sandboxPolicy ? { sandboxPolicy: cfg.sandboxPolicy } : {}),
    });
    const turnId = extractCodexTurnId(turnRes, `turn_${Date.now()}`);
    session.activeTurnId = turnId;
    session.turnSettled = false;
    session.cancelRequested = false;
    session.lastAssistantText = undefined;
    session.terminalEmittedTurns.delete(turnId);
    session.onEvent({ type: "status", status: "running", ts: Date.now() });
  }

  private attachAbortListener(
    session: CodexSession,
    signal: AbortSignal,
  ): void {
    session.abortCleanup?.();
    session.abortCleanup = bindAbortSignal(signal, () => {
      session.cancelRequested = true;
      session.followUpQueue.length = 0;
      if (session.activeTurnId && !session.turnSettled && !session.disposed) {
        void this.sendRpc(session, "turn/interrupt", {
          threadId: session.externalSessionId,
          turnId: session.activeTurnId,
        }).catch(() => {
          void this.destroySession(session);
        });
      }
    });
  }

  private async destroySession(session: CodexSession): Promise<void> {
    session.disposed = true;
    session.abortCleanup?.();
    session.abortCleanup = undefined;
    for (const [, pending] of session.pendingRpcs) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Codex app-server session disposed"));
    }
    session.pendingRpcs.clear();
    session.pendingApprovals.clear();
    session.pendingInputs.clear();
    await terminateSubprocess(session.proc);
    this.processes.untrack(session.connectionId, session.proc);
  }
}

export function createCodexAppServerDriver(
  options: CodexAppServerDriverOptions = {},
): CodexAppServerDriver {
  return new CodexAppServerDriver(options);
}
