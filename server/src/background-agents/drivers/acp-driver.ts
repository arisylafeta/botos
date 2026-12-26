import {
  cancelPendingAcpPermissions,
  dispatchAcpPromptTurn,
  resolveAcpPermissionOptionId,
  wireAcpSessionHandlers,
} from "./acp/session-events";
import {
  configureAcpSession,
  initializeAcpClient,
  setupAcpSession,
} from "./acp/session-setup";
import {
  type AcpDriverId,
  type ActiveAcpSession,
  buildAcpCapabilities,
  buildAcpPromptBlocks,
  buildMcpServersForSession,
  createAcpTransport,
} from "./acp/transport-factory";
import {
  type AcpPresetCommand,
  KNOWN_ACP_PRESETS,
  resolveAcpCommand,
} from "./acp-presets";
import {
  ACP_ERROR_AUTH_REQUIRED,
  ACP_ERROR_METHOD_NOT_FOUND,
  ACP_ERROR_SESSION_NOT_FOUND,
  AcpRpcClient,
  AcpRpcError,
  DEFAULT_ACP_RPC_TIMEOUT_MS,
} from "./acp-rpc";
import { resolveDriverWorkspace } from "./env-guard";
import { createAbortError, errorMessage } from "./shared/json-utils";
import { bindAbortSignal } from "./shared/process-utils";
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
  ACP_ERROR_AUTH_REQUIRED,
  ACP_ERROR_METHOD_NOT_FOUND,
  ACP_ERROR_SESSION_NOT_FOUND,
  type AcpDriverId,
  type AcpPresetCommand,
  AcpRpcError,
  KNOWN_ACP_PRESETS,
  resolveAcpCommand,
};

export interface AcpDriverOptions {
  /** Override RPC timeout in ms (defaults to 30s). */
  rpcTimeoutMs?: number;
  /** Optional docker binary override for `sandbox` locality tests. */
  dockerBinary?: string;
}

export class AcpDriver implements BackgroundAgentDriver {
  readonly id: AcpDriverId;
  private readonly rpcTimeoutMs: number;
  private readonly dockerBinary?: string;
  private readonly sessions = new Map<string, ActiveAcpSession>();

  constructor(id: AcpDriverId = "acp_stdio", options: AcpDriverOptions = {}) {
    this.id = id;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_ACP_RPC_TIMEOUT_MS;
    this.dockerBinary = options.dockerBinary;
  }

  private sessionKey(connectionId: string, externalSessionId: string): string {
    return `${connectionId}::${externalSessionId}`;
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    let client: AcpRpcClient | null = null;
    try {
      const cwd =
        ctx.executionLocality === "local_host"
          ? resolveDriverWorkspace(undefined, ctx.commandConfig)
          : undefined;
      const { transport, preset } = createAcpTransport(this.id, ctx, {
        cwd,
        dockerBinary: this.dockerBinary,
      });
      client = new AcpRpcClient(transport);
      const initResult = await initializeAcpClient(
        client,
        ctx,
        this.rpcTimeoutMs,
      );
      return {
        ok: true,
        status: "online",
        version: initResult.agentInfo?.version,
        binaryPath: preset?.command,
        capabilities: buildAcpCapabilities(ctx, initResult, preset),
      };
    } catch (error) {
      const capabilities = buildAcpCapabilities(ctx, {});
      if (
        error instanceof AcpRpcError &&
        error.code === ACP_ERROR_AUTH_REQUIRED
      ) {
        return {
          ok: false,
          status: "needs_auth",
          capabilities,
          authInstructions: error.message,
        };
      }
      return {
        ok: false,
        status: "offline",
        capabilities,
        error: errorMessage(error),
      };
    } finally {
      if (client) await client.close().catch(() => {});
    }
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    if (input.signal.aborted) throw createAbortError();

    const confinedCwd =
      ctx.executionLocality === "local_host"
        ? resolveDriverWorkspace(input.cwd, ctx.commandConfig)
        : (input.cwd ?? ctx.commandConfig?.defaultWorkspace);

    let session: ActiveAcpSession | undefined;
    let newlyCreatedClient: AcpRpcClient | null = null;

    const cleanupStartupAbort = bindAbortSignal(input.signal, () => {
      if (newlyCreatedClient) void newlyCreatedClient.close().catch(() => {});
    });

    if (input.externalSessionId && !input.forkFromExternalSessionId) {
      const existing = this.sessions.get(
        this.sessionKey(ctx.connectionId, input.externalSessionId),
      );
      if (existing) {
        session = existing;
        session.onEvent = onEvent;
        session.externalRunId = input.runId;
        session.terminalEmitted = false;
        session.steerCancelGeneration = null;
      }
    }

    try {
      if (!session) {
        const { transport, preset } = createAcpTransport(this.id, ctx, {
          cwd: confinedCwd,
          sessionId: input.sessionId,
          runId: input.runId,
          dockerBinary: this.dockerBinary,
        });
        const client = new AcpRpcClient(transport);
        newlyCreatedClient = client;
        if (input.signal.aborted) throw createAbortError();

        const initResult = await initializeAcpClient(
          client,
          ctx,
          this.rpcTimeoutMs,
        );
        if (input.signal.aborted) throw createAbortError();

        const caps = buildAcpCapabilities(ctx, initResult, preset);
        session = {
          connectionId: ctx.connectionId,
          externalSessionId: input.externalSessionId ?? input.sessionId,
          externalRunId: input.runId,
          client,
          initResult,
          nativeMidTurnSteer: caps.nativeMidTurnSteer,
          onEvent,
          pendingPermissions: new Map(),
          replayingHistory: false,
          turnActive: false,
          turnGeneration: 0,
          steerCancelGeneration: null,
          terminalEmitted: false,
        };
        wireAcpSessionHandlers(session, (closed) => {
          this.sessions.delete(
            this.sessionKey(closed.connectionId, closed.externalSessionId),
          );
        });

        const mcpServers = buildMcpServersForSession(ctx, input, initResult);
        const setup = await setupAcpSession(
          session,
          ctx,
          input,
          confinedCwd ?? process.cwd(),
          mcpServers,
          this.rpcTimeoutMs,
        );
        if (input.signal.aborted) throw createAbortError();

        const resolvedSessionId =
          setup.sessionId ?? input.externalSessionId ?? input.sessionId;
        session.externalSessionId = resolvedSessionId;

        await configureAcpSession(
          client,
          resolvedSessionId,
          setup,
          input,
          this.rpcTimeoutMs,
        );
        if (input.signal.aborted) throw createAbortError();

        this.sessions.set(
          this.sessionKey(ctx.connectionId, resolvedSessionId),
          session,
        );
        newlyCreatedClient = null;
      }

      cleanupStartupAbort();
      if (input.signal.aborted) throw createAbortError();

      const activeSession = session;
      activeSession.activeSignal = input.signal;
      activeSession.abortCleanup?.();
      activeSession.abortCleanup = bindAbortSignal(input.signal, () => {
        void this.cancelRun(ctx, {
          externalSessionId: activeSession.externalSessionId,
          externalRunId: activeSession.externalRunId,
        });
      });

      const ts = Date.now();
      activeSession.onEvent({
        type: "session.bound",
        externalSessionId: activeSession.externalSessionId,
        externalRunId: activeSession.externalRunId,
        ...(input.model ? { model: input.model } : {}),
        ts,
      });
      activeSession.onEvent({ type: "status", status: "running", ts });

      dispatchAcpPromptTurn(
        activeSession,
        buildAcpPromptBlocks(input, activeSession.initResult),
        false,
      );

      return {
        externalSessionId: activeSession.externalSessionId,
        externalRunId: activeSession.externalRunId,
        attachRequired: false,
      };
    } catch (error) {
      cleanupStartupAbort();
      if (newlyCreatedClient) await newlyCreatedClient.close().catch(() => {});
      throw error;
    }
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
    if (!session) {
      throw new AcpRpcError(
        ACP_ERROR_SESSION_NOT_FOUND,
        `Active ACP session "${ref.externalSessionId}" not found for steerRun.`,
      );
    }

    const promptBlocks: Array<Record<string, unknown>> = [
      { type: "text", text: instruction },
    ];

    if (
      session.turnActive &&
      mode !== "follow_up" &&
      !session.nativeMidTurnSteer
    ) {
      session.steerCancelGeneration = session.turnGeneration;
      await cancelPendingAcpPermissions(session);
      await session.client.notify("session/cancel", {
        sessionId: ref.externalSessionId,
      });
      dispatchAcpPromptTurn(session, promptBlocks, false);
      return;
    }

    dispatchAcpPromptTurn(session, promptBlocks, session.turnActive);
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
    if (!session) {
      throw new AcpRpcError(
        ACP_ERROR_SESSION_NOT_FOUND,
        `Active ACP session "${ref.externalSessionId}" not found for resolvePermission.`,
      );
    }

    const pending = session.pendingPermissions.get(requestId);
    if (!pending) {
      throw new Error(`Unknown ACP permission requestId "${requestId}".`);
    }
    session.pendingPermissions.delete(requestId);

    if (reply.decision === "cancel") {
      await session.client.respond(pending.rpcId, {
        outcome: { outcome: "cancelled" },
      });
      return;
    }

    const chosenOptionId = resolveAcpPermissionOptionId(pending.options, reply);
    await session.client.respond(
      pending.rpcId,
      chosenOptionId
        ? { outcome: { outcome: "selected", optionId: chosenOptionId } }
        : { outcome: { outcome: "cancelled" } },
    );

    session.onEvent({ type: "status", status: "running", ts: Date.now() });
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    const session = this.sessions.get(
      this.sessionKey(ctx.connectionId, ref.externalSessionId),
    );
    if (!session) return;

    await cancelPendingAcpPermissions(session);
    try {
      await session.client.notify("session/cancel", {
        sessionId: ref.externalSessionId,
      });
    } catch (error) {
      if (
        error instanceof AcpRpcError &&
        error.code === ACP_ERROR_SESSION_NOT_FOUND
      ) {
        return;
      }
      throw error;
    }
  }

  async disposeConnection(connectionId: string): Promise<void> {
    const matching: ActiveAcpSession[] = [];
    for (const [key, session] of this.sessions) {
      if (session.connectionId === connectionId) {
        matching.push(session);
        this.sessions.delete(key);
      }
    }
    await Promise.allSettled(
      matching.map(async (session) => {
        session.abortCleanup?.();
        session.pendingPermissions.clear();
        await session.client.close();
      }),
    );
  }
}

export function createAcpStdioDriver(options?: AcpDriverOptions): AcpDriver {
  return new AcpDriver("acp_stdio", options);
}

export function createDesktopAcpDriver(options?: AcpDriverOptions): AcpDriver {
  return new AcpDriver("desktop_acp", options);
}

export function createAcpRemoteDriver(options?: AcpDriverOptions): AcpDriver {
  return new AcpDriver("acp_remote", options);
}
