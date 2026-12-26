import { resolveDriverWorkspace } from "./env-guard";
import {
  type PiRpcResponse,
  type PiSession,
  parsePiForkTarget,
  sendPiInputUiResponse,
  sendPiPermissionUiResponse,
} from "./pi/protocol-helpers";
import {
  attachPiAbortListener,
  attachPiStreamLoops,
  buildPiChildEnv,
  buildPiRpcArgv,
  createPiSession,
  destroyPiSession,
  dispatchPiAbortCommands,
  handlePiPromptDisposition,
  initializePiSessionState,
  PI_RPC_CAPABILITIES,
  type PiRpcDriverOptions,
  probePiRpc,
  sendPiRpcCommand,
} from "./pi/runtime";
import { buildDriverSessionKey } from "./shared/http-utils";
import { asString, isRecord } from "./shared/json-utils";
import {
  bindAbortSignal,
  SubprocessRegistry,
  spawnPipedSubprocess,
} from "./shared/process-utils";
import type {
  BackgroundAgentDriver,
  BgAgentEvent,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRunHandle,
  DriverStartInput,
  PermissionReply,
} from "./types";

export { buildPiChildEnv, PI_RPC_CAPABILITIES, type PiRpcDriverOptions };

export class PiRpcDriver implements BackgroundAgentDriver {
  readonly id = "pi_rpc" as const;
  private readonly options: PiRpcDriverOptions;
  private readonly sessions = new Map<string, PiSession>();
  private readonly processes = new SubprocessRegistry();

  constructor(options: PiRpcDriverOptions = {}) {
    this.options = options;
  }

  private requireSession(
    connectionId: string,
    externalSessionId: string,
  ): PiSession {
    const session = this.sessions.get(
      buildDriverSessionKey(connectionId, externalSessionId),
    );
    if (!session || session.disposed) {
      throw new Error(
        `No active Pi RPC session found for ${externalSessionId}`,
      );
    }
    return session;
  }

  private removeSessionIfCurrent(session: PiSession): void {
    const key = buildDriverSessionKey(
      session.connectionId,
      session.externalSessionId,
    );
    if (this.sessions.get(key) === session) this.sessions.delete(key);
  }

  private sendCommand(
    session: PiSession,
    command: Record<string, unknown>,
  ): Promise<PiRpcResponse> {
    return sendPiRpcCommand(
      session,
      command,
      this.options.rpcTimeoutMs ?? 30_000,
    );
  }

  private dispatchAbort(session: PiSession): void {
    dispatchPiAbortCommands(
      session,
      (cmd) => this.sendCommand(session, cmd),
      () => this.destroySession(session),
    );
  }

  private async sendPromptAndApply(
    session: PiSession,
    message: string,
    fallbackError: string,
  ): Promise<void> {
    const promptRes = await this.sendCommand(session, {
      type: "prompt",
      message,
    });
    if (!promptRes.success) {
      throw new Error(promptRes.error ?? fallbackError);
    }
    handlePiPromptDisposition(session, promptRes);
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    return probePiRpc(ctx, this.options);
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
        await initializePiSessionState(spawned, input, forkTarget, (cmd) =>
          this.sendCommand(spawned, cmd),
        );
      } catch (err) {
        await this.destroySession(spawned);
        throw err;
      }
      this.sessions.set(
        buildDriverSessionKey(ctx.connectionId, spawned.externalSessionId),
        spawned,
      );
    }

    const cleanupSpawned = async () => {
      if (!spawnedNew) return;
      this.removeSessionIfCurrent(activeSession);
      await this.destroySession(activeSession);
    };

    const activeSession = session;
    if (input.signal.aborted) {
      await cleanupSpawned();
      throw new DOMException("Run aborted before prompt", "AbortError");
    }

    onEvent({
      type: "session.bound",
      externalSessionId: activeSession.externalSessionId,
      externalRunId: input.runId,
      ...(activeSession.model ? { model: activeSession.model } : {}),
      ...(activeSession.sessionFilePath
        ? { sessionFilePath: activeSession.sessionFilePath }
        : {}),
      ts: Date.now(),
    });

    activeSession.promptInFlight = true;
    activeSession.turnSettled = false;
    activeSession.terminalEmitted = false;
    attachPiAbortListener(activeSession, input.signal, () =>
      this.dispatchAbort(activeSession),
    );

    const promptText = input.instructions
      ? `${input.instructions}\n\n${input.prompt}`
      : input.prompt;

    let promptRes: PiRpcResponse;
    try {
      promptRes = await this.sendCommand(activeSession, {
        type: "prompt",
        message: promptText,
      });
    } catch (err) {
      activeSession.promptInFlight = false;
      activeSession.turnSettled = true;
      activeSession.abortCleanup?.();
      activeSession.abortCleanup = undefined;
      await cleanupSpawned();
      throw err;
    }
    activeSession.promptInFlight = false;

    if (!promptRes.success) {
      const errMsg = promptRes.error ?? "Pi prompt command failed";
      session.turnSettled = true;
      session.terminalEmitted = true;
      session.abortCleanup?.();
      session.abortCleanup = undefined;
      const ts = Date.now();
      onEvent({ type: "status", status: "failed", ts });
      onEvent({ type: "run.terminal", outcome: "failed", error: errMsg, ts });
      throw new Error(errMsg);
    }

    // If data.disposition === "handled", an extension consumed it and Pi will not emit agent_settled.
    const handled = handlePiPromptDisposition(session, promptRes, true);
    if (!handled && (input.signal.aborted || session.cancelRequested)) {
      this.dispatchAbort(activeSession);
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
    const session = this.requireSession(
      ctx.connectionId,
      ref.externalSessionId,
    );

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
      if (res.success) return;
      // If Pi rejected steer because the session went idle, fall back to prompt cleanly.
      await this.sendPromptAndApply(
        session,
        instruction,
        res.error ?? "Pi steer failed",
      );
      return;
    }

    await this.sendPromptAndApply(
      session,
      instruction,
      "Pi prompt command failed",
    );
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    sendPiPermissionUiResponse(
      this.requireSession(ctx.connectionId, ref.externalSessionId),
      requestId,
      reply,
    );
  }

  async respondInput(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    answer: string,
  ): Promise<void> {
    sendPiInputUiResponse(
      this.requireSession(ctx.connectionId, ref.externalSessionId),
      requestId,
      answer,
    );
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
    // Mirror Pi TUI Escape semantics: clear_queue first, then abort.
    for (const type of ["clear_queue", "abort"] as const) {
      try {
        await this.sendCommand(session, { type });
      } catch {
        // Proceed to abort if clear_queue fails; abort is idempotent if already settled.
      }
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

    const session = createPiSession(ctx.connectionId, input, proc, onEvent);
    attachPiStreamLoops(session, stderrPromise, () => {
      this.processes.untrack(session.connectionId, session.proc);
      this.removeSessionIfCurrent(session);
    });
    return session;
  }

  private async destroySession(session: PiSession): Promise<void> {
    await destroyPiSession(session);
    this.processes.untrack(session.connectionId, session.proc);
  }
}

export function createPiRpcDriver(
  options: PiRpcDriverOptions = {},
): PiRpcDriver {
  return new PiRpcDriver(options);
}
