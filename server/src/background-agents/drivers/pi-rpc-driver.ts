import { buildSafeChildEnv, resolveDriverWorkspace } from "./env-guard";
import {
  extractPiModelFromState,
  handlePiIncomingLine,
  type PiRpcResponse,
  type PiSession,
  parsePiForkTarget,
} from "./pi-protocol";
import { buildDriverSessionKey } from "./shared/http-utils";
import { asString, isRecord } from "./shared/json-utils";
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

const PI_EXTRA_SAFE_ENV_KEYS = [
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

export function buildPiChildEnv(
  ctx: Pick<DriverConnectionContext, "authMode" | "commandConfig" | "secrets">,
  sourceEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const allowlist: string[] = [
    ...PI_EXTRA_SAFE_ENV_KEYS,
    ...(ctx.commandConfig?.envAllowlist ?? []),
  ];
  return buildSafeChildEnv(allowlist, undefined, ctx.authMode, sourceEnv);
}

function buildPiRpcArgv(
  ctx: DriverConnectionContext,
  input: DriverStartInput,
  sessionArg: string | undefined,
  options: PiRpcDriverOptions,
): string[] {
  const { command, prefixArgs } = resolveCommandParts(ctx, {
    binary: options.binary,
    binaryArgs: options.binaryArgs,
    fallbackBinary: "pi",
  });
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

export class PiRpcDriver implements BackgroundAgentDriver {
  readonly id = "pi_rpc" as const;
  private readonly options: PiRpcDriverOptions;
  private readonly sessions = new Map<string, PiSession>();
  private readonly processes = new SubprocessRegistry();

  constructor(options: PiRpcDriverOptions = {}) {
    this.options = options;
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    const { command, prefixArgs } = resolveCommandParts(ctx, {
      binary: this.options.binary,
      binaryArgs: this.options.binaryArgs,
      fallbackBinary: "pi",
    });
    const env = buildPiChildEnv(ctx);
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
        capabilities: PI_RPC_CAPABILITIES,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (versionOut.timedOut) {
      return {
        ok: false,
        status: "offline",
        capabilities: PI_RPC_CAPABILITIES,
        error: `Command timed out after ${timeoutMs}ms`,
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

    const cwd = resolveDriverWorkspace(input.cwd, ctx.commandConfig);
    const forkTarget = parsePiForkTarget(input);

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
      spawned.abortCleanup = bindAbortSignal(input.signal, () => {
        void this.destroySession(spawned);
      });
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
          const stateModel = extractPiModelFromState(stateRes.data);
          if (stateModel) {
            session.model = stateModel;
          }
        }
      } catch (err) {
        await this.destroySession(session);
        throw err;
      }

      this.sessions.set(
        buildDriverSessionKey(ctx.connectionId, session.externalSessionId),
        session,
      );
    }

    if (input.signal.aborted) {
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
    this.attachAbortListener(session, input.signal);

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

    // If data.disposition === "handled", an extension consumed it and Pi will not emit agent_settled.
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
      buildDriverSessionKey(ctx.connectionId, ref.externalSessionId),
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
      buildDriverSessionKey(ctx.connectionId, ref.externalSessionId),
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
      writeJsonLineToSubprocess(
        session.proc,
        { type: "extension_ui_response", id: requestId, cancelled: true },
        "Pi RPC",
      );
    } else if (pending.method === "confirm") {
      const confirmed =
        reply.decision === "allow_once" ||
        reply.decision === "allow_session" ||
        reply.decision === "allow_always";
      writeJsonLineToSubprocess(
        session.proc,
        { type: "extension_ui_response", id: requestId, confirmed },
        "Pi RPC",
      );
    } else if (reply.decision === "deny") {
      writeJsonLineToSubprocess(
        session.proc,
        { type: "extension_ui_response", id: requestId, cancelled: true },
        "Pi RPC",
      );
    } else {
      const value = reply.optionId ?? reply.note ?? pending.options?.[0] ?? "";
      writeJsonLineToSubprocess(
        session.proc,
        { type: "extension_ui_response", id: requestId, value },
        "Pi RPC",
      );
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
      buildDriverSessionKey(ctx.connectionId, ref.externalSessionId),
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
        writeJsonLineToSubprocess(
          session.proc,
          { type: "extension_ui_response", id: requestId, cancelled: true },
          "Pi RPC",
        );
      } else {
        const confirmed =
          normalized === "true" ||
          normalized === "yes" ||
          normalized === "y" ||
          normalized === "allow" ||
          normalized === "confirm";
        writeJsonLineToSubprocess(
          session.proc,
          { type: "extension_ui_response", id: requestId, confirmed },
          "Pi RPC",
        );
      }
    } else {
      writeJsonLineToSubprocess(
        session.proc,
        { type: "extension_ui_response", id: requestId, value: answer },
        "Pi RPC",
      );
    }

    session.onEvent({ type: "status", status: "running", ts: Date.now() });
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

    // Mirror Pi TUI Escape semantics: clear_queue first, then abort.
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
    await this.processes.disposeConnection(connectionId);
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
    const { proc, stderrPromise } = spawnPipedSubprocess({ argv, cwd, env });
    this.processes.track(ctx.connectionId, proc);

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

    this.attachStreamLoops(session, stderrPromise);
    return session;
  }

  private attachStreamLoops(
    session: PiSession,
    stderrPromise: Promise<string>,
  ): void {
    const stdout = session.proc.stdout;
    // Strict LF-only (\n) framing — never splits on \u2028 or \u2029.
    const stdoutDone =
      stdout && typeof stdout !== "number"
        ? readStrictLfLines(
            stdout,
            (line) => handlePiIncomingLine(session, line),
            { ignoreReadErrors: true },
          )
        : Promise.resolve();

    void Promise.all([stdoutDone, stderrPromise]).then(
      async ([, stderrText]) => {
        const exitCode = await session.proc.exited.catch(() => -1);
        this.processes.untrack(session.connectionId, session.proc);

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

        const key = buildDriverSessionKey(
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
      },
    );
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
        writeJsonLineToSubprocess(session.proc, { ...command, id }, "Pi RPC");
      } catch (err) {
        clearTimeout(timer);
        session.pendingRpcs.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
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

  private attachAbortListener(session: PiSession, signal: AbortSignal): void {
    session.abortCleanup?.();
    session.abortCleanup = bindAbortSignal(signal, () => {
      session.cancelRequested = true;
      if (
        !session.disposed &&
        !session.promptInFlight &&
        !session.turnSettled
      ) {
        this.dispatchAbortCommands(session);
      }
    });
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
    await terminateSubprocess(session.proc);
    this.processes.untrack(session.connectionId, session.proc);
  }
}

export function createPiRpcDriver(
  options: PiRpcDriverOptions = {},
): PiRpcDriver {
  return new PiRpcDriver(options);
}
