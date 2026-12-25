import { realpathSync } from "node:fs";
import { sep } from "node:path";
import type {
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

export const CLAUDE_STOP_HOOK_MAX_ACTIVE = 3;

export const CLAUDE_NATIVE_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: false,
  sessionResume: true,
  sessionFork: true,
  gitWorktree: true,
  interactivePermissions: true,
  structuredDiffs: true,
  mcpInjection: true,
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

export interface ClaudeHttpHookSettings {
  allowedHttpHookUrls: string[];
  hooks: {
    Stop: Array<{
      matcher: string;
      hooks: Array<{
        type: "http";
        url: string;
        headers: Record<string, string>;
        allowedEnvVars: string[];
        timeout: number;
      }>;
    }>;
    SubagentStop: Array<{
      matcher: string;
      hooks: Array<{
        type: "http";
        url: string;
        headers: Record<string, string>;
        allowedEnvVars: string[];
        timeout: number;
      }>;
    }>;
    Notification: Array<{
      matcher: string;
      hooks: Array<{
        type: "http";
        url: string;
        headers: Record<string, string>;
        allowedEnvVars: string[];
        timeout: number;
      }>;
    }>;
    PermissionRequest: Array<{
      matcher: string;
      hooks: Array<{
        type: "http";
        url: string;
        headers: Record<string, string>;
        allowedEnvVars: string[];
        timeout: number;
      }>;
    }>;
  };
}

interface PendingPermissionRequest {
  requestId: string;
  toolName: string;
  rawInput: unknown;
  suggestions?: unknown;
}

interface ClaudeSession {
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
  pendingPermissions: Map<string, PendingPermissionRequest>;
  nextControlReqId: number;
  onEvent: (e: BgAgentEvent) => void;
  abortCleanup?: () => void;
  disposed: boolean;
}

export function buildClaudeHookSettings(
  claudeHookBaseUrl: string,
): ClaudeHttpHookSettings {
  const baseUrl = claudeHookBaseUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = {
    Authorization: `Bearer \${SUPABOTS_HOOK_TOKEN}`,
    "X-Supabots-Run-Assertion": `\${SUPABOTS_RUN_ASSERTION}`,
  };
  const allowedEnvVars = ["SUPABOTS_HOOK_TOKEN", "SUPABOTS_RUN_ASSERTION"];

  return {
    allowedHttpHookUrls: [`${baseUrl}/*`],
    hooks: {
      Stop: [
        {
          matcher: "",
          hooks: [
            {
              type: "http",
              url: `${baseUrl}/stop`,
              headers,
              allowedEnvVars,
              timeout: 15,
            },
          ],
        },
      ],
      SubagentStop: [
        {
          matcher: "",
          hooks: [
            {
              type: "http",
              url: `${baseUrl}/subagent-stop`,
              headers,
              allowedEnvVars,
              timeout: 15,
            },
          ],
        },
      ],
      Notification: [
        {
          matcher: "permission_prompt|idle_prompt",
          hooks: [
            {
              type: "http",
              url: `${baseUrl}/notification`,
              headers,
              allowedEnvVars,
              timeout: 15,
            },
          ],
        },
      ],
      PermissionRequest: [
        {
          matcher: "",
          hooks: [
            {
              type: "http",
              url: `${baseUrl}/permission-request`,
              headers,
              allowedEnvVars,
              timeout: 120,
            },
          ],
        },
      ],
    },
  };
}

export function buildClaudeChildEnv(
  ctx: Pick<DriverConnectionContext, "authMode" | "commandConfig" | "secrets">,
  callbacks?: DriverStartInput["callbacks"],
  sourceEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const allow = new Set<string>(BASE_SAFE_ENV_KEYS);
  if (ctx.authMode !== "consumer_oauth") {
    allow.add("ANTHROPIC_API_KEY");
  }
  for (const key of ctx.commandConfig?.envAllowlist ?? []) {
    allow.add(key);
  }

  for (const banned of BANNED_SERVER_ENV_KEYS) {
    allow.delete(banned);
  }
  // CRITICAL: ANTHROPIC_API_KEY overrides OAuth subscription if present in child env!
  if (ctx.authMode === "consumer_oauth") {
    allow.delete("ANTHROPIC_API_KEY");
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
    out.ANTHROPIC_API_KEY = ctx.secrets.outboundToken;
  }

  if (callbacks?.claudeHookBaseUrl) {
    out.SUPABOTS_HOOK_TOKEN = callbacks.ephemeralToken;
    out.SUPABOTS_RUN_ASSERTION = callbacks.runAssertion;
    out.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP = String(CLAUDE_STOP_HOOK_MAX_ACTIVE);
  }

  // Final hard invariant: consumer_oauth MUST NEVER receive ANTHROPIC_API_KEY.
  if (ctx.authMode === "consumer_oauth") {
    delete out.ANTHROPIC_API_KEY;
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

function inferToolKind(
  toolName: string,
): "command" | "edit" | "network" | "mcp" | "other" {
  const lower = toolName.toLowerCase();
  if (lower === "bash" || lower.includes("shell") || lower.includes("exec")) {
    return "command";
  }
  if (
    lower === "edit" ||
    lower === "write" ||
    lower === "multiedit" ||
    lower === "notebookedit"
  ) {
    return "edit";
  }
  if (lower === "webfetch" || lower === "websearch" || lower.includes("http")) {
    return "network";
  }
  if (lower.startsWith("mcp__")) {
    return "mcp";
  }
  return "other";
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

function extractToolResultText(content: unknown): string | undefined {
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

function resolveCommandParts(
  ctx: DriverConnectionContext,
  options: ClaudeNativeDriverOptions,
): { command: string; prefixArgs: string[] } {
  const command = ctx.commandConfig?.command ?? options.binary ?? "claude";
  const prefixArgs = [...(ctx.commandConfig?.args ?? options.binaryArgs ?? [])];
  return { command, prefixArgs };
}

function buildClaudeArgv(
  ctx: DriverConnectionContext,
  input: DriverStartInput,
  options: ClaudeNativeDriverOptions,
): string[] {
  const { command, prefixArgs } = resolveCommandParts(ctx, options);
  const useHooks = Boolean(input.callbacks.claudeHookBaseUrl);
  const forbidBare = useHooks || ctx.authMode === "consumer_oauth";

  // NEVER pass --bare when hooks or consumer_oauth are used.
  const sanitizedPrefix = forbidBare
    ? prefixArgs.filter((arg) => arg !== "--bare")
    : [...prefixArgs];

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
  if (!sanitizedPrefix.includes("--permission-prompts")) {
    argv.push("--permission-prompts", "host");
  }
  if (!sanitizedPrefix.includes("--permission-mode")) {
    argv.push(
      "--permission-mode",
      mapClaudePermissionMode(input.permissionMode),
    );
  }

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
      // ignore
    }
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
    await Promise.race([
      proc.exited.catch(() => -1),
      new Promise<void>((resolve) => {
        killTimer = setTimeout(() => {
          try {
            proc.kill("SIGKILL");
          } catch {
            // ignore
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

export class ClaudeNativeDriver implements BackgroundAgentDriver {
  readonly id = "claude_native" as const;
  private readonly options: ClaudeNativeDriverOptions;
  private readonly sessionsBySession = new Map<string, ClaudeSession>();
  private readonly sessionsByRun = new Map<string, ClaudeSession>();
  private readonly processesByConnection = new Map<
    string,
    Set<ReturnType<typeof Bun.spawn>>
  >();
  private readonly stopHookActiveCounts = new Map<string, number>();

  constructor(options: ClaudeNativeDriverOptions = {}) {
    this.options = options;
  }

  private sessionKey(connectionId: string, sessionId: string): string {
    return `${connectionId}:${sessionId}`;
  }

  private runKey(connectionId: string, runId: string): string {
    return `${connectionId}:${runId}`;
  }

  private findSession(
    connectionId: string,
    ref: { externalSessionId: string; externalRunId: string },
  ): ClaudeSession | undefined {
    return (
      this.sessionsBySession.get(
        this.sessionKey(connectionId, ref.externalSessionId),
      ) ?? this.sessionsByRun.get(this.runKey(connectionId, ref.externalRunId))
    );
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
    const env = buildClaudeChildEnv(ctx);
    const timeoutMs = this.options.probeTimeoutMs ?? 5_000;

    let versionOut: { exitCode: number; stdout: string; stderr: string };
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
        if (authCheck.exitCode !== 0) {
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

    const cwd = resolveSafeWorkspaceCwd(input.cwd, ctx.commandConfig);
    const canReuse =
      Boolean(input.externalSessionId) && !input.forkFromExternalSessionId;
    const existing =
      canReuse && input.externalSessionId
        ? this.sessionsBySession.get(
            this.sessionKey(ctx.connectionId, input.externalSessionId),
          )
        : undefined;

    if (existing && !existing.disposed) {
      const oldRunKey = this.runKey(ctx.connectionId, existing.runId);
      if (this.sessionsByRun.get(oldRunKey) === existing) {
        this.sessionsByRun.delete(oldRunKey);
      }
      existing.onEvent = onEvent;
      existing.runId = input.runId;
      existing.cancelRequested = false;
      existing.steerInterruptPending = false;
      this.resetTurnState(existing);
      this.sessionsByRun.set(
        this.runKey(ctx.connectionId, input.runId),
        existing,
      );
      this.bindAbortSignal(existing, input.signal);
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
    const proc = Bun.spawn(argv, {
      ...(cwd ? { cwd } : {}),
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.trackProcess(ctx.connectionId, proc);

    let resolveInit!: () => void;
    let rejectInit!: (err: unknown) => void;
    const initReady = new Promise<void>((resolve, reject) => {
      resolveInit = resolve;
      rejectInit = reject;
    });
    // Prevent unhandled rejection if init fails when nobody awaits directly.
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

    // Register immediately so concurrent cancelRun() / abort BEFORE system:init hits the init gate!
    this.sessionsBySession.set(
      this.sessionKey(ctx.connectionId, provisionalSessionId),
      session,
    );
    this.sessionsByRun.set(this.runKey(ctx.connectionId, input.runId), session);

    this.attachStreamLoops(session);
    this.bindAbortSignal(session, input.signal);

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
      // Queue follow-up/auto onto stdin without clobbering the active streaming turn's state.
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

    // CRITICAL WIRE QUIRK: request_id MUST be nested inside `response`, NEVER at the top level!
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

    this.writeJsonLine(session, {
      type: "control_response",
      response: {
        subtype: "success",
        request_id: requestId,
        response: innerDecision,
      },
    });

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

    // CRITICAL LANDMINE: NEVER send control_request: interrupt before system:init arrives!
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
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch (err) {
      throw new Error(
        `Invalid Claude hook JSON payload: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!isRecord(parsed)) {
      throw new Error("Claude hook payload must be a JSON object");
    }

    const ts = Date.now();
    let headerEvent: string | undefined;
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === "x-claude-hook-event") {
        headerEvent = value;
        break;
      }
    }
    const eventName = asString(parsed.hook_event_name) ?? headerEvent ?? "";
    const sessionId = asString(parsed.session_id) ?? "default";

    switch (eventName) {
      case "Stop": {
        const lastMessage = asString(parsed.last_assistant_message);
        const rawActive = parsed.stop_hook_active;
        let activeCount: number;
        if (typeof rawActive === "number" && Number.isFinite(rawActive)) {
          activeCount = Math.max(0, Math.floor(rawActive));
          this.setStopHookCount(sessionId, activeCount);
        } else if (rawActive === true) {
          activeCount = (this.stopHookActiveCounts.get(sessionId) ?? 0) + 1;
          this.setStopHookCount(sessionId, activeCount);
        } else {
          activeCount = 0;
          this.stopHookActiveCounts.delete(sessionId);
        }

        const capExceeded = activeCount > CLAUDE_STOP_HOOK_MAX_ACTIVE;
        if (capExceeded) {
          return [
            {
              type: "status",
              status: "completed",
              label: `stop_hook_active cap (${CLAUDE_STOP_HOOK_MAX_ACTIVE}) exceeded`,
              ts,
            },
            {
              type: "run.terminal",
              outcome: "completed",
              ...(lastMessage ? { summary: lastMessage } : {}),
              structuredOutput: {
                hookEventName: "Stop",
                stopHookActive: true,
                stopHookActiveCount: activeCount,
                stopHookCapExceeded: true,
                allowSteerBlock: false,
              },
              ts,
            },
          ];
        }

        return [
          {
            type: "status",
            status: "completed",
            ...(activeCount > 0
              ? {
                  label: `stop_hook_active (${activeCount}/${CLAUDE_STOP_HOOK_MAX_ACTIVE})`,
                }
              : {}),
            ts,
          },
          {
            type: "run.terminal",
            outcome: "completed",
            ...(lastMessage ? { summary: lastMessage } : {}),
            structuredOutput: {
              hookEventName: "Stop",
              stopHookActive: activeCount > 0,
              stopHookActiveCount: activeCount,
              stopHookCapExceeded: false,
              allowSteerBlock: true,
            },
            ts,
          },
        ];
      }

      case "SubagentStop": {
        const lastMessage = asString(parsed.last_assistant_message);
        const callId =
          asString(parsed.agent_id) ??
          asString(parsed.subagent_id) ??
          `subagent_${ts}`;
        return [
          {
            type: "tool.activity",
            callId,
            name: asString(parsed.agent_name) ?? "subagent",
            kind: "subagent",
            phase: "completed",
            ...(lastMessage ? { output: lastMessage } : {}),
            ts,
          },
        ];
      }

      case "Notification": {
        const notificationType = asString(parsed.notification_type) ?? "";
        const message =
          asString(parsed.message) ??
          asString(parsed.title) ??
          notificationType;

        if (notificationType === "permission_prompt") {
          return [
            {
              type: "status",
              status: "waiting_permission",
              ...(message ? { label: message } : {}),
              ts,
            },
          ];
        }
        if (
          notificationType === "idle_prompt" ||
          notificationType === "elicitation_dialog"
        ) {
          const requestId =
            asString(parsed.notification_id) ?? `notify_${sessionId}_${ts}`;
          return [
            {
              type: "status",
              status: "waiting_input",
              ...(message ? { label: message } : {}),
              ts,
            },
            {
              type: "input.requested",
              requestId,
              prompt: message || "Claude Code is waiting for input",
              inputKind: "question",
              ts,
            },
          ];
        }
        return [
          {
            type: "status",
            status: "running",
            ...(message ? { label: message } : {}),
            ts,
          },
        ];
      }

      case "PermissionRequest": {
        const toolName = asString(parsed.tool_name) ?? "unknown";
        const toolInput = isRecord(parsed.tool_input)
          ? parsed.tool_input
          : isRecord(parsed.input)
            ? parsed.input
            : undefined;
        const requestId =
          asString(parsed.tool_use_id) ??
          asString(parsed.request_id) ??
          `perm_${sessionId}_${ts}`;
        const command = asString(toolInput?.command);
        const filePath =
          asString(toolInput?.file_path) ?? asString(toolInput?.path);

        return [
          {
            type: "status",
            status: "waiting_permission",
            label: `Approve ${toolName}`,
            ts,
          },
          {
            type: "permission.requested",
            requestId,
            toolName,
            kind: inferToolKind(toolName),
            title:
              asString(parsed.decision_reason) ??
              (command ? `${toolName}: ${command}` : `Allow ${toolName}`),
            ...(command ? { command } : {}),
            ...(filePath ? { filePath } : {}),
            ...(toolInput ? { rawInput: toolInput } : {}),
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
          },
        ];
      }

      default:
        return [];
    }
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

    const leftoverProcs = this.processesByConnection.get(connectionId);
    if (leftoverProcs) {
      const list = [...leftoverProcs];
      this.processesByConnection.delete(connectionId);
      await Promise.all(list.map((p) => terminateProcess(p)));
    }
  }

  private setStopHookCount(sessionId: string, count: number): void {
    // Keep bounded so long-lived servers never leak memory across sessions.
    if (
      !this.stopHookActiveCounts.has(sessionId) &&
      this.stopHookActiveCounts.size >= 1000
    ) {
      const oldest = this.stopHookActiveCounts.keys().next().value;
      if (oldest !== undefined) {
        this.stopHookActiveCounts.delete(oldest);
      }
    }
    this.stopHookActiveCounts.set(sessionId, count);
  }

  private resetTurnState(session: ClaudeSession): void {
    session.turnActive = true;
    session.receivedPartialText = false;
    session.receivedPartialThought = false;
    session.seenToolCallIds.clear();
    session.lastAssistantText = undefined;
  }

  private writeUserPrompt(session: ClaudeSession, prompt: string): void {
    this.writeJsonLine(session, {
      type: "user",
      message: {
        role: "user",
        content: prompt,
      },
      parent_tool_use_id: null,
      session_id: session.initReceived ? session.externalSessionId : "",
    });
  }

  private sendInterruptFrame(session: ClaudeSession): void {
    const requestId = `ctrl_int_${session.nextControlReqId++}`;
    this.writeJsonLine(session, {
      type: "control_request",
      request_id: requestId,
      request: {
        subtype: "interrupt",
      },
    });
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

  private attachStreamLoops(session: ClaudeSession): void {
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
    });
  }

  private removeSessionRefs(session: ClaudeSession): void {
    const provKey = this.sessionKey(
      session.connectionId,
      session.provisionalSessionId,
    );
    if (this.sessionsBySession.get(provKey) === session) {
      this.sessionsBySession.delete(provKey);
    }
    const extKey = this.sessionKey(
      session.connectionId,
      session.externalSessionId,
    );
    if (this.sessionsBySession.get(extKey) === session) {
      this.sessionsBySession.delete(extKey);
    }
    const runKey = this.runKey(session.connectionId, session.runId);
    if (this.sessionsByRun.get(runKey) === session) {
      this.sessionsByRun.delete(runKey);
    }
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
      // closed during teardown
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
      // ignore
    } finally {
      reader.releaseLock();
    }
  }

  private writeJsonLine(
    session: ClaudeSession,
    payload: Record<string, unknown>,
  ): void {
    const stdin = session.proc.stdin;
    if (!stdin || typeof stdin === "number") {
      throw new Error("Claude Code stdin is not writable");
    }
    stdin.write(`${JSON.stringify(payload)}\n`);
    void stdin.flush();
  }

  private handleIncomingLine(session: ClaudeSession, line: string): void {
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
          this.sessionsBySession.set(
            this.sessionKey(session.connectionId, sid),
            session,
          );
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
            kind: inferToolKind(toolName),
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
            kind: inferToolKind(name),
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
              kind: inferToolKind(name),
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
          const output = extractToolResultText(block.content);
          session.onEvent({
            type: "tool.activity",
            callId,
            name,
            kind: inferToolKind(name),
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
          this.flushTurnSettledWaiters(session);
          return;
        }

        session.abortCleanup?.();
        session.abortCleanup = undefined;
        this.flushTurnSettledWaiters(session);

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

  private bindAbortSignal(session: ClaudeSession, signal: AbortSignal): void {
    session.abortCleanup?.();
    const onAbort = () => {
      session.cancelRequested = true;
      if (!session.initReceived) {
        // Abort promptly during startup instead of hanging for initTimeoutMs.
        session.rejectInit(
          new DOMException("Run aborted before system:init", "AbortError"),
        );
        return;
      }
      if (!session.disposed && session.turnActive) {
        this.sendInterruptFrame(session);
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    session.abortCleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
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
    await terminateProcess(session.proc);
    this.untrackProcess(session.connectionId, session.proc);
  }
}

export function createClaudeNativeDriver(
  options: ClaudeNativeDriverOptions = {},
): ClaudeNativeDriver {
  return new ClaudeNativeDriver(options);
}
