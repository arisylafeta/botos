import { buildSafeChildEnv, resolveDriverWorkspace } from "./env-guard";
import { getByPath } from "./http-async-driver";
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

export interface CliJsonlParserConfig {
  textPath?: string;
  thoughtPath?: string;
  toolNamePath?: string;
  toolCallIdPath?: string;
  toolInputPath?: string;
  toolOutputPath?: string;
  sessionIdPath?: string;
  costUsdPath?: string;
  errorPath?: string;
  doneCondition?: { path: string; equals: string | boolean };
}

export interface CliJsonlCommandConfig extends DriverCommandConfig {
  promptMode?: "arg-flag" | "positional" | "stdin" | "template";
  promptFlag?: string;
  resumeArgs?: readonly string[];
  cancelSignal?: "SIGINT" | "SIGTERM";
  versionArgs?: readonly string[];
  jsonl?: CliJsonlParserConfig;
}

interface ActiveCliProcess {
  connectionId: string;
  externalSessionId: string;
  externalRunId: string;
  proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  cancelSignal: "SIGINT" | "SIGTERM";
  stdinOpen: boolean;
  cancelled: boolean;
  terminalEmitted: boolean;
  abortCleanup?: () => void;
}

const DEFAULT_CLI_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: false,
  sessionResume: true,
  sessionFork: false,
  gitWorktree: true,
  interactivePermissions: false,
  structuredDiffs: false,
  mcpInjection: false,
  httpPushHooks: false,
  pushWebhooks: false,
  costTelemetry: "none",
  resumableWatchCursor: false,
};

const MAX_STDERR_BYTES = 16_384;
const SEMVER_RE = /([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/;

function renderArgTemplate(
  args: readonly string[],
  vars: Record<string, string>,
): { rendered: string[]; hadPromptToken: boolean } {
  let hadPromptToken = false;
  const rendered = args.map((arg) => {
    if (arg.includes("{{prompt}}")) hadPromptToken = true;
    return arg.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, k: string) => {
      return vars[k] ?? "";
    });
  });
  return { rendered, hadPromptToken };
}

function normalizeJsonlRecord(
  record: Record<string, unknown>,
  cfg: CliJsonlParserConfig | undefined,
  ts: number,
): {
  events: BgAgentEvent[];
  sessionId?: string;
  terminalOutcome?: "completed" | "failed";
  summary?: string;
  error?: string;
} {
  const events: BgAgentEvent[] = [];

  const sessionIdVal = cfg?.sessionIdPath
    ? getByPath(record, cfg.sessionIdPath)
    : (record.session_id ?? record.sessionId ?? record.conversation_id);
  const sessionId =
    typeof sessionIdVal === "string" && sessionIdVal.trim()
      ? sessionIdVal.trim()
      : undefined;

  // Declarative path extraction first (0-code community manifests).
  if (cfg) {
    if (cfg.thoughtPath) {
      const thought = getByPath(record, cfg.thoughtPath);
      if (typeof thought === "string" && thought.length > 0) {
        events.push({
          type: "text.delta",
          channel: "thought",
          delta: thought,
          ts,
        });
      }
    }
    if (cfg.textPath) {
      const text = getByPath(record, cfg.textPath);
      if (typeof text === "string" && text.length > 0) {
        events.push({ type: "text.delta", channel: "output", delta: text, ts });
      }
    }
    if (cfg.toolNamePath) {
      const toolName = getByPath(record, cfg.toolNamePath);
      if (typeof toolName === "string" && toolName.length > 0) {
        const callId = String(
          (cfg.toolCallIdPath
            ? getByPath(record, cfg.toolCallIdPath)
            : undefined) ??
            record.tool_id ??
            record.callId ??
            `cli_tool_${ts}`,
        );
        const input = cfg.toolInputPath
          ? getByPath(record, cfg.toolInputPath)
          : (record.parameters ?? record.input);
        const output = cfg.toolOutputPath
          ? getByPath(record, cfg.toolOutputPath)
          : undefined;
        events.push({
          type: "tool.activity",
          callId,
          name: toolName,
          phase: output !== undefined ? "completed" : "started",
          ...(input !== undefined ? { input } : {}),
          ...(typeof output === "string" ? { output } : {}),
          ts,
        });
      }
    }
    if (cfg.costUsdPath) {
      const cost = getByPath(record, cfg.costUsdPath);
      if (typeof cost === "number" && Number.isFinite(cost)) {
        events.push({
          type: "usage",
          costUsdMicros: Math.round(cost * 1_000_000),
          ts,
        });
      }
    }
    if (cfg.errorPath) {
      const err = getByPath(record, cfg.errorPath);
      if (typeof err === "string" && err.trim()) {
        return {
          events,
          sessionId,
          terminalOutcome: "failed",
          error: err.trim(),
        };
      }
    }
    if (cfg.doneCondition) {
      const actual = getByPath(record, cfg.doneCondition.path);
      if (actual === cfg.doneCondition.equals) {
        const summary =
          typeof record.summary === "string"
            ? record.summary
            : typeof record.result === "string"
              ? record.result
              : typeof record.response === "string"
                ? record.response
                : undefined;
        return {
          events,
          sessionId,
          terminalOutcome: "completed",
          summary,
        };
      }
    }
    if (events.length > 0 || sessionId) {
      return { events, sessionId };
    }
  }

  // Standard generic NDJSON convention fallback (Amp, custom scripts, stream-json).
  const kind = String(record.type ?? record.event ?? "").toLowerCase();

  switch (kind) {
    case "init":
    case "session":
      return { events, sessionId };

    case "thought":
    case "thinking":
    case "reasoning": {
      const delta = String(record.delta ?? record.text ?? record.content ?? "");
      if (delta) {
        events.push({ type: "text.delta", channel: "thought", delta, ts });
      }
      return { events, sessionId };
    }

    case "text":
    case "delta":
    case "text.delta":
    case "message":
    case "assistant": {
      let delta = "";
      if (typeof record.delta === "string") delta = record.delta;
      else if (typeof record.text === "string") delta = record.text;
      else if (typeof record.content === "string") delta = record.content;
      else if (record.message && typeof record.message === "object") {
        const msg = record.message as Record<string, unknown>;
        if (typeof msg.content === "string") delta = msg.content;
        else if (Array.isArray(msg.content)) {
          delta = msg.content
            .map((p) =>
              p &&
              typeof p === "object" &&
              typeof (p as Record<string, unknown>).text === "string"
                ? String((p as Record<string, unknown>).text)
                : "",
            )
            .join("");
        }
      }
      if (delta) {
        events.push({ type: "text.delta", channel: "output", delta, ts });
      }
      return { events, sessionId };
    }

    case "tool_use":
    case "tool_call":
    case "tool_start": {
      events.push({
        type: "tool.activity",
        callId: String(
          record.callId ?? record.tool_id ?? record.id ?? `tool_${ts}`,
        ),
        name: String(record.name ?? record.tool_name ?? "tool"),
        phase: "started",
        ...(record.input !== undefined || record.parameters !== undefined
          ? { input: record.input ?? record.parameters }
          : {}),
        ts,
      });
      return { events, sessionId };
    }

    case "tool_result":
    case "tool_end": {
      const failed =
        record.isError === true ||
        String(record.status ?? "").toLowerCase() === "error";
      events.push({
        type: "tool.activity",
        callId: String(
          record.callId ?? record.tool_id ?? record.id ?? `tool_${ts}`,
        ),
        name: String(record.name ?? record.tool_name ?? "tool"),
        phase: failed ? "failed" : "completed",
        ...(typeof record.output === "string"
          ? { output: record.output }
          : record.result !== undefined
            ? { output: String(record.result) }
            : {}),
        ts,
      });
      return { events, sessionId };
    }

    case "usage": {
      const num = (v: unknown) =>
        typeof v === "number" && Number.isFinite(v) ? v : undefined;
      const costUsd = num(
        record.costUsd ?? record.cost_usd ?? record.total_cost_usd,
      );
      events.push({
        type: "usage",
        inputTokens: num(record.inputTokens ?? record.input_tokens),
        outputTokens: num(record.outputTokens ?? record.output_tokens),
        cachedTokens: num(record.cachedTokens ?? record.cached_tokens),
        ...(costUsd !== undefined
          ? { costUsdMicros: Math.round(costUsd * 1_000_000) }
          : {}),
        ts,
      });
      return { events, sessionId };
    }

    case "artifact": {
      const rawKind = String(record.kind ?? "file").toLowerCase();
      const artKind: "pr" | "commit" | "diff" | "file" | "url" =
        rawKind === "pr" ||
        rawKind === "commit" ||
        rawKind === "diff" ||
        rawKind === "url"
          ? rawKind
          : "file";
      events.push({
        type: "artifact",
        kind: artKind,
        title: String(record.title ?? record.name ?? "Artifact"),
        ...(typeof (record.uri ?? record.url) === "string"
          ? { uri: String(record.uri ?? record.url) }
          : {}),
        ts,
      });
      return { events, sessionId };
    }

    case "result":
    case "done":
    case "completed": {
      const num = (v: unknown) =>
        typeof v === "number" && Number.isFinite(v) ? v : undefined;
      const costUsd = num(
        record.total_cost_usd ?? record.cost_usd ?? record.costUsd,
      );
      if (costUsd !== undefined) {
        events.push({
          type: "usage",
          costUsdMicros: Math.round(costUsd * 1_000_000),
          ts,
        });
      }
      const failed =
        record.is_error === true ||
        String(record.status ?? "").toLowerCase() === "error";
      const summary =
        typeof record.summary === "string"
          ? record.summary
          : typeof record.result === "string"
            ? record.result
            : typeof record.response === "string"
              ? record.response
              : undefined;
      return {
        events,
        sessionId,
        terminalOutcome: failed ? "failed" : "completed",
        summary,
        error: failed
          ? String(record.error ?? summary ?? "CLI run failed")
          : undefined,
      };
    }

    case "error": {
      const errMsg =
        typeof record.message === "string"
          ? record.message
          : typeof record.error === "string"
            ? record.error
            : "CLI JSONL error";
      return {
        events,
        sessionId,
        terminalOutcome: "failed",
        error: errMsg,
      };
    }

    default: {
      if (typeof record.text === "string" && record.text.length > 0) {
        events.push({
          type: "text.delta",
          channel: "output",
          delta: record.text,
          ts,
        });
      }
      return { events, sessionId };
    }
  }
}

export class CliJsonlDriver implements BackgroundAgentDriver {
  readonly id = "cli_jsonl" as const;
  private readonly active = new Map<string, ActiveCliProcess>();

  private runKey(connectionId: string, externalRunId: string): string {
    return `${connectionId}::${externalRunId}`;
  }

  private getConfig(ctx: DriverConnectionContext): CliJsonlCommandConfig {
    return (ctx.commandConfig ?? {}) as CliJsonlCommandConfig;
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    const cfg = this.getConfig(ctx);
    const command = cfg.command;
    if (!command) {
      return {
        ok: false,
        status: "error",
        capabilities: DEFAULT_CLI_CAPABILITIES,
        error: `cli_jsonl driver "${ctx.slug}" requires commandConfig.command.`,
      };
    }

    const env = buildSafeChildEnv(cfg.envAllowlist, undefined, ctx.authMode);
    const versionArgs = cfg.versionArgs ?? ["--version"];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const proc = Bun.spawn([command, ...versionArgs], {
        env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });

      const timedOut = await Promise.race([
        proc.exited.then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), 5_000);
        }),
      ]);
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }

      if (timedOut) {
        try {
          proc.kill("SIGKILL");
        } catch {
          // Ignore kill race
        }
        return {
          ok: false,
          status: "offline",
          capabilities: DEFAULT_CLI_CAPABILITIES,
          error: `Probe timed out for "${command}"`,
        };
      }

      const [stdoutText, stderrText] = await Promise.all([
        new Response(proc.stdout).text().catch(() => ""),
        new Response(proc.stderr).text().catch(() => ""),
      ]);
      const combined = `${stdoutText}\n${stderrText}`;
      const match = SEMVER_RE.exec(combined);

      return {
        ok: proc.exitCode === 0,
        status: proc.exitCode === 0 ? "online" : "error",
        binaryPath: command,
        ...(match ? { version: match[1] } : {}),
        capabilities: {
          ...DEFAULT_CLI_CAPABILITIES,
          nativeMidTurnSteer: cfg.promptMode === "stdin",
          costTelemetry: cfg.jsonl?.costUsdPath ? "exact" : "none",
        },
        ...(proc.exitCode !== 0
          ? { error: `Version probe exited with code ${String(proc.exitCode)}` }
          : {}),
      };
    } catch (error) {
      if (timer) clearTimeout(timer);
      return {
        ok: false,
        status: "offline",
        capabilities: DEFAULT_CLI_CAPABILITIES,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    if (input.signal.aborted) {
      const err = new Error("CLI JSONL run aborted before start.");
      err.name = "AbortError";
      throw err;
    }

    const cfg = this.getConfig(ctx);
    const command = cfg.command;
    if (!command) {
      throw new Error(
        `cli_jsonl driver "${ctx.slug}" requires commandConfig.command.`,
      );
    }

    const confinedCwd = resolveDriverWorkspace(input.cwd, cfg);
    const fullPrompt = input.instructions
      ? `${input.instructions}\n\n${input.prompt}`
      : input.prompt;

    const rawTemplateArgs =
      input.externalSessionId && cfg.resumeArgs && cfg.resumeArgs.length > 0
        ? cfg.resumeArgs
        : (cfg.args ?? []);

    const { rendered, hadPromptToken } = renderArgTemplate(rawTemplateArgs, {
      prompt: fullPrompt,
      sessionId: input.externalSessionId ?? input.sessionId,
      cwd: confinedCwd ?? "",
      model: input.model ?? "",
    });

    const args = [...rendered];
    const promptMode =
      cfg.promptMode ?? (hadPromptToken ? "template" : "stdin");
    if (!hadPromptToken) {
      if (promptMode === "arg-flag") {
        args.push(cfg.promptFlag ?? "-p", fullPrompt);
      } else if (promptMode === "positional") {
        args.push(fullPrompt);
      }
    }

    const env = buildSafeChildEnv(
      cfg.envAllowlist,
      {
        SUPABOTS_SESSION_ID: input.sessionId,
        SUPABOTS_RUN_ID: input.runId,
        ...(input.callbacks.mcpSessionUrl
          ? { SUPABOTS_CALLBACK_URL: input.callbacks.mcpSessionUrl }
          : {}),
        ...(input.callbacks.ephemeralToken
          ? { SUPABOTS_CALLBACK_TOKEN: input.callbacks.ephemeralToken }
          : {}),
        ...(input.callbacks.runAssertion
          ? { SUPABOTS_RUN_ASSERTION: input.callbacks.runAssertion }
          : {}),
      },
      ctx.authMode,
    );

    const proc = Bun.spawn([command, ...args], {
      cwd: confinedCwd,
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    const externalRunId = input.runId;
    let externalSessionId = input.externalSessionId ?? input.sessionId;
    const keepStdinOpen = promptMode === "stdin";

    const activeEntry: ActiveCliProcess = {
      connectionId: ctx.connectionId,
      externalSessionId,
      externalRunId,
      proc,
      cancelSignal: cfg.cancelSignal ?? "SIGINT",
      stdinOpen: keepStdinOpen,
      cancelled: false,
      terminalEmitted: false,
    };
    this.active.set(this.runKey(ctx.connectionId, externalRunId), activeEntry);

    const onAbort = () => {
      void this.cancelRun(ctx, {
        externalSessionId: activeEntry.externalSessionId,
        externalRunId,
      });
    };
    input.signal.addEventListener("abort", onAbort, { once: true });
    activeEntry.abortCleanup = () => {
      input.signal.removeEventListener("abort", onAbort);
    };

    const ts = Date.now();
    onEvent({
      type: "session.bound",
      externalSessionId,
      externalRunId,
      ...(input.model ? { model: input.model } : {}),
      ts,
    });
    onEvent({ type: "status", status: "running", ts });

    if (promptMode === "stdin") {
      if (!activeEntry.cancelled && !input.signal.aborted) {
        const payload = `${JSON.stringify({
          type: "prompt",
          prompt: fullPrompt,
          sessionId: externalSessionId,
          runId: externalRunId,
        })}\n`;
        proc.stdin.write(payload);
        await proc.stdin.flush();
      }
    } else {
      try {
        proc.stdin.end();
      } catch {
        // Ignore already-closed stdin
      }
      activeEntry.stdinOpen = false;
    }

    const emitTerminalOnce = (
      ev: Extract<BgAgentEvent, { type: "run.terminal" }>,
    ) => {
      if (activeEntry.terminalEmitted) return;
      activeEntry.terminalEmitted = true;
      onEvent(ev);
    };

    let stderrTail = "";
    const pumpStderr = async () => {
      const reader = proc.stderr.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          stderrTail += decoder.decode(value, { stream: true });
          if (stderrTail.length > MAX_STDERR_BYTES) {
            stderrTail = stderrTail.slice(stderrTail.length - MAX_STDERR_BYTES);
          }
        }
        stderrTail += decoder.decode();
      } catch {
        // Ignore stderr close race
      } finally {
        reader.releaseLock();
      }
    };

    const pumpStdout = async () => {
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const handleLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const now = Date.now();
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          // Plain-text stdout line fallback (e.g. Aider / mixed CLI output).
          onEvent({
            type: "text.delta",
            channel: "output",
            delta: `${line}\n`,
            ts: now,
          });
          return;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return;
        }

        const norm = normalizeJsonlRecord(
          parsed as Record<string, unknown>,
          cfg.jsonl,
          now,
        );
        if (norm.sessionId && norm.sessionId !== externalSessionId) {
          externalSessionId = norm.sessionId;
          activeEntry.externalSessionId = norm.sessionId;
          onEvent({
            type: "session.bound",
            externalSessionId: norm.sessionId,
            externalRunId,
            ts: now,
          });
        }
        for (const ev of norm.events) {
          onEvent(ev);
        }
        if (norm.terminalOutcome === "completed") {
          emitTerminalOnce({
            type: "run.terminal",
            outcome: "completed",
            ...(norm.summary ? { summary: norm.summary } : {}),
            ts: now,
          });
        } else if (norm.terminalOutcome === "failed") {
          emitTerminalOnce({
            type: "run.terminal",
            outcome: "failed",
            error: norm.error ?? "CLI JSONL run failed",
            ts: now,
          });
        }
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          // Strict LF-only splitting (never splits on \u2028 or \u2029).
          let nl = buffer.indexOf("\n");
          while (nl !== -1) {
            const line = buffer.slice(0, nl).replace(/\r$/, "");
            buffer = buffer.slice(nl + 1);
            handleLine(line);
            nl = buffer.indexOf("\n");
          }
        }
        const tail = (buffer + decoder.decode()).replace(/\r$/, "");
        if (tail.trim()) handleLine(tail);
      } finally {
        reader.releaseLock();
      }
    };

    void Promise.allSettled([pumpStdout(), pumpStderr(), proc.exited]).then(
      ([, , exitRes]) => {
        activeEntry.abortCleanup?.();
        this.active.delete(this.runKey(ctx.connectionId, externalRunId));
        const exitCode = exitRes.status === "fulfilled" ? exitRes.value : null;
        if (activeEntry.cancelled || input.signal.aborted) {
          emitTerminalOnce({
            type: "run.terminal",
            outcome: "cancelled",
            ...(exitCode !== null ? { exitCode } : {}),
            ts: Date.now(),
          });
        } else if (exitCode === 0) {
          emitTerminalOnce({
            type: "run.terminal",
            outcome: "completed",
            exitCode: 0,
            ts: Date.now(),
          });
        } else {
          emitTerminalOnce({
            type: "run.terminal",
            outcome: "failed",
            error:
              stderrTail.trim() ||
              `CLI process exited with code ${String(exitCode)}`,
            ...(exitCode !== null ? { exitCode } : {}),
            ts: Date.now(),
          });
        }
      },
    );

    return {
      externalSessionId,
      externalRunId,
      attachRequired: false,
    };
  }

  async steerRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    instruction: string,
    mode: "auto" | "steer" | "follow_up" = "auto",
  ): Promise<void> {
    const entry = this.active.get(
      this.runKey(ctx.connectionId, ref.externalRunId),
    );
    if (!entry?.stdinOpen) {
      throw new Error(
        `cli_jsonl run "${ref.externalRunId}" does not support stdin steering.`,
      );
    }
    const line = `${JSON.stringify({ type: "steer", instruction, mode })}\n`;
    entry.proc.stdin.write(line);
    await entry.proc.stdin.flush();
  }

  async resolvePermission(
    _ctx: DriverConnectionContext,
    _ref: { externalSessionId: string; externalRunId: string },
    _requestId: string,
    _reply: PermissionReply,
  ): Promise<void> {
    throw new Error(
      "cli_jsonl driver does not support interactive permission callbacks.",
    );
  }

  private async terminateProcess(entry: ActiveCliProcess): Promise<void> {
    entry.cancelled = true;
    entry.abortCleanup?.();
    if (entry.stdinOpen) {
      entry.stdinOpen = false;
      try {
        entry.proc.stdin.end();
      } catch {
        // Ignore already closed
      }
    }
    try {
      entry.proc.kill(entry.cancelSignal);
    } catch {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const exited = await Promise.race([
        entry.proc.exited.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 400);
        }),
      ]);
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (!exited) {
        try {
          entry.proc.kill("SIGKILL");
        } catch {
          // Process already exited
        }
        await entry.proc.exited.catch(() => {});
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    const entry = this.active.get(
      this.runKey(ctx.connectionId, ref.externalRunId),
    );
    if (!entry) return;
    await this.terminateProcess(entry);
  }

  async disposeConnection(connectionId: string): Promise<void> {
    const matching: ActiveCliProcess[] = [];
    for (const [key, entry] of this.active) {
      if (entry.connectionId === connectionId) {
        matching.push(entry);
        this.active.delete(key);
      }
    }
    await Promise.allSettled(
      matching.map((entry) => this.terminateProcess(entry)),
    );
  }
}

export function createCliJsonlDriver(): CliJsonlDriver {
  return new CliJsonlDriver();
}
