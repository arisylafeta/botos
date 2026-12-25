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
  "PI_CODING_AGENT_DIR",
  "PI_CODING_AGENT_SESSION_DIR",
] as const;

export const PI_RPC_CAPABILITIES: DriverCapabilities = {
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
  costTelemetry: "exact",
  resumableWatchCursor: false,
  modes: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
};

export interface PiRpcDriverOptions {
  binary?: string;
  binaryArgs?: readonly string[];
  rpcTimeoutMs?: number;
  probeTimeoutMs?: number;
}

interface PiRpcResponse {
  type: "response";
  id?: string;
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

interface PendingRpcCommand {
  resolve: (res: PiRpcResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingExtensionUiRequest {
  id: string;
  method: "confirm" | "select" | "input" | "editor";
  options?: string[];
}

interface PiSession {
  connectionId: string;
  proc: ReturnType<typeof Bun.spawn>;
  externalSessionId: string;
  sessionFilePath?: string;
  model?: string;
  runId: string;
  turnSettled: boolean;
  promptInFlight: boolean;
  cancelRequested: boolean;
  terminalEmitted: boolean;
  lastAssistantText?: string;
  lastError?: string;
  pendingRpcs: Map<string, PendingRpcCommand>;
  pendingUiRequests: Map<string, PendingExtensionUiRequest>;
  toolArgsByCallId: Map<string, unknown>;
  nextReqId: number;
  onEvent: (e: BgAgentEvent) => void;
  abortCleanup?: () => void;
  disposed: boolean;
}

export function buildPiChildEnv(
  ctx: Pick<DriverConnectionContext, "authMode" | "commandConfig" | "secrets">,
  sourceEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const allow = new Set<string>(BASE_SAFE_ENV_KEYS);
  for (const key of ctx.commandConfig?.envAllowlist ?? []) {
    allow.add(key);
  }

  for (const banned of BANNED_SERVER_ENV_KEYS) {
    allow.delete(banned);
  }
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

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function asString(val: unknown): string | undefined {
  return typeof val === "string" ? val : undefined;
}

function asNumber(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function inferToolKind(toolName: string): string {
  const lower = toolName.toLowerCase();
  if (lower === "bash" || lower.includes("exec") || lower.includes("shell")) {
    return "command";
  }
  if (lower === "edit" || lower === "write") {
    return "edit";
  }
  if (
    lower === "read" ||
    lower === "grep" ||
    lower === "find" ||
    lower === "ls"
  ) {
    return "read";
  }
  return "tool";
}

function stringifyToolResult(result: unknown): string | undefined {
  if (result === undefined || result === null) return undefined;
  if (typeof result === "string") return result;
  if (isRecord(result) && Array.isArray(result.content)) {
    const texts = result.content
      .filter(isRecord)
      .map((item) => asString(item.text))
      .filter((t): t is string => Boolean(t));
    if (texts.length > 0) return texts.join("\n");
  }
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

function extractPiDiff(
  toolName: string,
  args: unknown,
  result: unknown,
):
  | { path: string; oldText?: string; newText?: string; unified?: string }
  | undefined {
  const lower = toolName.toLowerCase();
  if (lower !== "edit" && lower !== "write") return undefined;
  const argRec = isRecord(args) ? args : undefined;
  const resRec = isRecord(result) ? result : undefined;
  const details = isRecord(resRec?.details) ? resRec.details : undefined;
  const path =
    asString(argRec?.path) ??
    asString(argRec?.file_path) ??
    asString(details?.path);
  if (!path) return undefined;
  const unified = asString(details?.diff);
  const oldText = asString(argRec?.oldText) ?? asString(argRec?.old_string);
  const newText =
    asString(argRec?.newText) ??
    asString(argRec?.new_string) ??
    asString(argRec?.content);
  return {
    path,
    ...(oldText !== undefined ? { oldText } : {}),
    ...(newText !== undefined ? { newText } : {}),
    ...(unified !== undefined ? { unified } : {}),
  };
}

function parseForkTarget(input: DriverStartInput): {
  sessionArg?: string;
  forkEntryId?: string;
  lookupForkMessage?: boolean;
} {
  const forkRef = input.forkFromExternalSessionId;
  if (!forkRef) {
    return { sessionArg: input.externalSessionId };
  }
  const hashIdx = forkRef.indexOf("#");
  if (hashIdx > 0) {
    return {
      sessionArg: forkRef.slice(0, hashIdx),
      forkEntryId: forkRef.slice(hashIdx + 1),
    };
  }
  if (input.externalSessionId) {
    return {
      sessionArg: input.externalSessionId,
      forkEntryId: forkRef,
    };
  }
  if (forkRef.endsWith(".jsonl") || forkRef.includes("/")) {
    return {
      sessionArg: forkRef,
      lookupForkMessage: true,
    };
  }
  return {
    forkEntryId: forkRef,
  };
}

function resolveCommandParts(
  ctx: DriverConnectionContext,
  options: PiRpcDriverOptions,
): { command: string; prefixArgs: string[] } {
  const command = ctx.commandConfig?.command ?? options.binary ?? "pi";
  const prefixArgs = [...(ctx.commandConfig?.args ?? options.binaryArgs ?? [])];
  return { command, prefixArgs };
}

function buildPiRpcArgv(
  ctx: DriverConnectionContext,
  input: DriverStartInput,
  sessionArg: string | undefined,
  options: PiRpcDriverOptions,
): string[] {
  const { command, prefixArgs } = resolveCommandParts(ctx, options);
  const argv = [command, ...prefixArgs];

  if (!prefixArgs.includes("--mode")) {
    argv.push("--mode", "rpc");
  }
  if (!prefixArgs.includes("--no-themes")) {
    argv.push("--no-themes");
  }
  if (input.model && !prefixArgs.includes("--model")) {
    argv.push("--model", input.model);
  }
  if (input.effort && !prefixArgs.includes("--thinking")) {
    argv.push("--thinking", input.effort);
  }
  if (sessionArg && !prefixArgs.includes("--session")) {
    argv.push("--session", sessionArg);
  }

  return argv;
}

function extractModelFromState(
  data: Record<string, unknown>,
): string | undefined {
  if (typeof data.model === "string") return data.model;
  if (isRecord(data.model)) {
    const id = asString(data.model.id);
    const provider = asString(data.model.provider);
    if (id && provider) return `${provider}/${id}`;
    return id;
  }
  return undefined;
}

function extractMessageText(message: unknown): string | undefined {
  if (!isRecord(message)) return undefined;
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const texts = content
      .filter(isRecord)
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string);
    return texts.length > 0 ? texts.join("") : undefined;
  }
  return undefined;
}

function extractMessageUsage(
  message: unknown,
  model: string | undefined,
  ts: number,
): BgAgentEvent | undefined {
  if (!isRecord(message) || !isRecord(message.usage)) return undefined;
  const u = message.usage;
  const inputTokens = asNumber(u.input) ?? asNumber(u.inputTokens);
  const outputTokens = asNumber(u.output) ?? asNumber(u.outputTokens);
  const cacheRead = asNumber(u.cacheRead);
  const cacheWrite = asNumber(u.cacheWrite);
  const cachedTokens =
    cacheRead !== undefined || cacheWrite !== undefined
      ? (cacheRead ?? 0) + (cacheWrite ?? 0)
      : asNumber(u.cachedTokens);
  const costObj = isRecord(u.cost) ? u.cost : undefined;
  const costTotal = asNumber(costObj?.total) ?? asNumber(u.costUsd);
  const costUsdMicros =
    costTotal !== undefined ? Math.round(costTotal * 1_000_000) : undefined;

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedTokens === undefined &&
    costUsdMicros === undefined
  ) {
    return undefined;
  }

  return {
    type: "usage",
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(costUsdMicros !== undefined ? { costUsdMicros } : {}),
    ...(model ? { model } : {}),
    ts,
  };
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

export class PiRpcDriver implements BackgroundAgentDriver {
  readonly id = "pi_rpc" as const;
  private readonly options: PiRpcDriverOptions;
  private readonly sessions = new Map<string, PiSession>();
  private readonly processesByConnection = new Map<
    string,
    Set<ReturnType<typeof Bun.spawn>>
  >();

  constructor(options: PiRpcDriverOptions = {}) {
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
    const env = buildPiChildEnv(ctx);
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
        capabilities: PI_RPC_CAPABILITIES,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (versionOut.exitCode !== 0) {
      return {
        ok: false,
        status: "error",
        binaryPath: command,
        capabilities: PI_RPC_CAPABILITIES,
        error:
          versionOut.stderr ||
          versionOut.stdout ||
          `pi --version exited with code ${versionOut.exitCode}`,
      };
    }

    return {
      ok: true,
      status: "online",
      version: versionOut.stdout.split("\n")[0]?.trim() || undefined,
      binaryPath: command,
      capabilities: PI_RPC_CAPABILITIES,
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
    const forkTarget = parseForkTarget(input);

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
      session.runId = input.runId;
      session.cancelRequested = false;
      session.terminalEmitted = false;
      session.lastAssistantText = undefined;
      session.lastError = undefined;
    } else {
      spawnedNew = true;
      const spawned = this.spawnSession(
        ctx,
        input,
        cwd,
        forkTarget.sessionArg,
        onEvent,
      );
      session = spawned;
      const onStartupAbort = () => {
        void this.destroySession(spawned);
      };
      input.signal.addEventListener("abort", onStartupAbort, { once: true });
      spawned.abortCleanup = () => {
        input.signal.removeEventListener("abort", onStartupAbort);
      };
      try {
        if (input.forkFromExternalSessionId) {
          let entryId = forkTarget.forkEntryId;
          if (!entryId && forkTarget.lookupForkMessage) {
            const forkMsgs = await this.sendCommand(session, {
              type: "get_fork_messages",
            });
            if (forkMsgs.success && isRecord(forkMsgs.data)) {
              const msgs = Array.isArray(forkMsgs.data.messages)
                ? forkMsgs.data.messages
                : [];
              const lastMsg = msgs.at(-1);
              if (isRecord(lastMsg) && typeof lastMsg.entryId === "string") {
                entryId = lastMsg.entryId;
              }
            }
            entryId = entryId ?? input.forkFromExternalSessionId;
          }
          const forkRes = await this.sendCommand(session, {
            type: "fork",
            entryId: entryId ?? input.forkFromExternalSessionId,
          });
          if (!forkRes.success) {
            throw new Error(forkRes.error ?? "Pi fork failed");
          }
        }

        const stateRes = await this.sendCommand(session, {
          type: "get_state",
        });
        if (stateRes.success && isRecord(stateRes.data)) {
          const stateSessionId = asString(stateRes.data.sessionId);
          if (stateSessionId) {
            session.externalSessionId = stateSessionId;
          }
          const sessionFile = asString(stateRes.data.sessionFile);
          if (sessionFile) {
            session.sessionFilePath = sessionFile;
          }
          const stateModel = extractModelFromState(stateRes.data);
          if (stateModel) {
            session.model = stateModel;
          }
        }
      } catch (err) {
        await this.destroySession(session);
        throw err;
      }

      this.sessions.set(
        this.sessionKey(ctx.connectionId, session.externalSessionId),
        session,
      );
    }

    if (input.signal.aborted) {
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
      throw new DOMException("Run aborted before prompt", "AbortError");
    }

    onEvent({
      type: "session.bound",
      externalSessionId: session.externalSessionId,
      externalRunId: input.runId,
      ...(session.model ? { model: session.model } : {}),
      ...(session.sessionFilePath
        ? { sessionFilePath: session.sessionFilePath }
        : {}),
      ts: Date.now(),
    });

    session.promptInFlight = true;
    session.turnSettled = false;
    session.terminalEmitted = false;
    this.bindAbortSignal(session, input.signal);

    const promptText = input.instructions
      ? `${input.instructions}\n\n${input.prompt}`
      : input.prompt;

    let promptRes: PiRpcResponse;
    try {
      promptRes = await this.sendCommand(session, {
        type: "prompt",
        message: promptText,
      });
    } catch (err) {
      session.promptInFlight = false;
      session.turnSettled = true;
      session.abortCleanup?.();
      session.abortCleanup = undefined;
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
    session.promptInFlight = false;

    if (!promptRes.success) {
      const errMsg = promptRes.error ?? "Pi prompt command failed";
      session.turnSettled = true;
      session.terminalEmitted = true;
      session.abortCleanup?.();
      session.abortCleanup = undefined;
      onEvent({ type: "status", status: "failed", ts: Date.now() });
      onEvent({
        type: "run.terminal",
        outcome: "failed",
        error: errMsg,
        ts: Date.now(),
      });
      throw new Error(errMsg);
    }

    // CRITICAL SEP-2026 WIRE QUIRK: if data.disposition === "handled", extension consumed it;
    // Pi will NOT emit agent_settled, so emit terminal immediately without hanging!
    const disposition = isRecord(promptRes.data)
      ? asString(promptRes.data.disposition)
      : undefined;

    if (disposition === "handled") {
      session.turnSettled = true;
      session.terminalEmitted = true;
      session.abortCleanup?.();
      session.abortCleanup = undefined;
      const summary =
        (isRecord(promptRes.data)
          ? asString(promptRes.data.message)
          : undefined) ?? "Handled by Pi extension";
      const ts = Date.now();
      onEvent({ type: "status", status: "completed", label: "handled", ts });
      onEvent({
        type: "run.terminal",
        outcome: "completed",
        summary,
        structuredOutput: promptRes.data,
        ts,
      });
    } else {
      session.turnSettled = false;
      session.terminalEmitted = false;
      onEvent({ type: "status", status: "running", ts: Date.now() });
      if (input.signal.aborted || session.cancelRequested) {
        this.dispatchAbortCommands(session);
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
    const session = this.sessions.get(
      this.sessionKey(ctx.connectionId, ref.externalSessionId),
    );
    if (!session || session.disposed) {
      throw new Error(
        `No active Pi RPC session found for ${ref.externalSessionId}`,
      );
    }

    if (mode === "follow_up") {
      const res = await this.sendCommand(session, {
        type: "follow_up",
        message: instruction,
      });
      if (!res.success) {
        throw new Error(res.error ?? "Pi follow_up command failed");
      }
      const disp = isRecord(res.data)
        ? asString(res.data.disposition)
        : undefined;
      if (disp !== "handled") {
        session.turnSettled = false;
        session.terminalEmitted = false;
      }
      return;
    }

    if (mode === "steer" || (mode === "auto" && !session.turnSettled)) {
      const res = await this.sendCommand(session, {
        type: "steer",
        message: instruction,
      });
      if (res.success) {
        return;
      }
      // If Pi rejected steer because the session went idle, fall back to prompt cleanly.
      const promptRes = await this.sendCommand(session, {
        type: "prompt",
        message: instruction,
      });
      if (!promptRes.success) {
        throw new Error(promptRes.error ?? res.error ?? "Pi steer failed");
      }
      this.handlePromptDisposition(session, promptRes);
      return;
    }

    const promptRes = await this.sendCommand(session, {
      type: "prompt",
      message: instruction,
    });
    if (!promptRes.success) {
      throw new Error(promptRes.error ?? "Pi prompt command failed");
    }
    this.handlePromptDisposition(session, promptRes);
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
        `No active Pi RPC session found for ${ref.externalSessionId}`,
      );
    }

    const pending = session.pendingUiRequests.get(requestId);
    if (!pending) {
      throw new Error(
        `No pending Pi extension UI request found for id "${requestId}"`,
      );
    }
    session.pendingUiRequests.delete(requestId);

    if (reply.decision === "cancel") {
      this.writeJsonLine(session, {
        type: "extension_ui_response",
        id: requestId,
        cancelled: true,
      });
    } else if (pending.method === "confirm") {
      const confirmed =
        reply.decision === "allow_once" ||
        reply.decision === "allow_session" ||
        reply.decision === "allow_always";
      this.writeJsonLine(session, {
        type: "extension_ui_response",
        id: requestId,
        confirmed,
      });
    } else if (reply.decision === "deny") {
      this.writeJsonLine(session, {
        type: "extension_ui_response",
        id: requestId,
        cancelled: true,
      });
    } else {
      const value = reply.optionId ?? reply.note ?? pending.options?.[0] ?? "";
      this.writeJsonLine(session, {
        type: "extension_ui_response",
        id: requestId,
        value,
      });
    }

    session.onEvent({ type: "status", status: "running", ts: Date.now() });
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
        `No active Pi RPC session found for ${ref.externalSessionId}`,
      );
    }

    const pending = session.pendingUiRequests.get(requestId);
    if (!pending) {
      throw new Error(
        `No pending Pi extension UI request found for id "${requestId}"`,
      );
    }
    session.pendingUiRequests.delete(requestId);

    if (pending.method === "confirm") {
      const normalized = answer.trim().toLowerCase();
      if (normalized === "cancel") {
        this.writeJsonLine(session, {
          type: "extension_ui_response",
          id: requestId,
          cancelled: true,
        });
      } else {
        const confirmed =
          normalized === "true" ||
          normalized === "yes" ||
          normalized === "y" ||
          normalized === "allow" ||
          normalized === "confirm";
        this.writeJsonLine(session, {
          type: "extension_ui_response",
          id: requestId,
          confirmed,
        });
      }
    } else {
      this.writeJsonLine(session, {
        type: "extension_ui_response",
        id: requestId,
        value: answer,
      });
    }

    session.onEvent({ type: "status", status: "running", ts: Date.now() });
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

    // Mirror Pi TUI Escape semantics: clear_queue FIRST, then abort!
    try {
      await this.sendCommand(session, { type: "clear_queue" });
    } catch {
      // Proceed to abort even if clear_queue fails.
    }
    try {
      await this.sendCommand(session, { type: "abort" });
    } catch {
      // Idempotent if already settled or exited.
    }
  }

  async disposeConnection(connectionId: string): Promise<void> {
    const toDestroy: PiSession[] = [];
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

  private handlePromptDisposition(
    session: PiSession,
    promptRes: PiRpcResponse,
  ): void {
    const disposition = isRecord(promptRes.data)
      ? asString(promptRes.data.disposition)
      : undefined;
    if (disposition === "handled") {
      session.turnSettled = true;
      session.terminalEmitted = true;
      const summary =
        (isRecord(promptRes.data)
          ? asString(promptRes.data.message)
          : undefined) ?? "Handled by Pi extension";
      const ts = Date.now();
      session.onEvent({
        type: "status",
        status: "completed",
        label: "handled",
        ts,
      });
      session.onEvent({
        type: "run.terminal",
        outcome: "completed",
        summary,
        structuredOutput: promptRes.data,
        ts,
      });
    } else {
      session.turnSettled = false;
      session.terminalEmitted = false;
      session.onEvent({ type: "status", status: "running", ts: Date.now() });
    }
  }

  private spawnSession(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    cwd: string | undefined,
    sessionArg: string | undefined,
    onEvent: (e: BgAgentEvent) => void,
  ): PiSession {
    const argv = buildPiRpcArgv(ctx, input, sessionArg, this.options);
    const env = buildPiChildEnv(ctx);
    const proc = Bun.spawn(argv, {
      ...(cwd ? { cwd } : {}),
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.trackProcess(ctx.connectionId, proc);

    const session: PiSession = {
      connectionId: ctx.connectionId,
      proc,
      externalSessionId: input.externalSessionId ?? input.sessionId,
      model: input.model,
      runId: input.runId,
      turnSettled: true,
      promptInFlight: false,
      cancelRequested: false,
      terminalEmitted: false,
      pendingRpcs: new Map(),
      pendingUiRequests: new Map(),
      toolArgsByCallId: new Map(),
      nextReqId: 1,
      onEvent,
      disposed: false,
    };

    this.attachStreamLoops(session);
    return session;
  }

  private attachStreamLoops(session: PiSession): void {
    const stdout = session.proc.stdout;
    const stderr = session.proc.stderr;

    // CRITICAL: Strict LF-only (\n) framing — NEVER split on \u2028 or \u2029!
    const stdoutDone =
      stdout && typeof stdout !== "number"
        ? this.readStrictLfLines(stdout, (line) =>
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
        `Pi RPC process exited unexpectedly with code ${exitCode}`;

      for (const [, pending] of session.pendingRpcs) {
        clearTimeout(pending.timer);
        pending.reject(new Error(errMsg));
      }
      session.pendingRpcs.clear();
      session.pendingUiRequests.clear();
      session.abortCleanup?.();
      session.abortCleanup = undefined;

      const key = this.sessionKey(
        session.connectionId,
        session.externalSessionId,
      );
      if (this.sessions.get(key) === session) {
        this.sessions.delete(key);
      }

      if (
        !session.disposed &&
        !session.turnSettled &&
        !session.terminalEmitted
      ) {
        session.turnSettled = true;
        session.terminalEmitted = true;
        const outcome = session.cancelRequested
          ? "cancelled"
          : session.lastAssistantText && exitCode === 0
            ? "completed"
            : "failed";
        session.onEvent({ type: "status", status: outcome, ts: Date.now() });
        session.onEvent({
          type: "run.terminal",
          outcome,
          ...(outcome === "completed" && session.lastAssistantText
            ? { summary: session.lastAssistantText }
            : {}),
          ...(outcome === "failed"
            ? { error: session.lastError ?? errMsg }
            : {}),
          exitCode,
          ts: Date.now(),
        });
      }
      session.disposed = true;
    });
  }

  /**
   * Strict LF-only (\n, 0x0A) NDJSON framing: strips optional trailing \r (0x0D),
   * and NEVER splits on Unicode line/paragraph separators (\u2028 / \u2029).
   */
  private async readStrictLfLines(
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
    session: PiSession,
    payload: Record<string, unknown>,
  ): void {
    const stdin = session.proc.stdin;
    if (!stdin || typeof stdin === "number") {
      throw new Error("Pi RPC stdin is not writable");
    }
    stdin.write(`${JSON.stringify(payload)}\n`);
    void stdin.flush();
  }

  private sendCommand(
    session: PiSession,
    command: Record<string, unknown>,
  ): Promise<PiRpcResponse> {
    if (session.disposed) {
      return Promise.reject(new Error("Pi RPC session is disposed"));
    }
    const id = `pi_req_${session.nextReqId++}`;
    const timeoutMs = this.options.rpcTimeoutMs ?? 30_000;
    const commandType = asString(command.type) ?? "unknown";

    return new Promise<PiRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pendingRpcs.delete(id);
        reject(
          new Error(`Pi RPC "${commandType}" timed out after ${timeoutMs}ms`),
        );
      }, timeoutMs);

      session.pendingRpcs.set(id, { resolve, reject, timer });

      try {
        this.writeJsonLine(session, { ...command, id });
      } catch (err) {
        clearTimeout(timer);
        session.pendingRpcs.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private handleIncomingLine(session: PiSession, line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(parsed)) return;

    const ts = Date.now();
    const type = asString(parsed.type);

    if (type === "response") {
      const id = asString(parsed.id);
      if (!id) return;
      const pending = session.pendingRpcs.get(id);
      if (!pending) return;
      session.pendingRpcs.delete(id);
      clearTimeout(pending.timer);
      pending.resolve({
        type: "response",
        id,
        command: asString(parsed.command) ?? "",
        success: parsed.success === true,
        data: parsed.data,
        error: asString(parsed.error),
      });
      return;
    }

    switch (type) {
      case "agent_start": {
        session.turnSettled = false;
        session.terminalEmitted = false;
        session.lastError = undefined;
        session.onEvent({ type: "status", status: "running", ts });
        return;
      }

      case "message_update": {
        const ev = isRecord(parsed.assistantMessageEvent)
          ? parsed.assistantMessageEvent
          : undefined;
        if (!ev) return;
        const evType = asString(ev.type);
        if (evType === "text_delta") {
          const delta = asString(ev.delta);
          if (delta) {
            session.lastAssistantText =
              (session.lastAssistantText ?? "") + delta;
            session.onEvent({
              type: "text.delta",
              channel: "output",
              delta,
              ts,
            });
          }
        } else if (evType === "thinking_delta") {
          const delta = asString(ev.delta);
          if (delta) {
            session.onEvent({
              type: "text.delta",
              channel: "thought",
              delta,
              ts,
            });
          }
        } else if (evType === "error") {
          const errMsg =
            asString(ev.errorMessage) ??
            asString(ev.reason) ??
            (isRecord(ev.error) ? asString(ev.error.errorMessage) : undefined);
          if (errMsg) {
            session.lastError = errMsg;
          }
        }
        return;
      }

      case "message_end": {
        const msg = parsed.message;
        if (isRecord(msg) && msg.role === "assistant") {
          const text = extractMessageText(msg);
          if (text) {
            session.lastAssistantText = text;
          }
          const usageEv = extractMessageUsage(msg, session.model, ts);
          if (usageEv) {
            session.onEvent(usageEv);
          }
        }
        return;
      }

      case "tool_execution_start": {
        const callId = asString(parsed.toolCallId) ?? `tool_${ts}`;
        const toolName = asString(parsed.toolName) ?? "tool";
        session.toolArgsByCallId.set(callId, parsed.args);
        session.onEvent({
          type: "tool.activity",
          callId,
          name: toolName,
          kind: inferToolKind(toolName),
          phase: "started",
          input: parsed.args,
          ts,
        });
        return;
      }

      case "tool_execution_update": {
        const callId = asString(parsed.toolCallId) ?? `tool_${ts}`;
        const toolName = asString(parsed.toolName) ?? "tool";
        const output = stringifyToolResult(parsed.partialResult);
        session.onEvent({
          type: "tool.activity",
          callId,
          name: toolName,
          kind: inferToolKind(toolName),
          phase: "updated",
          ...(output !== undefined ? { output } : {}),
          ts,
        });
        return;
      }

      case "tool_execution_end": {
        const callId = asString(parsed.toolCallId) ?? `tool_${ts}`;
        const toolName = asString(parsed.toolName) ?? "tool";
        const args = session.toolArgsByCallId.get(callId);
        session.toolArgsByCallId.delete(callId);
        const output = stringifyToolResult(parsed.result);
        const diff = extractPiDiff(toolName, args, parsed.result);
        session.onEvent({
          type: "tool.activity",
          callId,
          name: toolName,
          kind: inferToolKind(toolName),
          phase: parsed.isError === true ? "failed" : "completed",
          ...(output !== undefined ? { output } : {}),
          ...(diff ? { diff } : {}),
          ts,
        });
        return;
      }

      case "compaction_start": {
        const reason = asString(parsed.reason) ?? "threshold";
        session.onEvent({
          type: "status",
          status: "running",
          label: `compaction_start:${reason}`,
          ts,
        });
        return;
      }

      case "compaction_end": {
        const errorMessage = asString(parsed.errorMessage);
        const label =
          parsed.aborted === true
            ? "compaction_aborted"
            : errorMessage
              ? `compaction_error:${errorMessage}`
              : "compaction_end";
        session.onEvent({
          type: "status",
          status: "running",
          label,
          ts,
        });
        return;
      }

      case "auto_retry_start":
      case "auto_retry_end":
      case "extension_error": {
        if (type === "auto_retry_start") {
          session.lastError = undefined;
        }
        const detail =
          asString(parsed.errorMessage) ?? asString(parsed.error) ?? type;
        session.onEvent({
          type: "status",
          status: "running",
          label: detail,
          ts,
        });
        return;
      }

      case "extension_ui_request": {
        this.handleExtensionUiRequest(session, parsed, ts);
        return;
      }

      case "agent_end": {
        const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
        for (let i = messages.length - 1; i >= 0; i--) {
          const msg = messages[i];
          if (isRecord(msg) && msg.role === "assistant") {
            const text = extractMessageText(msg);
            if (text) {
              session.lastAssistantText = text;
            }
            if (typeof msg.errorMessage === "string" && msg.errorMessage) {
              session.lastError = msg.errorMessage;
            }
            break;
          }
        }
        return;
      }

      case "agent_settled": {
        if (session.terminalEmitted) return;
        session.turnSettled = true;
        session.terminalEmitted = true;
        session.abortCleanup?.();
        session.abortCleanup = undefined;

        if (session.cancelRequested) {
          session.onEvent({ type: "status", status: "cancelled", ts });
          session.onEvent({
            type: "run.terminal",
            outcome: "cancelled",
            ts,
          });
        } else if (session.lastError) {
          session.onEvent({ type: "status", status: "failed", ts });
          session.onEvent({
            type: "run.terminal",
            outcome: "failed",
            error: session.lastError,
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

  private handleExtensionUiRequest(
    session: PiSession,
    msg: Record<string, unknown>,
    ts: number,
  ): void {
    const method = asString(msg.method);
    const id = asString(msg.id);

    // Fire-and-forget extension UI notifications (no response required)
    if (
      method === "notify" ||
      method === "setStatus" ||
      method === "setWidget" ||
      method === "setTitle" ||
      method === "set_editor_text"
    ) {
      const label =
        asString(msg.message) ??
        asString(msg.statusText) ??
        asString(msg.title);
      if (label) {
        session.onEvent({ type: "status", status: "running", label, ts });
      }
      return;
    }

    if (!id) return;

    if (method === "confirm") {
      const title = asString(msg.title) ?? "Confirm extension action";
      const message = asString(msg.message);
      session.pendingUiRequests.set(id, { id, method: "confirm" });
      session.onEvent({
        type: "status",
        status: "waiting_permission",
        label: title,
        ts,
      });
      session.onEvent({
        type: "permission.requested",
        requestId: id,
        toolName: "extension_confirm",
        kind: "other",
        title: message ? `${title}: ${message}` : title,
        rawInput: msg,
        options: [
          { id: "confirm", label: "Confirm", kind: "allow_once" },
          { id: "deny", label: "Deny", kind: "deny" },
        ],
        ts,
      });
      return;
    }

    if (method === "select") {
      const title = asString(msg.title) ?? "Select an option";
      const rawOptions = Array.isArray(msg.options) ? msg.options : [];
      const choices = rawOptions.map((opt) =>
        isRecord(opt)
          ? (asString(opt.label) ?? asString(opt.value) ?? String(opt))
          : String(opt),
      );
      session.pendingUiRequests.set(id, {
        id,
        method: "select",
        options: choices,
      });
      session.onEvent({
        type: "status",
        status: "waiting_input",
        label: title,
        ts,
      });
      session.onEvent({
        type: "input.requested",
        requestId: id,
        prompt: title,
        choices,
        inputKind: "select",
        ts,
      });
      return;
    }

    if (method === "input" || method === "editor") {
      const title = asString(msg.title) ?? "Input requested";
      const extra = asString(msg.placeholder) ?? asString(msg.prefill);
      session.pendingUiRequests.set(id, { id, method });
      session.onEvent({
        type: "status",
        status: "waiting_input",
        label: title,
        ts,
      });
      session.onEvent({
        type: "input.requested",
        requestId: id,
        prompt: extra ? `${title} (${extra})` : title,
        inputKind: "text",
        ts,
      });
    }
  }

  private dispatchAbortCommands(session: PiSession): void {
    if (session.disposed || session.turnSettled) return;
    void this.sendCommand(session, { type: "clear_queue" })
      .catch(() => {})
      .finally(() => {
        if (!session.disposed && !session.turnSettled) {
          void this.sendCommand(session, { type: "abort" }).catch(() => {
            void this.destroySession(session);
          });
        }
      });
  }

  private bindAbortSignal(session: PiSession, signal: AbortSignal): void {
    session.abortCleanup?.();
    const onAbort = () => {
      session.cancelRequested = true;
      // If prompt RPC is still in flight, startOrResumeRun dispatches clear_queue + abort right after prompt returns.
      if (
        !session.disposed &&
        !session.promptInFlight &&
        !session.turnSettled
      ) {
        this.dispatchAbortCommands(session);
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    session.abortCleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
  }

  private async destroySession(session: PiSession): Promise<void> {
    session.disposed = true;
    session.abortCleanup?.();
    session.abortCleanup = undefined;
    for (const [, pending] of session.pendingRpcs) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Pi RPC session disposed"));
    }
    session.pendingRpcs.clear();
    session.pendingUiRequests.clear();
    await terminateProcess(session.proc);
    this.untrackProcess(session.connectionId, session.proc);
  }
}

export function createPiRpcDriver(
  options: PiRpcDriverOptions = {},
): PiRpcDriver {
  return new PiRpcDriver(options);
}
