import { realpathSync } from "node:fs";
import { sep } from "node:path";
import type {
  AuthMode,
  BackgroundAgentDriver,
  BgAgentEvent,
  DriverCapabilities,
  DriverCommandConfig,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRunHandle,
  DriverStartInput,
  PermissionReply,
} from "./types";

const BANNED_SERVER_ENV_KEYS = new Set([
  "DATABASE_URL",
  "KEY_ENCRYPTION_KEY",
  "BETTER_AUTH_SECRET",
  "AGENT_TOOL_TOKEN",
]);

const BASE_SAFE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "COLORTERM",
  "TMPDIR",
  "TEMP",
  "TMP",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "NO_COLOR",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "CODEX_HOME",
  "CODEX_PATH",
  "OPENAI_BASE_URL",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
] as const;

const API_KEY_ENV_KEYS = ["OPENAI_API_KEY", "CODEX_API_KEY"] as const;

export const CODEX_APP_SERVER_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: true,
  sessionResume: true,
  sessionFork: true,
  gitWorktree: true,
  interactivePermissions: true,
  structuredDiffs: true,
  mcpInjection: true,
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

type CodexSandboxMode = "read-only" | "workspace-write" | "danger-full-access";

type CodexSandboxPolicy =
  | { type: "readOnly"; networkAccess: boolean }
  | { type: "workspaceWrite"; writableRoots: string[]; networkAccess: boolean }
  | { type: "dangerFullAccess" };

type CodexApprovalPolicy = "untrusted" | "on-request" | "never";

interface PendingRpcCall {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingApprovalRequest {
  rpcId: string | number;
  method: string;
}

interface CodexTurnConfig {
  cwd?: string;
  model?: string;
  effort?: string;
  approvalPolicy: CodexApprovalPolicy;
  sandboxPolicy: CodexSandboxPolicy;
}

interface CodexSession {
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
  pendingRpcs: Map<number, PendingRpcCall>;
  pendingApprovals: Map<string, PendingApprovalRequest>;
  pendingInputs: Map<string, PendingApprovalRequest>;
  nextRpcId: number;
  onEvent: (e: BgAgentEvent) => void;
  abortCleanup?: () => void;
  disposed: boolean;
}

export function buildCodexChildEnv(
  ctx: Pick<DriverConnectionContext, "authMode" | "commandConfig" | "secrets">,
  sourceEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const allow = new Set<string>(BASE_SAFE_ENV_KEYS);
  if (ctx.authMode !== "consumer_oauth") {
    for (const key of API_KEY_ENV_KEYS) {
      allow.add(key);
    }
  }
  for (const key of ctx.commandConfig?.envAllowlist ?? []) {
    allow.add(key);
  }

  for (const banned of BANNED_SERVER_ENV_KEYS) {
    allow.delete(banned);
  }
  if (ctx.authMode === "consumer_oauth") {
    allow.delete("ANTHROPIC_API_KEY");
    allow.delete("OPENAI_API_KEY");
    allow.delete("CODEX_API_KEY");
  }

  const out: Record<string, string> = {};
  for (const key of allow) {
    const val = sourceEnv[key];
    if (typeof val === "string") {
      out[key] = val;
    }
  }

  if (
    ctx.authMode === "api_key" &&
    ctx.secrets?.outboundToken &&
    ctx.secrets.outboundToken.length > 0
  ) {
    out.CODEX_API_KEY = ctx.secrets.outboundToken;
    out.OPENAI_API_KEY = ctx.secrets.outboundToken;
  }

  return out;
}

function resolveSafeWorkspaceCwd(
  requestedCwd: string | undefined,
  commandConfig: DriverCommandConfig | null | undefined,
): string | undefined {
  const allowed = commandConfig?.allowedWorkspaces;
  const candidate = requestedCwd ?? commandConfig?.defaultWorkspace;
  if (allowed && allowed.length > 0) {
    const target = candidate ?? allowed[0];
    if (!target) {
      throw new Error(
        "Workspace path is required when allowedWorkspaces is configured",
      );
    }
    const realTarget = realpathSync(target);
    const permitted = allowed.some((root) => {
      try {
        const realRoot = realpathSync(root);
        const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
        return realTarget === realRoot || realTarget.startsWith(prefix);
      } catch {
        return false;
      }
    });
    if (!permitted) {
      throw new Error(
        `Workspace path "${requestedCwd ?? target}" is outside allowedWorkspaces`,
      );
    }
    return realTarget;
  }
  return candidate ? realpathSync(candidate) : undefined;
}

function mapPermissionMode(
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

function encodeCodexApprovalDecision(reply: PermissionReply): unknown {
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

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function asString(val: unknown): string | undefined {
  return typeof val === "string" ? val : undefined;
}

function asNumber(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function isTurnSettledError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /settled|not in progress|already completed|already finished|no active turn|expectedTurnId|turn.*(not active|ended|completed|interrupted|failed|mismatch)|invalid.*turn/i.test(
    msg,
  );
}

function buildUserInputs(input: {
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

function resolveCommandParts(
  ctx: DriverConnectionContext,
  options: CodexAppServerDriverOptions,
): { command: string; prefixArgs: string[] } {
  const command = ctx.commandConfig?.command ?? options.binary ?? "codex";
  const prefixArgs = [...(ctx.commandConfig?.args ?? options.binaryArgs ?? [])];
  return { command, prefixArgs };
}

function buildAppServerArgv(
  ctx: DriverConnectionContext,
  options: CodexAppServerDriverOptions,
): string[] {
  const { command, prefixArgs } = resolveCommandParts(ctx, options);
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

async function terminateProcess(
  proc: ReturnType<typeof Bun.spawn>,
): Promise<void> {
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    try {
      const stdin = proc.stdin;
      if (stdin && typeof stdin !== "number") {
        stdin.end();
      }
    } catch {
      // ignore closed pipe
    }
    try {
      proc.kill("SIGTERM");
    } catch {
      // already exited
    }
    await Promise.race([
      proc.exited.catch(() => -1),
      new Promise<void>((resolve) => {
        killTimer = setTimeout(() => {
          try {
            proc.kill("SIGKILL");
          } catch {
            // already exited
          }
          resolve();
        }, 500);
      }),
    ]);
  } finally {
    if (killTimer !== undefined) {
      clearTimeout(killTimer);
    }
  }
}

async function runQuickCommand(
  argv: string[],
  env: Record<string, string>,
  timeoutMs: number,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(argv, {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
        reject(new Error(`Command timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });
    const result = await Promise.race([
      Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]),
      timedOut,
    ]);
    return {
      stdout: result[0].trim(),
      stderr: result[1].trim(),
      exitCode: result[2],
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export class CodexAppServerDriver implements BackgroundAgentDriver {
  readonly id = "codex_app_server" as const;
  private readonly options: CodexAppServerDriverOptions;
  private readonly sessions = new Map<string, CodexSession>();
  private readonly processesByConnection = new Map<
    string,
    Set<ReturnType<typeof Bun.spawn>>
  >();

  constructor(options: CodexAppServerDriverOptions = {}) {
    this.options = options;
  }

  private sessionKey(connectionId: string, externalSessionId: string): string {
    return `${connectionId}:${externalSessionId}`;
  }

  private trackProcess(
    connectionId: string,
    proc: ReturnType<typeof Bun.spawn>,
  ): void {
    let set = this.processesByConnection.get(connectionId);
    if (!set) {
      set = new Set();
      this.processesByConnection.set(connectionId, set);
    }
    set.add(proc);
  }

  private untrackProcess(
    connectionId: string,
    proc: ReturnType<typeof Bun.spawn>,
  ): void {
    const set = this.processesByConnection.get(connectionId);
    if (!set) return;
    set.delete(proc);
    if (set.size === 0) {
      this.processesByConnection.delete(connectionId);
    }
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    const { command, prefixArgs } = resolveCommandParts(ctx, this.options);
    const env = buildCodexChildEnv(ctx);
    const timeoutMs = this.options.probeTimeoutMs ?? 5_000;

    let versionOutput: { exitCode: number; stdout: string; stderr: string };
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
        if (loginCheck.exitCode !== 0) {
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

    const cwd = resolveSafeWorkspaceCwd(input.cwd, ctx.commandConfig);
    const { sandbox, sandboxPolicy, approvalPolicy } = mapPermissionMode(
      input.permissionMode,
      cwd,
    );

    const canReuse =
      Boolean(input.externalSessionId) && !input.forkFromExternalSessionId;
    let session =
      canReuse && input.externalSessionId
        ? this.sessions.get(
            this.sessionKey(ctx.connectionId, input.externalSessionId),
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
          threadId = this.extractThreadId(forkRes, input.sessionId);
          resolvedModel = this.extractModel(forkRes) ?? resolvedModel;
        } else if (input.externalSessionId) {
          const resumeRes = await this.sendRpc(session, "thread/resume", {
            threadId: input.externalSessionId,
            ...(cwd ? { cwd } : {}),
            ...(input.model ? { model: input.model } : {}),
            approvalPolicy,
            sandbox,
          });
          threadId = this.extractThreadId(resumeRes, input.externalSessionId);
          resolvedModel = this.extractModel(resumeRes) ?? resolvedModel;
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
          threadId = this.extractThreadId(startRes, input.sessionId);
          resolvedModel = this.extractModel(startRes) ?? resolvedModel;
        }
      } catch (err) {
        await this.destroySession(session);
        throw err;
      }

      session.externalSessionId = threadId;
      this.sessions.set(this.sessionKey(ctx.connectionId, threadId), session);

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
        input: buildUserInputs(input),
        ...(turnConfig.cwd ? { cwd: turnConfig.cwd } : {}),
        ...(turnConfig.model ? { model: turnConfig.model } : {}),
        ...(turnConfig.effort ? { effort: turnConfig.effort } : {}),
        approvalPolicy: turnConfig.approvalPolicy,
        sandboxPolicy: turnConfig.sandboxPolicy,
      });
    } catch (err) {
      if (spawnedNew) {
        const key = this.sessionKey(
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

    const turnId = this.extractTurnId(turnRes, input.runId);
    session.activeTurnId = turnId;
    session.turnSettled = false;
    session.cancelRequested = false;
    session.lastAssistantText = undefined;
    session.terminalEmittedTurns.delete(turnId);

    this.bindAbortSignal(session, input.signal);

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
      this.sessionKey(ctx.connectionId, ref.externalSessionId),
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
        if (!isTurnSettledError(err)) {
          throw err;
        }
        // Turn already settled before turn/steer arrived; fall back seamlessly to turn/start.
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
      this.sessionKey(ctx.connectionId, ref.externalSessionId),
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
    this.writeJsonLine(session, {
      id: pending.rpcId,
      result: { decision },
    });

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
      this.sessionKey(ctx.connectionId, ref.externalSessionId),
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

    this.writeJsonLine(session, {
      id: pending.rpcId,
      result: { answer, text: answer },
    });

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
      this.sessionKey(ctx.connectionId, ref.externalSessionId),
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
      // If the turn already settled or exited, cancellation is still idempotent.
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

    const leftoverProcs = this.processesByConnection.get(connectionId);
    if (leftoverProcs) {
      const list = [...leftoverProcs];
      this.processesByConnection.delete(connectionId);
      await Promise.all(list.map((p) => terminateProcess(p)));
    }
  }

  private async spawnAndInitialize(
    ctx: DriverConnectionContext,
    cwd: string | undefined,
    onEvent: (e: BgAgentEvent) => void,
    signal: AbortSignal,
  ): Promise<CodexSession> {
    const argv = buildAppServerArgv(ctx, this.options);
    const env = buildCodexChildEnv(ctx);
    const proc = Bun.spawn(argv, {
      ...(cwd ? { cwd } : {}),
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.trackProcess(ctx.connectionId, proc);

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

    const onStartupAbort = () => {
      void this.destroySession(session);
    };
    signal.addEventListener("abort", onStartupAbort, { once: true });
    session.abortCleanup = () => {
      signal.removeEventListener("abort", onStartupAbort);
    };

    this.attachStreamLoops(session);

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
      this.writeJsonLine(session, {
        method: "initialized",
        params: {},
      });
    } catch (err) {
      await this.destroySession(session);
      throw err;
    }

    return session;
  }

  private attachStreamLoops(session: CodexSession): void {
    const stdout = session.proc.stdout;
    const stderr = session.proc.stderr;

    const stdoutDone =
      stdout && typeof stdout !== "number"
        ? this.readLfLines(stdout, (line) =>
            this.handleIncomingLine(session, line),
          )
        : Promise.resolve();

    let stderrText = "";
    const stderrDone =
      stderr && typeof stderr !== "number"
        ? this.readTextTail(stderr, (chunk) => {
            if (stderrText.length < 4096) {
              stderrText += chunk;
            }
          })
        : Promise.resolve();

    void Promise.all([stdoutDone, stderrDone]).then(async () => {
      const exitCode = await session.proc.exited.catch(() => -1);
      this.untrackProcess(session.connectionId, session.proc);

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
        const key = this.sessionKey(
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
    });
  }

  private async readLfLines(
    stream: ReadableStream<Uint8Array>,
    onLine: (line: string) => void,
  ): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl = buffer.indexOf("\n");
        while (nl !== -1) {
          let line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (line.endsWith("\r")) {
            line = line.slice(0, -1);
          }
          if (line.length > 0) {
            onLine(line);
          }
          nl = buffer.indexOf("\n");
        }
      }
      buffer += decoder.decode();
      if (buffer.endsWith("\r")) {
        buffer = buffer.slice(0, -1);
      }
      if (buffer.length > 0) {
        onLine(buffer);
      }
    } catch {
      // stream closed during shutdown
    } finally {
      reader.releaseLock();
    }
  }

  private async readTextTail(
    stream: ReadableStream<Uint8Array>,
    onChunk: (text: string) => void,
  ): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder("utf-8");
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        onChunk(decoder.decode(value, { stream: true }));
      }
      const tail = decoder.decode();
      if (tail) onChunk(tail);
    } catch {
      // stream closed
    } finally {
      reader.releaseLock();
    }
  }

  private writeJsonLine(
    session: CodexSession,
    payload: Record<string, unknown>,
  ): void {
    const stdin = session.proc.stdin;
    if (!stdin || typeof stdin === "number") {
      throw new Error("Codex app-server stdin is not writable");
    }
    stdin.write(`${JSON.stringify(payload)}\n`);
    void stdin.flush();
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
        this.writeJsonLine(session, { id, method, params });
      } catch (err) {
        clearTimeout(timer);
        session.pendingRpcs.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private handleIncomingLine(session: CodexSession, line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(parsed)) return;

    // JSON-RPC-lite: "jsonrpc" is optional and NEVER required on incoming frames!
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
      this.handleServerRequest(session, rpcId, method, params);
      return;
    }

    // 3. Server-to-Client Notification (has method, no id)
    if (method) {
      const params = isRecord(parsed.params) ? parsed.params : {};
      this.handleNotification(session, method, params);
    }
  }

  private handleServerRequest(
    session: CodexSession,
    rpcId: string | number,
    method: string,
    params: Record<string, unknown>,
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

    // Unknown server request: reply cleanly with method-not-found error so server never hangs.
    this.writeJsonLine(session, {
      id: rpcId,
      error: { code: -32601, message: `Unsupported client request: ${method}` },
    });
  }

  private handleNotification(
    session: CodexSession,
    method: string,
    params: Record<string, unknown>,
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
        this.emitItemEvent(session, method === "item/started", item, ts);
        return;
      }

      case "thread/tokenUsage/updated": {
        const usageObj = isRecord(params.tokenUsage)
          ? params.tokenUsage
          : params;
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
          void this.startFollowUpTurn(session, nextFollowUp).catch((err) => {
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

  private emitItemEvent(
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
      const path = asString(firstChange?.path) ?? asString(item.path);
      const unified =
        asString(firstChange?.diff) ?? asString(item.diff) ?? undefined;
      session.onEvent({
        type: "tool.activity",
        callId,
        name: "file_change",
        kind: "edit",
        phase,
        input: changes.length > 0 ? changes : item,
        ...(path
          ? {
              diff: {
                path,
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
      const name =
        asString(item.tool) ?? asString(item.name) ?? "mcp_tool_call";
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
    const turnId = this.extractTurnId(turnRes, `turn_${Date.now()}`);
    session.activeTurnId = turnId;
    session.turnSettled = false;
    session.cancelRequested = false;
    session.lastAssistantText = undefined;
    session.terminalEmittedTurns.delete(turnId);
    session.onEvent({ type: "status", status: "running", ts: Date.now() });
  }

  private bindAbortSignal(session: CodexSession, signal: AbortSignal): void {
    session.abortCleanup?.();
    const onAbort = () => {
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
    };
    signal.addEventListener("abort", onAbort, { once: true });
    session.abortCleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
  }

  private extractThreadId(res: unknown, fallback: string): string {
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

  private extractTurnId(res: unknown, fallback: string): string {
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

  private extractModel(res: unknown): string | undefined {
    if (isRecord(res) && typeof res.model === "string") {
      return res.model;
    }
    return undefined;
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
    await terminateProcess(session.proc);
    this.untrackProcess(session.connectionId, session.proc);
  }
}

export function createCodexAppServerDriver(
  options: CodexAppServerDriverOptions = {},
): CodexAppServerDriver {
  return new CodexAppServerDriver(options);
}

// Keep AuthMode referenced cleanly if needed by consumers
export type { AuthMode };
