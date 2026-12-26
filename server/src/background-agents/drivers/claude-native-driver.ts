import {
  buildClaudeArgv,
  buildClaudeChildEnv,
  CLAUDE_NATIVE_CAPABILITIES,
  type ClaudeNativeDriverOptions,
  probeClaudeNative,
} from "./claude/config";
import {
  attachClaudeAbortListener,
  attachClaudeStreamLoops,
  createClaudeSession,
  destroyClaudeSession,
  resetClaudeTurnState,
  sendClaudeInterruptFrame,
  waitForClaudeInit,
  waitForClaudeTurnSettled,
  writeClaudePermissionResponse,
  writeClaudeUserPrompt,
} from "./claude/session";
import {
  buildClaudeHookSettings,
  CLAUDE_STOP_HOOK_MAX_ACTIVE,
  type ClaudeHttpHookSettings,
  ingestClaudeHookWebhook,
} from "./claude-hooks";
import type { ClaudeSession } from "./claude-stream-parser";
import { resolveDriverWorkspace } from "./env-guard";
import { buildDriverSessionKey } from "./shared/http-utils";
import {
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

export {
  buildClaudeChildEnv,
  buildClaudeHookSettings,
  CLAUDE_NATIVE_CAPABILITIES,
  CLAUDE_STOP_HOOK_MAX_ACTIVE,
  type ClaudeHttpHookSettings,
  type ClaudeNativeDriverOptions,
};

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

  private requireSession(
    connectionId: string,
    ref: { externalSessionId: string; externalRunId: string },
  ): ClaudeSession {
    const session = this.findSession(connectionId, ref);
    if (!session || session.disposed) {
      throw new Error(
        `No active Claude native session found for ${ref.externalSessionId}`,
      );
    }
    return session;
  }

  private removeSessionRefs(session: ClaudeSession): void {
    const keys: Array<[Map<string, ClaudeSession>, string]> = [
      [this.sessionsBySession, session.provisionalSessionId],
      [this.sessionsBySession, session.externalSessionId],
      [this.sessionsByRun, session.runId],
    ];
    for (const [map, id] of keys) {
      const key = buildDriverSessionKey(session.connectionId, id);
      if (map.get(key) === session) map.delete(key);
    }
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    return probeClaudeNative(ctx, this.options);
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
      resetClaudeTurnState(existing);
      this.sessionsByRun.set(
        buildDriverSessionKey(ctx.connectionId, input.runId),
        existing,
      );
      attachClaudeAbortListener(existing, input.signal);
      writeClaudeUserPrompt(existing, input.prompt);
      const ts = Date.now();
      onEvent({
        type: "session.bound",
        externalSessionId: existing.externalSessionId,
        externalRunId: input.runId,
        ...(existing.model ? { model: existing.model } : {}),
        ts,
      });
      onEvent({ type: "status", status: "running", ts });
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

    const session = createClaudeSession(ctx.connectionId, input, proc, onEvent);
    // Register immediately so concurrent cancelRun() / abort BEFORE system:init hits the init gate.
    this.sessionsBySession.set(
      buildDriverSessionKey(ctx.connectionId, session.provisionalSessionId),
      session,
    );
    this.sessionsByRun.set(
      buildDriverSessionKey(ctx.connectionId, input.runId),
      session,
    );

    attachClaudeStreamLoops(session, stderrPromise, {
      onSessionIdBound: (sid) => {
        this.sessionsBySession.set(
          buildDriverSessionKey(session.connectionId, sid),
          session,
        );
      },
      onProcessExit: () => {
        this.processes.untrack(session.connectionId, session.proc);
        this.removeSessionRefs(session);
      },
    });
    attachClaudeAbortListener(session, input.signal);
    writeClaudeUserPrompt(session, input.prompt);

    try {
      await waitForClaudeInit(session, this.options.initTimeoutMs ?? 30_000);
    } catch (err) {
      await this.destroySession(session);
      throw err;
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
    const session = this.requireSession(ctx.connectionId, ref);
    await waitForClaudeInit(session);

    if (mode === "steer" && session.turnActive) {
      session.steerInterruptPending = true;
      const settled = waitForClaudeTurnSettled(
        session,
        this.options.interruptWaitMs ?? 5_000,
      );
      sendClaudeInterruptFrame(session);
      try {
        await settled;
      } finally {
        session.steerInterruptPending = false;
      }
      if (session.disposed) {
        throw new Error(
          `Claude native session disposed during steer for ${ref.externalSessionId}`,
        );
      }
    } else if (session.turnActive) {
      writeClaudeUserPrompt(session, instruction);
      return;
    }

    session.cancelRequested = false;
    resetClaudeTurnState(session);
    writeClaudeUserPrompt(session, instruction);
    session.onEvent({ type: "status", status: "running", ts: Date.now() });
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const session = this.requireSession(ctx.connectionId, ref);
    const pending = session.pendingPermissions.get(requestId);
    if (!pending) {
      throw new Error(
        `No pending Claude permission request found for id "${requestId}"`,
      );
    }
    session.pendingPermissions.delete(requestId);
    if (reply.decision === "cancel") session.cancelRequested = true;
    writeClaudePermissionResponse(session, pending, requestId, reply);
    session.onEvent({ type: "status", status: "running", ts: Date.now() });
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    const session = this.findSession(ctx.connectionId, ref);
    if (!session || session.disposed) return;
    session.cancelRequested = true;
    // Never send control_request: interrupt before system:init arrives.
    try {
      await waitForClaudeInit(session);
    } catch {
      return;
    }
    if (!session.disposed) sendClaudeInterruptFrame(session);
  }

  async ingestWebhook(
    rawBody: string,
    headers: Record<string, string>,
  ): Promise<BgAgentEvent[]> {
    return ingestClaudeHookWebhook(rawBody, headers, this.stopHookActiveCounts);
  }

  async disposeConnection(connectionId: string): Promise<void> {
    const unique = new Set<ClaudeSession>();
    for (const map of [this.sessionsBySession, this.sessionsByRun]) {
      for (const [key, session] of map) {
        if (session.connectionId === connectionId) {
          unique.add(session);
          map.delete(key);
        }
      }
    }
    await Promise.all([...unique].map((s) => this.destroySession(s)));
    await this.processes.disposeConnection(connectionId);
  }

  private async destroySession(session: ClaudeSession): Promise<void> {
    await destroyClaudeSession(session, () => this.removeSessionRefs(session));
    this.processes.untrack(session.connectionId, session.proc);
  }
}

export function createClaudeNativeDriver(
  options: ClaudeNativeDriverOptions = {},
): ClaudeNativeDriver {
  return new ClaudeNativeDriver(options);
}
