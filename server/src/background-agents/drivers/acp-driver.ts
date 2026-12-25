import {
  extractDiffFromContent,
  mapPermissionOptionKind,
  mapToolKindToPermissionKind,
  normalizeAcpUpdate,
  pickFirstMatchingValue,
  preferredModesForPermission,
} from "./acp-normalizer";
import {
  type AcpPresetCommand,
  KNOWN_ACP_PRESETS,
  resolveAcpCommand,
} from "./acp-presets";
import {
  ACP_ERROR_AUTH_REQUIRED,
  ACP_ERROR_METHOD_NOT_FOUND,
  ACP_ERROR_SESSION_NOT_FOUND,
  type AcpInitializeResult,
  type AcpPermissionOption,
  AcpRpcClient,
  AcpRpcError,
  type AcpSessionSetupResult,
  DEFAULT_ACP_RPC_TIMEOUT_MS,
  type PendingAcpPermission,
} from "./acp-rpc";
import {
  AcpRemoteHttpTransport,
  type AcpTransport,
  DesktopOutboxTransport,
  LocalSubprocessTransport,
  SandboxExecStdioTransport,
} from "./acp-transports";
import { buildSafeChildEnv, resolveDriverWorkspace } from "./env-guard";
import { MCP_STDIO_BRIDGE_PATH } from "./mcp-stdio-bridge";
import { createAbortError, isRecord } from "./shared/json-utils";
import { bindAbortSignal } from "./shared/process-utils";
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
  ACP_ERROR_AUTH_REQUIRED,
  ACP_ERROR_METHOD_NOT_FOUND,
  ACP_ERROR_SESSION_NOT_FOUND,
  type AcpPresetCommand,
  AcpRpcError,
  KNOWN_ACP_PRESETS,
  resolveAcpCommand,
};

const PROMPT_RPC_TIMEOUT_MS = 24 * 60 * 60 * 1000;

function buildChildEnvForAcp(
  ctx: DriverConnectionContext,
  preset: AcpPresetCommand,
): Record<string, string> {
  const extras: Record<string, string | undefined> = {};
  if (
    ctx.authMode === "api_key" &&
    ctx.secrets?.outboundToken &&
    preset.apiKeyEnvVar
  ) {
    extras[preset.apiKeyEnvVar] = ctx.secrets.outboundToken;
  }
  return buildSafeChildEnv(
    ctx.commandConfig?.envAllowlist,
    extras,
    ctx.authMode,
  );
}

function buildMcpServersForSession(
  ctx: DriverConnectionContext,
  input: DriverStartInput,
  init: AcpInitializeResult,
): Array<Record<string, unknown>> {
  const callbackUrl = input.callbacks.mcpSessionUrl?.trim();
  if (!callbackUrl) return [];

  // Sandboxed containers, remote HTTP agents, and desktop bridges MUST receive HTTP MCP
  // configs and NEVER host `process.execPath` / host `MCP_STDIO_BRIDGE_PATH`.
  const supportsHttpMcp =
    init.agentCapabilities?.mcpCapabilities?.http === true ||
    ctx.executionLocality === "remote_http" ||
    ctx.executionLocality === "desktop_bridge" ||
    ctx.executionLocality === "sandbox";

  if (supportsHttpMcp) {
    return [
      {
        name: "supabots_callback",
        type: "http",
        url: callbackUrl,
        headers: [
          {
            name: "Authorization",
            value: `Bearer ${input.callbacks.ephemeralToken}`,
          },
          {
            name: "X-Supabots-Run-Assertion",
            value: input.callbacks.runAssertion,
          },
        ],
      },
    ];
  }

  // Stdio-only local host MCP CLI: inject bundled bun stdio-to-Streamable-HTTP bridge.
  return [
    {
      name: "supabots_callback",
      command: process.execPath,
      args: [MCP_STDIO_BRIDGE_PATH],
      env: [
        { name: "SUPABOTS_CALLBACK_URL", value: callbackUrl },
        {
          name: "SUPABOTS_CALLBACK_TOKEN",
          value: input.callbacks.ephemeralToken,
        },
        { name: "SUPABOTS_RUN_ASSERTION", value: input.callbacks.runAssertion },
      ],
    },
  ];
}

interface ActiveAcpSession {
  connectionId: string;
  externalSessionId: string;
  externalRunId: string;
  client: AcpRpcClient;
  initResult: AcpInitializeResult;
  nativeMidTurnSteer: boolean;
  onEvent: (e: BgAgentEvent) => void;
  pendingPermissions: Map<string, PendingAcpPermission>;
  replayingHistory: boolean;
  turnActive: boolean;
  turnGeneration: number;
  steerCancelGeneration: number | null;
  terminalEmitted: boolean;
  activeSignal?: AbortSignal;
  abortCleanup?: () => void;
}

export type AcpDriverId = "acp_stdio" | "desktop_acp" | "acp_remote";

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

  private createTransport(
    ctx: DriverConnectionContext,
    opts: {
      cwd?: string;
      sessionId?: string;
      runId?: string;
      signal?: AbortSignal;
    },
  ): { transport: AcpTransport; preset?: AcpPresetCommand } {
    if (
      this.id === "desktop_acp" ||
      ctx.executionLocality === "desktop_bridge"
    ) {
      if (!ctx.desktopBridge) {
        throw new Error(
          `desktop_acp driver requires ctx.desktopBridge for connection "${ctx.connectionId}".`,
        );
      }
      return {
        transport: new DesktopOutboxTransport({
          connectionId: ctx.connectionId,
          sessionId: opts.sessionId ?? null,
          runId: opts.runId ?? null,
          desktopBridge: ctx.desktopBridge,
          signal: opts.signal,
        }),
      };
    }

    if (this.id === "acp_remote" || ctx.executionLocality === "remote_http") {
      if (!ctx.endpointUrl) {
        throw new Error(
          `acp_remote driver requires ctx.endpointUrl for connection "${ctx.connectionId}".`,
        );
      }
      return {
        transport: new AcpRemoteHttpTransport({
          endpointUrl: ctx.endpointUrl,
          fetchFn: ctx.fetchFn,
          authToken: ctx.secrets?.outboundToken,
          customHeaders: ctx.remoteConfig?.customHeaders,
          signal: opts.signal,
        }),
      };
    }

    const preset = resolveAcpCommand(ctx);
    const env = buildChildEnvForAcp(ctx, preset);

    if (ctx.executionLocality === "sandbox") {
      const containerId = ctx.commandConfig?.sandboxContainerId;
      if (!containerId) {
        throw new Error(
          "sandbox executionLocality requires commandConfig.sandboxContainerId.",
        );
      }
      return {
        preset,
        transport: new SandboxExecStdioTransport({
          containerId,
          command: preset.command,
          args: preset.args,
          cwd: opts.cwd,
          env,
          dockerBinary: this.dockerBinary,
          signal: opts.signal,
        }),
      };
    }

    return {
      preset,
      transport: new LocalSubprocessTransport({
        command: preset.command,
        args: preset.args,
        cwd: opts.cwd,
        env,
        signal: opts.signal,
      }),
    };
  }

  private async initializeClient(
    client: AcpRpcClient,
    ctx: DriverConnectionContext,
  ): Promise<AcpInitializeResult> {
    // Deliberately omit `clientCapabilities.fs` so Gemini CLI and worktree agents edit files
    // directly inside the confined workspace without RPC file proxying.
    const initResult =
      (await client.request<AcpInitializeResult>(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {
            auth: { terminal: false },
          },
          clientInfo: {
            name: "supabots",
            version: "1.0.0",
          },
        },
        this.rpcTimeoutMs,
      )) ?? {};

    if (ctx.authMode === "api_key" && ctx.secrets?.outboundToken) {
      await this.tryAuthenticateWithApiKey(
        client,
        initResult,
        ctx.secrets.outboundToken,
      );
    }

    return initResult;
  }

  private async tryAuthenticateWithApiKey(
    client: AcpRpcClient,
    initResult: AcpInitializeResult,
    token: string,
  ): Promise<boolean> {
    const methods = initResult.authMethods ?? [];
    const apiMethod =
      methods.find((m) => m.id === "gemini-api-key") ??
      methods.find(
        (m) =>
          m.id.toLowerCase().includes("api-key") ||
          m.id.toLowerCase().includes("api_key"),
      );
    if (!apiMethod) return false;
    await client.request(
      "authenticate",
      {
        methodId: apiMethod.id,
        _meta: { "api-key": token },
      },
      this.rpcTimeoutMs,
    );
    return true;
  }

  private buildCapabilities(
    ctx: DriverConnectionContext,
    initResult: AcpInitializeResult,
    preset?: AcpPresetCommand,
  ): DriverCapabilities {
    const caps = initResult.agentCapabilities;
    const agentName = (initResult.agentInfo?.name ?? "").toLowerCase();
    const nativeMidTurnSteer = Boolean(
      preset?.nativeMidTurnSteer ||
        agentName.includes("antigravity") ||
        agentName.includes("opencode"),
    );

    return {
      streaming: true,
      nativeMidTurnSteer,
      sessionResume: Boolean(
        caps?.loadSession || caps?.sessionCapabilities?.resume,
      ),
      sessionFork: Boolean(caps?.sessionCapabilities?.fork),
      gitWorktree: ctx.executionLocality !== "remote_http",
      interactivePermissions: true,
      structuredDiffs: true,
      mcpInjection: true,
      httpPushHooks: false,
      pushWebhooks: false,
      costTelemetry: "tokens_only",
      resumableWatchCursor: false,
    };
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    let client: AcpRpcClient | null = null;
    try {
      const cwd =
        ctx.executionLocality === "local_host"
          ? resolveDriverWorkspace(undefined, ctx.commandConfig)
          : undefined;
      const { transport, preset } = this.createTransport(ctx, { cwd });
      client = new AcpRpcClient(transport);
      const initResult = await this.initializeClient(client, ctx);
      const capabilities = this.buildCapabilities(ctx, initResult, preset);

      return {
        ok: true,
        status: "online",
        version: initResult.agentInfo?.version,
        binaryPath: preset?.command,
        capabilities,
      };
    } catch (error) {
      const capabilities: DriverCapabilities = {
        streaming: true,
        nativeMidTurnSteer: false,
        sessionResume: false,
        sessionFork: false,
        gitWorktree: ctx.executionLocality !== "remote_http",
        interactivePermissions: true,
        structuredDiffs: true,
        mcpInjection: true,
        httpPushHooks: false,
        pushWebhooks: false,
        costTelemetry: "tokens_only",
        resumableWatchCursor: false,
      };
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
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      if (client) {
        await client.close().catch(() => {});
      }
    }
  }

  private async setupSession(
    session: ActiveAcpSession,
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    cwd: string,
    mcpServers: Array<Record<string, unknown>>,
  ): Promise<AcpSessionSetupResult> {
    const caps = session.initResult.agentCapabilities;

    const invokeWithAuthRetry = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (error) {
        if (
          error instanceof AcpRpcError &&
          error.code === ACP_ERROR_AUTH_REQUIRED &&
          ctx.secrets?.outboundToken
        ) {
          const authed = await this.tryAuthenticateWithApiKey(
            session.client,
            session.initResult,
            ctx.secrets.outboundToken,
          );
          if (authed) {
            return await fn();
          }
        }
        throw error;
      }
    };

    if (input.forkFromExternalSessionId) {
      if (!caps?.sessionCapabilities?.fork) {
        throw new Error(
          `ACP agent "${ctx.slug}" does not advertise sessionCapabilities.fork.`,
        );
      }
      try {
        return await invokeWithAuthRetry(() =>
          session.client.request<AcpSessionSetupResult>(
            "session/fork",
            {
              sessionId: input.forkFromExternalSessionId,
              cwd,
              mcpServers,
            },
            this.rpcTimeoutMs,
          ),
        );
      } catch (error) {
        if (
          error instanceof AcpRpcError &&
          error.code === ACP_ERROR_SESSION_NOT_FOUND
        ) {
          throw new AcpRpcError(
            ACP_ERROR_SESSION_NOT_FOUND,
            `ACP session "${input.forkFromExternalSessionId}" could not be forked (-32002: session not found or owned by IDE/App).`,
            error.data,
          );
        }
        throw error;
      }
    }

    if (input.externalSessionId) {
      if (caps?.sessionCapabilities?.resume) {
        try {
          return await invokeWithAuthRetry(() =>
            session.client.request<AcpSessionSetupResult>(
              "session/resume",
              {
                sessionId: input.externalSessionId,
                cwd,
                mcpServers,
              },
              this.rpcTimeoutMs,
            ),
          );
        } catch (error) {
          if (
            error instanceof AcpRpcError &&
            error.code === ACP_ERROR_SESSION_NOT_FOUND
          ) {
            session.onEvent({
              type: "status",
              status: "running",
              label:
                "Previous ACP session unavailable (-32002); starting fresh session",
              ts: Date.now(),
            });
          } else {
            throw error;
          }
        }
      } else if (caps?.loadSession) {
        session.replayingHistory = true;
        try {
          return await invokeWithAuthRetry(() =>
            session.client.request<AcpSessionSetupResult>(
              "session/load",
              {
                sessionId: input.externalSessionId,
                cwd,
                mcpServers,
              },
              this.rpcTimeoutMs,
            ),
          );
        } catch (error) {
          if (
            error instanceof AcpRpcError &&
            error.code === ACP_ERROR_SESSION_NOT_FOUND
          ) {
            session.onEvent({
              type: "status",
              status: "running",
              label:
                "Previous ACP session unavailable (-32002); starting fresh session",
              ts: Date.now(),
            });
          } else {
            throw error;
          }
        } finally {
          session.replayingHistory = false;
        }
      }
    }

    return await invokeWithAuthRetry(() =>
      session.client.request<AcpSessionSetupResult>(
        "session/new",
        {
          cwd,
          mcpServers,
        },
        this.rpcTimeoutMs,
      ),
    );
  }

  private async configureSession(
    client: AcpRpcClient,
    sessionId: string,
    setup: AcpSessionSetupResult,
    input: DriverStartInput,
  ): Promise<void> {
    const configOptions = setup.configOptions ?? [];
    const hasConfigOptions = configOptions.length > 0;
    const preferredModes = preferredModesForPermission(input.permissionMode);

    let fallbackToLegacySetters = !hasConfigOptions;

    if (hasConfigOptions) {
      const setOpt = async (
        configId: string,
        value: string,
      ): Promise<boolean> => {
        try {
          await client.request(
            "session/set_config_option",
            { sessionId, configId, value },
            this.rpcTimeoutMs,
          );
          return true;
        } catch (error) {
          if (
            error instanceof AcpRpcError &&
            error.code === ACP_ERROR_METHOD_NOT_FOUND
          ) {
            fallbackToLegacySetters = true;
            return false;
          }
          throw error;
        }
      };

      const modeOpt = configOptions.find(
        (opt) => opt.id === "mode" || opt.category === "mode",
      );
      if (modeOpt) {
        const available = (modeOpt.options ?? []).map((o) => o.value);
        const chosen = pickFirstMatchingValue(preferredModes, available);
        if (chosen && chosen !== modeOpt.currentValue) {
          await setOpt(modeOpt.id, chosen);
        }
      }

      if (input.model && !fallbackToLegacySetters) {
        const modelOpt = configOptions.find(
          (opt) => opt.id === "model" || opt.category === "model",
        );
        if (modelOpt && input.model !== modelOpt.currentValue) {
          await setOpt(modelOpt.id, input.model);
        }
      }

      if (input.effort && !fallbackToLegacySetters) {
        const effortOpt = configOptions.find(
          (opt) =>
            opt.id === "thought_level" ||
            opt.id === "effort" ||
            opt.category === "thought_level",
        );
        if (effortOpt) {
          const available = (effortOpt.options ?? []).map((o) => o.value);
          const chosen =
            pickFirstMatchingValue([input.effort], available) ?? input.effort;
          if (chosen !== effortOpt.currentValue) {
            await setOpt(effortOpt.id, chosen);
          }
        }
      }
    }

    if (fallbackToLegacySetters) {
      if (
        setup.modes?.availableModes &&
        setup.modes.availableModes.length > 0
      ) {
        const availableIds = setup.modes.availableModes.map((m) => m.id);
        const chosenMode = pickFirstMatchingValue(preferredModes, availableIds);
        if (chosenMode && chosenMode !== setup.modes.currentModeId) {
          try {
            await client.request(
              "session/set_mode",
              { sessionId, modeId: chosenMode },
              this.rpcTimeoutMs,
            );
          } catch (error) {
            if (
              !(
                error instanceof AcpRpcError &&
                error.code === ACP_ERROR_METHOD_NOT_FOUND
              )
            ) {
              throw error;
            }
          }
        }
      }

      if (input.model) {
        try {
          await client.request(
            "session/set_model",
            { sessionId, modelId: input.model },
            this.rpcTimeoutMs,
          );
        } catch (error) {
          if (
            !(
              error instanceof AcpRpcError &&
              error.code === ACP_ERROR_METHOD_NOT_FOUND
            )
          ) {
            throw error;
          }
        }
      }
    }
  }

  private buildPromptBlocks(
    input: DriverStartInput,
    initResult: AcpInitializeResult,
  ): Array<Record<string, unknown>> {
    const combinedText = input.instructions
      ? `${input.instructions}\n\n${input.prompt}`
      : input.prompt;
    const blocks: Array<Record<string, unknown>> = [
      { type: "text", text: combinedText },
    ];

    const supportsImage =
      initResult.agentCapabilities?.promptCapabilities?.image === true;
    for (const att of input.attachments ?? []) {
      if (att.url) {
        blocks.push({
          type: "resource_link",
          uri: att.url,
          name: att.name,
          mimeType: att.mimeType,
        });
      } else if (
        att.localPath &&
        (!att.mimeType.startsWith("image/") || supportsImage)
      ) {
        blocks.push({
          type: "resource_link",
          uri: `file://${att.localPath}`,
          name: att.name,
          mimeType: att.mimeType,
        });
      }
    }
    return blocks;
  }

  private wireSessionHandlers(session: ActiveAcpSession): void {
    session.client.onNotification((method, params) => {
      if (method !== "session/update") return;
      if (session.replayingHistory) return;
      if (!isRecord(params)) return;
      const update = isRecord(params.update) ? params.update : params;
      const events = normalizeAcpUpdate(update, Date.now());
      for (const ev of events) {
        session.onEvent(ev);
      }
    });

    session.client.onServerRequest((rpcId, method, params) => {
      if (method !== "session/request_permission") {
        void session.client
          .respondError(
            rpcId,
            ACP_ERROR_METHOD_NOT_FOUND,
            `Unsupported ACP client method: ${method}`,
          )
          .catch(() => {});
        return;
      }
      const rec = isRecord(params) ? params : {};
      const toolCall = isRecord(rec.toolCall) ? rec.toolCall : {};
      const rawOptions = Array.isArray(rec.options)
        ? (rec.options as AcpPermissionOption[])
        : [];
      const requestId = `acp_perm_${String(rpcId)}`;
      session.pendingPermissions.set(requestId, {
        rpcId,
        options: rawOptions,
      });

      const rawInput = toolCall.rawInput;
      const inputRec = isRecord(rawInput) ? rawInput : undefined;
      const command =
        typeof inputRec?.command === "string"
          ? inputRec.command
          : typeof inputRec?.cmd === "string"
            ? inputRec.cmd
            : undefined;
      const locations = Array.isArray(toolCall.locations)
        ? toolCall.locations.filter(isRecord)
        : [];
      const firstLocPath =
        typeof locations[0]?.path === "string" ? locations[0].path : undefined;
      const filePath =
        firstLocPath ??
        (typeof inputRec?.path === "string"
          ? inputRec.path
          : typeof inputRec?.file_path === "string"
            ? inputRec.file_path
            : undefined);
      const diffObj = extractDiffFromContent(toolCall.content);
      const diffStr =
        diffObj?.unified ??
        (diffObj
          ? `--- ${diffObj.path}\n${diffObj.oldText ?? ""}\n+++ ${diffObj.path}\n${diffObj.newText ?? ""}`
          : undefined);

      const ts = Date.now();
      session.onEvent({
        type: "status",
        status: "waiting_permission",
        label: String(toolCall.title ?? toolCall.name ?? "Permission required"),
        ts,
      });
      session.onEvent({
        type: "permission.requested",
        requestId,
        toolName: String(toolCall.name ?? toolCall.title ?? "tool"),
        kind: mapToolKindToPermissionKind(
          typeof toolCall.kind === "string" ? toolCall.kind : undefined,
          toolCall._meta ?? rec._meta,
        ),
        title: String(toolCall.title ?? toolCall.name ?? "Permission required"),
        ...(command ? { command } : {}),
        ...(filePath ? { filePath } : {}),
        ...(diffStr ? { diff: diffStr } : {}),
        ...(rawInput !== undefined ? { rawInput } : {}),
        options: rawOptions.map((opt, idx) => ({
          id: String(opt.optionId ?? opt.id ?? `opt_${idx}`),
          label: String(
            opt.name ?? opt.label ?? opt.optionId ?? `Option ${idx + 1}`,
          ),
          kind: mapPermissionOptionKind(opt.kind),
        })),
        ts,
      });
    });

    session.client.onClose((info) => {
      if (!session.terminalEmitted && session.turnActive) {
        session.terminalEmitted = true;
        session.turnActive = false;
        const ok = info.code === 0;
        session.onEvent({
          type: "run.terminal",
          outcome: ok ? "completed" : "failed",
          ...(ok
            ? {}
            : {
                error:
                  info.stderr ||
                  `ACP process exited unexpectedly (code=${String(info.code)})`,
              }),
          ...(info.code !== null ? { exitCode: info.code } : {}),
          ts: Date.now(),
        });
      }
      session.abortCleanup?.();
      this.sessions.delete(
        this.sessionKey(session.connectionId, session.externalSessionId),
      );
    });
  }

  private emitTerminalOnce(
    session: ActiveAcpSession,
    event: Extract<BgAgentEvent, { type: "run.terminal" }>,
  ): void {
    if (session.terminalEmitted) return;
    session.terminalEmitted = true;
    session.turnActive = false;
    session.onEvent(event);
  }

  private dispatchPromptTurn(
    session: ActiveAcpSession,
    promptBlocks: Array<Record<string, unknown>>,
    retryCancelOnBusy = false,
  ): void {
    const gen = ++session.turnGeneration;
    session.turnActive = true;
    session.terminalEmitted = false;

    void session.client
      .request<Record<string, unknown>>(
        "session/prompt",
        {
          sessionId: session.externalSessionId,
          prompt: promptBlocks,
        },
        PROMPT_RPC_TIMEOUT_MS,
      )
      .then((res) => {
        // Suppress terminal events for turns superseded or cancelled by steerRun.
        if (
          session.steerCancelGeneration === gen ||
          session.turnGeneration !== gen
        ) {
          return;
        }
        session.abortCleanup?.();
        const stopReason = String(res?.stopReason ?? "end_turn").toLowerCase();
        const outcome: "completed" | "cancelled" | "failed" =
          stopReason === "cancelled" || stopReason === "canceled"
            ? "cancelled"
            : stopReason === "error"
              ? "failed"
              : "completed";
        this.emitTerminalOnce(session, {
          type: "run.terminal",
          outcome,
          ...(typeof res?.summary === "string" ? { summary: res.summary } : {}),
          ts: Date.now(),
        });
      })
      .catch((err) => {
        if (
          session.steerCancelGeneration === gen ||
          session.turnGeneration !== gen
        ) {
          return;
        }
        if (
          retryCancelOnBusy &&
          err instanceof AcpRpcError &&
          err.code !== ACP_ERROR_SESSION_NOT_FOUND
        ) {
          session.steerCancelGeneration = gen;
          void session.client
            .notify("session/cancel", { sessionId: session.externalSessionId })
            .then(() => {
              this.dispatchPromptTurn(session, promptBlocks, false);
            })
            .catch((retryErr) => {
              session.abortCleanup?.();
              this.emitTerminalOnce(session, {
                type: "run.terminal",
                outcome: "failed",
                error:
                  retryErr instanceof Error
                    ? retryErr.message
                    : String(retryErr),
                ts: Date.now(),
              });
            });
          return;
        }
        session.abortCleanup?.();
        const isCancelled = Boolean(session.activeSignal?.aborted);
        this.emitTerminalOnce(session, {
          type: "run.terminal",
          outcome: isCancelled ? "cancelled" : "failed",
          ...(isCancelled
            ? {}
            : { error: err instanceof Error ? err.message : String(err) }),
          ts: Date.now(),
        });
      });
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    if (input.signal.aborted) {
      throw createAbortError();
    }

    const confinedCwd =
      ctx.executionLocality === "local_host"
        ? resolveDriverWorkspace(input.cwd, ctx.commandConfig)
        : (input.cwd ?? ctx.commandConfig?.defaultWorkspace);

    let session: ActiveAcpSession | undefined;
    let newlyCreatedClient: AcpRpcClient | null = null;

    const cleanupStartupAbort = bindAbortSignal(input.signal, () => {
      if (newlyCreatedClient) {
        void newlyCreatedClient.close().catch(() => {});
      }
    });

    // Reuse an already-open session transport when resuming the same sessionId on this connection.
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
        const { transport, preset } = this.createTransport(ctx, {
          cwd: confinedCwd,
          sessionId: input.sessionId,
          runId: input.runId,
        });
        const client = new AcpRpcClient(transport);
        newlyCreatedClient = client;

        if (input.signal.aborted) {
          throw createAbortError();
        }

        const initResult = await this.initializeClient(client, ctx);
        if (input.signal.aborted) {
          throw createAbortError();
        }

        const caps = this.buildCapabilities(ctx, initResult, preset);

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
        this.wireSessionHandlers(session);

        const mcpServers = buildMcpServersForSession(ctx, input, initResult);
        const effectiveCwd = confinedCwd ?? process.cwd();
        const setup = await this.setupSession(
          session,
          ctx,
          input,
          effectiveCwd,
          mcpServers,
        );
        if (input.signal.aborted) {
          throw createAbortError();
        }

        const resolvedSessionId =
          setup.sessionId ?? input.externalSessionId ?? input.sessionId;
        session.externalSessionId = resolvedSessionId;

        await this.configureSession(client, resolvedSessionId, setup, input);
        if (input.signal.aborted) {
          throw createAbortError();
        }

        this.sessions.set(
          this.sessionKey(ctx.connectionId, resolvedSessionId),
          session,
        );
        newlyCreatedClient = null;
      }

      cleanupStartupAbort();
      if (input.signal.aborted) {
        throw createAbortError();
      }

      const activeSession = session;
      activeSession.activeSignal = input.signal;

      // Wire per-run AbortSignal cleanly so aborts send session/cancel and clean listeners.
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
      activeSession.onEvent({
        type: "status",
        status: "running",
        ts,
      });

      const promptBlocks = this.buildPromptBlocks(
        input,
        activeSession.initResult,
      );
      // Dispatch `session/prompt` asynchronously so steer/permission/cancel can operate mid-turn.
      this.dispatchPromptTurn(activeSession, promptBlocks, false);

      return {
        externalSessionId: activeSession.externalSessionId,
        externalRunId: activeSession.externalRunId,
        attachRequired: false,
      };
    } catch (error) {
      cleanupStartupAbort();
      if (newlyCreatedClient) {
        await newlyCreatedClient.close().catch(() => {});
      }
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
      // Mark current turn generation as steer-cancelled BEFORE sending session/cancel so its
      // cancelled completion does NOT emit premature run.terminal or detach abortCleanup.
      session.steerCancelGeneration = session.turnGeneration;

      for (const [reqId, pending] of session.pendingPermissions) {
        session.pendingPermissions.delete(reqId);
        await session.client
          .respond(pending.rpcId, { outcome: { outcome: "cancelled" } })
          .catch(() => {});
      }

      await session.client.notify("session/cancel", {
        sessionId: ref.externalSessionId,
      });

      this.dispatchPromptTurn(session, promptBlocks, false);
      return;
    }

    // Native mid-turn steer (Antigravity/OpenCode) or idle follow-up: dispatch non-blocking
    // so P1 control leases never block for the full turn or deadlock on permissions.
    this.dispatchPromptTurn(session, promptBlocks, session.turnActive);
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

    let chosenOptionId = reply.optionId;
    if (!chosenOptionId) {
      const findByKinds = (...kinds: string[]) =>
        pending.options.find((o) =>
          kinds.includes((o.kind ?? "").toLowerCase()),
        );
      const matched =
        reply.decision === "allow_once"
          ? (findByKinds("allow_once") ?? findByKinds("allow_always"))
          : reply.decision === "allow_always" ||
              reply.decision === "allow_session"
            ? (findByKinds("allow_always") ?? findByKinds("allow_once"))
            : findByKinds("reject_once", "reject_always", "deny");
      chosenOptionId = matched?.optionId ?? matched?.id;
    }

    if (chosenOptionId) {
      await session.client.respond(pending.rpcId, {
        outcome: { outcome: "selected", optionId: chosenOptionId },
      });
    } else {
      await session.client.respond(pending.rpcId, {
        outcome: { outcome: "cancelled" },
      });
    }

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
    if (!session) return;

    // Unblock any pending permission prompts so the agent can exit the turn cleanly.
    for (const [reqId, pending] of session.pendingPermissions) {
      session.pendingPermissions.delete(reqId);
      await session.client
        .respond(pending.rpcId, { outcome: { outcome: "cancelled" } })
        .catch(() => {});
    }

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
