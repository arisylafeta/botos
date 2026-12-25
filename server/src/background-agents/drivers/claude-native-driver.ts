import {
  buildClaudeHookSettings,
  CLAUDE_STOP_HOOK_MAX_ACTIVE,
  type ClaudeHttpHookSettings,
  ingestClaudeHookWebhook,
} from "./claude-hooks";
import {
  type ClaudeSession,
  handleClaudeIncomingLine,
} from "./claude-stream-parser";
import { buildSafeChildEnv, resolveDriverWorkspace } from "./env-guard";
import { buildDriverSessionKey } from "./shared/http-utils";
import { isRecord } from "./shared/json-utils";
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

export {
  buildClaudeHookSettings,
  CLAUDE_STOP_HOOK_MAX_ACTIVE,
  type ClaudeHttpHookSettings,
};

const CLAUDE_EXTRA_SAFE_ENV_KEYS = [
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_STOP_HOOK_BLOCK_CAP",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_MODEL",
  "AWS_REGION",
  "AWS_PROFILE",
  "CLOUD_ML_REGION",
  "ANTHROPIC_VERTEX_PROJECT_ID",
] as const;

const CLAUDE_STRIPPED_VALUE_FLAGS = new Set([
  "--permission-mode",
  "--permission-prompts",
  "--permission-prompt-tool",
]);

const CLAUDE_STRIPPED_BOOLEAN_FLAGS = new Set([
  "--dangerously-skip-permissions",
  "--allow-dangerously-skip-permissions",
]);

export const CLAUDE_NATIVE_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: false,
  sessionResume: true,
  sessionFork: true,
  gitWorktree: true,
  interactivePermissions: true,
  structuredDiffs: true,
  mcpInjection: false,
  httpPushHooks: true,
  pushWebhooks: true,
  costTelemetry: "exact",
  resumableWatchCursor: false,
  modes: [
    "plan",
    "default",
    "acceptEdits",
    "auto",
    "dontAsk",
    "bypassPermissions",
  ],
};

export interface ClaudeNativeDriverOptions {
  binary?: string;
  binaryArgs?: readonly string[];
  initTimeoutMs?: number;
  interruptWaitMs?: number;
  probeTimeoutMs?: number;
}

export function buildClaudeChildEnv(
  ctx: Pick<DriverConnectionContext, "authMode" | "commandConfig" | "secrets">,
  callbacks?: DriverStartInput["callbacks"],
  sourceEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const allowlist: string[] = [
    ...CLAUDE_EXTRA_SAFE_ENV_KEYS,
    ...(ctx.authMode !== "consumer_oauth" ? ["ANTHROPIC_API_KEY"] : []),
    ...(ctx.commandConfig?.envAllowlist ?? []),
  ];

  const extras: Record<string, string | undefined> = {};
  if (
    ctx.authMode === "api_key" &&
    ctx.secrets?.outboundToken &&
    ctx.secrets.outboundToken.length > 0
  ) {
    extras.ANTHROPIC_API_KEY = ctx.secrets.outboundToken;
  }
  if (callbacks?.claudeHookBaseUrl) {
    extras.SUPABOTS_HOOK_TOKEN = callbacks.ephemeralToken;
    extras.SUPABOTS_RUN_ASSERTION = callbacks.runAssertion;
    extras.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP = String(
      CLAUDE_STOP_HOOK_MAX_ACTIVE,
    );
  }

  return buildSafeChildEnv(allowlist, extras, ctx.authMode, sourceEnv);
}

function mapClaudePermissionMode(
  mode: DriverStartInput["permissionMode"],
): string {
  switch (mode) {
    case "read_only":
      return "plan";
    case "ask_always":
      return "default";
    case "full_auto_sandbox":
      return "bypassPermissions";
    default:
      return "acceptEdits";
  }
}

/**
 * Strips permission-escalation flags (and `--bare` / `--settings` when forbidden)
 * from caller-supplied prefix arguments so runtime permission enforcement can never
 * be bypassed via `commandConfig.args`.
 */
function sanitizeClaudePrefixArgs(
  prefixArgs: readonly string[],
  opts: { forbidBare: boolean; useHooks: boolean },
): string[] {
  const out: string[] = [];
  for (let i = 0; i < prefixArgs.length; i += 1) {
    const arg = prefixArgs[i];
    if (arg === undefined) continue;
    if (opts.forbidBare && arg === "--bare") {
      continue;
    }
    if (CLAUDE_STRIPPED_BOOLEAN_FLAGS.has(arg)) {
      continue;
    }
    const isStrippedValueFlag =
      CLAUDE_STRIPPED_VALUE_FLAGS.has(arg) ||
      (opts.useHooks && arg === "--settings");
    if (isStrippedValueFlag) {
      const next = prefixArgs[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        i += 1;
      }
      continue;
    }
    const matchesInlineValueFlag =
      [...CLAUDE_STRIPPED_VALUE_FLAGS].some((flag) =>
        arg.startsWith(`${flag}=`),
      ) ||
      (opts.useHooks && arg.startsWith("--settings="));
    if (matchesInlineValueFlag) {
      continue;
    }
    out.push(arg);
  }
  return out;
}

function buildClaudeArgv(
  ctx: DriverConnectionContext,
  input: DriverStartInput,
  options: ClaudeNativeDriverOptions,
): string[] {
  const { command, prefixArgs } = resolveCommandParts(ctx, {
    binary: options.binary,
    binaryArgs: options.binaryArgs,
    fallbackBinary: "claude",
  });
  const useHooks = Boolean(input.callbacks.claudeHookBaseUrl);
  const forbidBare = useHooks || ctx.authMode === "consumer_oauth";
  const sanitizedPrefix = sanitizeClaudePrefixArgs(prefixArgs, {
    forbidBare,
    useHooks,
  });

  const argv = [command, ...sanitizedPrefix];

  if (!sanitizedPrefix.includes("-p") && !sanitizedPrefix.includes("--print")) {
    argv.push("-p");
  }
  if (!sanitizedPrefix.includes("--input-format")) {
    argv.push("--input-format", "stream-json");
  }
  if (!sanitizedPrefix.includes("--output-format")) {
    argv.push("--output-format", "stream-json");
  }
  if (!sanitizedPrefix.includes("--verbose")) {
    argv.push("--verbose");
  }
  if (!sanitizedPrefix.includes("--include-partial-messages")) {
    argv.push("--include-partial-messages");
  }

  // Always emit authoritative permission flags after stripping user-supplied copies.
  argv.push(
    "--permission-prompts",
    "host",
    "--permission-mode",
    mapClaudePermissionMode(input.permissionMode),
  );

  if (input.model && !sanitizedPrefix.includes("--model")) {
    argv.push("--model", input.model);
  }
  if (input.effort && !sanitizedPrefix.includes("--effort")) {
    argv.push("--effort", input.effort);
  }
  if (
    input.maxBudgetUsd !== undefined &&
    input.maxBudgetUsd > 0 &&
    !sanitizedPrefix.includes("--max-budget-usd")
  ) {
    argv.push("--max-budget-usd", String(input.maxBudgetUsd));
  }

  if (input.forkFromExternalSessionId) {
    argv.push("--resume", input.forkFromExternalSessionId, "--fork-session");
  } else if (input.externalSessionId) {
    argv.push("--resume", input.externalSessionId);
  }

  if (input.instructions) {
    argv.push("--append-system-prompt", input.instructions);
  }

  if (useHooks) {
    const settings = buildClaudeHookSettings(input.callbacks.claudeHookBaseUrl);
    argv.push("--settings", JSON.stringify(settings));
  }

  return argv;
}

export class ClaudeNativeDriver implements BackgroundAgentDriver {
  readonly id = "claude_native" as const;
  private readonly options: ClaudeNativeDriverOptions;
  private readonly sessionsBySession = new Map<string, ClaudeSession>();
  private readonly sessionsByRun = new Map<string, ClaudeSession>();
  private readonly processes = new SubprocessRegistry();
  private readonly stopHookActiveCounts = new Map<string, number>();

  constructor(options: ClaudeNativeDriverOptions = {}) {
    this.options = options;
  }

  private findSession(
    connectionId: string,
    ref: { externalSessionId: string; externalRunId: string },
  ): ClaudeSession | undefined {
    return (
      this.sessionsBySession.get(
        buildDriverSessionKey(connectionId, ref.externalSessionId),
      ) ??
      this.sessionsByRun.get(
        buildDriverSessionKey(connectionId, ref.externalRunId),
      )
    );
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    const { command, prefixArgs } = resolveCommandParts(ctx, {
      binary: this.options.binary,
      binaryArgs: this.options.binaryArgs,
      fallbackBinary: "claude",
    });
    const env = buildClaudeChildEnv(ctx);
    const timeoutMs = this.options.probeTimeoutMs ?? 5_000;

    let versionOut: Awaited<ReturnType<typeof runQuickCommand>>;
    try {
      versionOut = await runQuickCommand(
        [command, ...prefixArgs, "--version"],
        env,
        timeoutMs,
      );
    } catch (err) {
      return {
        ok: false,
        status: "offline",
        capabilities: CLAUDE_NATIVE_CAPABILITIES,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (versionOut.timedOut) {
      return {
        ok: false,
        status: "offline",
        capabilities: CLAUDE_NATIVE_CAPABILITIES,
        error: `Command timed out after ${timeoutMs}ms`,
      };
    }

    if (versionOut.exitCode !== 0) {
      return {
        ok: false,
        status: "error",
        binaryPath: command,
        capabilities: CLAUDE_NATIVE_CAPABILITIES,
        error:
          versionOut.stderr ||
          versionOut.stdout ||
          `claude --version exited with code ${versionOut.exitCode}`,
      };
    }

    const version = versionOut.stdout.split("\n")[0]?.trim() || undefined;

    if (ctx.authMode === "api_key") {
      if (!env.ANTHROPIC_API_KEY) {
        return {
          ok: false,
          status: "needs_auth",
          version,
          binaryPath: command,
          capabilities: CLAUDE_NATIVE_CAPABILITIES,
          authInstructions:
            "Provide ANTHROPIC_API_KEY to authenticate Claude Code in api_key mode.",
        };
      }
      return {
        ok: true,
        status: "online",
        version,
        binaryPath: command,
        capabilities: CLAUDE_NATIVE_CAPABILITIES,
      };
    }

    if (ctx.authMode === "consumer_oauth") {
      try {
        const authCheck = await runQuickCommand(
          [command, ...prefixArgs, "auth", "status", "--json"],
          env,
          timeoutMs,
        );
        if (authCheck.timedOut || authCheck.exitCode !== 0) {
          return {
            ok: false,
            status: "needs_auth",
            version,
            binaryPath: command,
            capabilities: CLAUDE_NATIVE_CAPABILITIES,
            authInstructions:
              "Run `claude auth login --claudeai` (or `claude setup-token`) to authenticate.",
          };
        }
        try {
          const parsed = JSON.parse(authCheck.stdout) as unknown;
          if (isRecord(parsed) && parsed.loggedIn === false) {
            return {
              ok: false,
              status: "needs_auth",
              version,
              binaryPath: command,
              capabilities: CLAUDE_NATIVE_CAPABILITIES,
              authInstructions:
                "Run `claude auth login --claudeai` (or `claude setup-token`) to authenticate.",
            };
          }
        } catch {
          // non-JSON stdout with exitCode 0 treated as online
        }
      } catch {
        return {
          ok: false,
          status: "needs_auth",
          version,
          binaryPath: command,
          capabilities: CLAUDE_NATIVE_CAPABILITIES,
          authInstructions:
            "Run `claude auth login --claudeai` (or `claude setup-token`) to authenticate.",
        };
      }
    }

    return {
      ok: true,
      status: "online",
      version,
      binaryPath: command,
      capabilities: CLAUDE_NATIVE_CAPABILITIES,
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
    const canReuse =
      Boolean(input.externalSessionId) && !input.forkFromExternalSessionId;
    const existing =
      canReuse && input.externalSessionId
        ? this.sessionsBySession.get(
            buildDriverSessionKey(ctx.connectionId, input.externalSessionId),
          )
        : undefined;

    if (existing && !existing.disposed) {
      const oldRunKey = buildDriverSessionKey(ctx.connectionId, existing.runId);
      if (this.sessionsByRun.get(oldRunKey) === existing) {
        this.sessionsByRun.delete(oldRunKey);
      }
      existing.onEvent = onEvent;
      existing.runId = input.runId;
      existing.cancelRequested = false;
      existing.steerInterruptPending = false;
      this.resetTurnState(existing);
      this.sessionsByRun.set(
        buildDriverSessionKey(ctx.connectionId, input.runId),
        existing,
      );
      this.attachAbortListener(existing, input.signal);
      this.writeUserPrompt(existing, input.prompt);
      onEvent({
        type: "session.bound",
        externalSessionId: existing.externalSessionId,
        externalRunId: input.runId,
        ...(existing.model ? { model: existing.model } : {}),
        ts: Date.now(),
      });
      onEvent({ type: "status", status: "running", ts: Date.now() });
      return {
        externalSessionId: existing.externalSessionId,
        externalRunId: input.runId,
        attachRequired: false,
      };
    }

    const argv = buildClaudeArgv(ctx, input, this.options);
    const env = buildClaudeChildEnv(ctx, input.callbacks);
    const { proc, stderrPromise } = spawnPipedSubprocess({ argv, cwd, env });
    this.processes.track(ctx.connectionId, proc);

    let resolveInit!: () => void;
    let rejectInit!: (err: unknown) => void;
    const initReady = new Promise<void>((resolve, reject) => {
      resolveInit = resolve;
      rejectInit = reject;
    });
    initReady.catch(() => {});

    const provisionalSessionId = input.externalSessionId ?? input.sessionId;
    const session: ClaudeSession = {
      connectionId: ctx.connectionId,
      proc,
      provisionalSessionId,
      runId: input.runId,
      externalSessionId: provisionalSessionId,
      model: input.model,
      initReceived: false,
      initReady,
      resolveInit,
      rejectInit,
      turnActive: true,
      cancelRequested: false,
      steerInterruptPending: false,
      receivedPartialText: false,
      receivedPartialThought: false,
      seenToolCallIds: new Set(),
      toolNamesById: new Map(),
      turnSettledWaiters: [],
      pendingPermissions: new Map(),
      nextControlReqId: 1,
      onEvent,
      disposed: false,
    };

    // Register immediately so concurrent cancelRun() / abort BEFORE system:init hits the init gate.
    this.sessionsBySession.set(
      buildDriverSessionKey(ctx.connectionId, provisionalSessionId),
      session,
    );
    this.sessionsByRun.set(
      buildDriverSessionKey(ctx.connectionId, input.runId),
      session,
    );

    this.attachStreamLoops(session, stderrPromise);
    this.attachAbortListener(session, input.signal);

    // Send initial user frame over stream-json stdin
    this.writeUserPrompt(session, input.prompt);

    const initTimeoutMs = this.options.initTimeoutMs ?? 30_000;
    let initTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        session.initReady,
        new Promise<never>((_, reject) => {
          initTimer = setTimeout(() => {
            reject(
              new Error(
                `Claude Code did not emit system:init within ${initTimeoutMs}ms`,
              ),
            );
          }, initTimeoutMs);
        }),
      ]);
    } catch (err) {
      await this.destroySession(session);
      throw err;
    } finally {
      if (initTimer !== undefined) {
        clearTimeout(initTimer);
      }
    }

    return {
      externalSessionId: session.externalSessionId,
      externalRunId: input.runId,
      attachRequired: false,
    };
  }

  async steerRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    instruction: string,
    mode: "auto" | "steer" | "follow_up" = "auto",
  ): Promise<void> {
    const session = this.findSession(ctx.connectionId, ref);
    if (!session || session.disposed) {
      throw new Error(
        `No active Claude native session found for ${ref.externalSessionId}`,
      );
    }

    await this.waitForInit(session);

    if (mode === "steer" && session.turnActive) {
      session.steerInterruptPending = true;
      const settledPromise = this.waitForTurnSettled(
        session,
        this.options.interruptWaitMs ?? 5_000,
      );
      this.sendInterruptFrame(session);
      try {
        await settledPromise;
      } finally {
        session.steerInterruptPending = false;
      }
      if (session.disposed) {
        throw new Error(
          `Claude native session disposed during steer for ${ref.externalSessionId}`,
        );
      }
      session.cancelRequested = false;
      this.resetTurnState(session);
      this.writeUserPrompt(session, instruction);
      session.onEvent({ type: "status", status: "running", ts: Date.now() });
      return;
    }

    if (session.turnActive) {
      this.writeUserPrompt(session, instruction);
      return;
    }

    session.cancelRequested = false;
    this.resetTurnState(session);
    this.writeUserPrompt(session, instruction);
    session.onEvent({ type: "status", status: "running", ts: Date.now() });
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const session = this.findSession(ctx.connectionId, ref);
    if (!session || session.disposed) {
      throw new Error(
        `No active Claude native session found for ${ref.externalSessionId}`,
      );
    }

    const pending = session.pendingPermissions.get(requestId);
    if (!pending) {
      throw new Error(
        `No pending Claude permission request found for id "${requestId}"`,
      );
    }
    session.pendingPermissions.delete(requestId);

    if (reply.decision === "cancel") {
      session.cancelRequested = true;
    }

    const isAllow =
      reply.decision === "allow_once" ||
      reply.decision === "allow_session" ||
      reply.decision === "allow_always";

    // Wire requirement: request_id MUST be nested inside `response`, never top-level.
    const innerDecision: Record<string, unknown> = isAllow
      ? {
          behavior: "allow",
          updatedInput:
            reply.updatedInput !== undefined
              ? reply.updatedInput
              : (pending.rawInput ?? {}),
          ...(reply.decision === "allow_always" &&
          pending.suggestions !== undefined
            ? { updatedPermissions: pending.suggestions }
            : {}),
        }
      : {
          behavior: "deny",
          message: reply.note ?? "Denied by user",
          interrupt: reply.decision === "cancel",
        };

    writeJsonLineToSubprocess(
      session.proc,
      {
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          response: innerDecision,
        },
      },
      "Claude Code",
    );

    session.onEvent({ type: "status", status: "running", ts: Date.now() });
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    const session = this.findSession(ctx.connectionId, ref);
    if (!session || session.disposed) {
      return;
    }
    session.cancelRequested = true;

    // Never send control_request: interrupt before system:init arrives.
    try {
      await this.waitForInit(session);
    } catch {
      return;
    }

    if (session.disposed) return;
    this.sendInterruptFrame(session);
  }

  async ingestWebhook(
    rawBody: string,
    headers: Record<string, string>,
  ): Promise<BgAgentEvent[]> {
    return ingestClaudeHookWebhook(rawBody, headers, this.stopHookActiveCounts);
  }

  async disposeConnection(connectionId: string): Promise<void> {
    const unique = new Set<ClaudeSession>();
    for (const [key, session] of this.sessionsBySession) {
      if (session.connectionId === connectionId) {
        unique.add(session);
        this.sessionsBySession.delete(key);
      }
    }
    for (const [key, session] of this.sessionsByRun) {
      if (session.connectionId === connectionId) {
        unique.add(session);
        this.sessionsByRun.delete(key);
      }
    }
    await Promise.all([...unique].map((s) => this.destroySession(s)));
    await this.processes.disposeConnection(connectionId);
  }

  private resetTurnState(session: ClaudeSession): void {
    session.turnActive = true;
    session.receivedPartialText = false;
    session.receivedPartialThought = false;
    session.seenToolCallIds.clear();
    session.lastAssistantText = undefined;
  }

  private writeUserPrompt(session: ClaudeSession, prompt: string): void {
    writeJsonLineToSubprocess(
      session.proc,
      {
        type: "user",
        message: {
          role: "user",
          content: prompt,
        },
        parent_tool_use_id: null,
        session_id: session.initReceived ? session.externalSessionId : "",
      },
      "Claude Code",
    );
  }

  private sendInterruptFrame(session: ClaudeSession): void {
    const requestId = `ctrl_int_${session.nextControlReqId++}`;
    writeJsonLineToSubprocess(
      session.proc,
      {
        type: "control_request",
        request_id: requestId,
        request: {
          subtype: "interrupt",
        },
      },
      "Claude Code",
    );
  }

  private async waitForInit(session: ClaudeSession): Promise<void> {
    if (session.initReceived) return;
    await session.initReady;
  }

  private waitForTurnSettled(
    session: ClaudeSession,
    timeoutMs: number,
  ): Promise<void> {
    if (!session.turnActive) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      session.turnSettledWaiters.push(done);
    });
  }

  private flushTurnSettledWaiters(session: ClaudeSession): void {
    const waiters = session.turnSettledWaiters.splice(0);
    for (const resolve of waiters) {
      resolve();
    }
  }

  private attachStreamLoops(
    session: ClaudeSession,
    stderrPromise: Promise<string>,
  ): void {
    const stdout = session.proc.stdout;
    const stdoutDone =
      stdout && typeof stdout !== "number"
        ? readStrictLfLines(
            stdout,
            (line) =>
              handleClaudeIncomingLine(session, line, {
                onSessionIdBound: (sid) => {
                  this.sessionsBySession.set(
                    buildDriverSessionKey(session.connectionId, sid),
                    session,
                  );
                },
                onTurnSettled: () => {
                  this.flushTurnSettledWaiters(session);
                },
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
          `Claude Code exited unexpectedly with code ${exitCode}`;

        if (!session.initReceived) {
          session.rejectInit(new Error(errMsg));
        }

        session.pendingPermissions.clear();
        session.abortCleanup?.();
        session.abortCleanup = undefined;
        this.flushTurnSettledWaiters(session);

        this.removeSessionRefs(session);

        if (!session.disposed && session.turnActive) {
          session.turnActive = false;
          const outcome = session.cancelRequested ? "cancelled" : "failed";
          session.onEvent({ type: "status", status: outcome, ts: Date.now() });
          session.onEvent({
            type: "run.terminal",
            outcome,
            ...(outcome === "failed" ? { error: errMsg } : {}),
            exitCode,
            ts: Date.now(),
          });
        }
        session.disposed = true;
      },
    );
  }

  private removeSessionRefs(session: ClaudeSession): void {
    const provKey = buildDriverSessionKey(
      session.connectionId,
      session.provisionalSessionId,
    );
    if (this.sessionsBySession.get(provKey) === session) {
      this.sessionsBySession.delete(provKey);
    }
    const extKey = buildDriverSessionKey(
      session.connectionId,
      session.externalSessionId,
    );
    if (this.sessionsBySession.get(extKey) === session) {
      this.sessionsBySession.delete(extKey);
    }
    const runKey = buildDriverSessionKey(session.connectionId, session.runId);
    if (this.sessionsByRun.get(runKey) === session) {
      this.sessionsByRun.delete(runKey);
    }
  }

  private attachAbortListener(
    session: ClaudeSession,
    signal: AbortSignal,
  ): void {
    session.abortCleanup?.();
    session.abortCleanup = bindAbortSignal(signal, () => {
      session.cancelRequested = true;
      if (!session.initReceived) {
        session.rejectInit(
          new DOMException("Run aborted before system:init", "AbortError"),
        );
        return;
      }
      if (!session.disposed && session.turnActive) {
        this.sendInterruptFrame(session);
      }
    });
  }

  private async destroySession(session: ClaudeSession): Promise<void> {
    session.disposed = true;
    session.abortCleanup?.();
    session.abortCleanup = undefined;
    if (!session.initReceived) {
      session.rejectInit(new Error("Claude native session disposed"));
    }
    this.flushTurnSettledWaiters(session);
    session.pendingPermissions.clear();
    this.removeSessionRefs(session);
    await terminateSubprocess(session.proc);
    this.processes.untrack(session.connectionId, session.proc);
  }
}

export function createClaudeNativeDriver(
  options: ClaudeNativeDriverOptions = {},
): ClaudeNativeDriver {
  return new ClaudeNativeDriver(options);
}
