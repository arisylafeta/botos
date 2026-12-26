import { type AcpPresetCommand, resolveAcpCommand } from "../acp-presets";
import type {
  AcpInitializeResult,
  AcpRpcClient,
  PendingAcpPermission,
} from "../acp-rpc";
import {
  AcpRemoteHttpTransport,
  type AcpTransport,
  DesktopOutboxTransport,
  LocalSubprocessTransport,
  SandboxExecStdioTransport,
} from "../acp-transports";
import { buildSafeChildEnv } from "../env-guard";
import { MCP_STDIO_BRIDGE_PATH } from "../mcp-stdio-bridge";
import type {
  BgAgentEvent,
  DriverCapabilities,
  DriverConnectionContext,
  DriverStartInput,
} from "../types";

export type AcpDriverId = "acp_stdio" | "desktop_acp" | "acp_remote";

export interface ActiveAcpSession {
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

export function buildChildEnvForAcp(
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

export function buildMcpServersForSession(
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

export function createAcpTransport(
  driverId: AcpDriverId,
  ctx: DriverConnectionContext,
  opts: {
    cwd?: string;
    sessionId?: string;
    runId?: string;
    signal?: AbortSignal;
    dockerBinary?: string;
  },
): { transport: AcpTransport; preset?: AcpPresetCommand } {
  if (
    driverId === "desktop_acp" ||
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

  if (driverId === "acp_remote" || ctx.executionLocality === "remote_http") {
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
        dockerBinary: opts.dockerBinary,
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

export function buildAcpCapabilities(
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

export function buildAcpPromptBlocks(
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
