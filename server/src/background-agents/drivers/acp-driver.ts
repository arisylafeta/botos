import {
  AcpRemoteHttpTransport,
  type AcpTransport,
  DesktopOutboxTransport,
  type JsonRpcMessage,
  LocalSubprocessTransport,
  SandboxExecStdioTransport,
} from "./acp-transports";
import { buildSafeChildEnv, resolveDriverWorkspace } from "./env-guard";
import { MCP_STDIO_BRIDGE_PATH } from "./mcp-stdio-bridge";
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

export const ACP_ERROR_AUTH_REQUIRED = -32000;
export const ACP_ERROR_SESSION_NOT_FOUND = -32002;
export const ACP_ERROR_METHOD_NOT_FOUND = -32601;

export class AcpRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "AcpRpcError";
    this.code = code;
    this.data = data;
  }
}

interface AcpAuthMethod {
  id: string;
  name?: string;
  description?: string;
  type?: string;
}

interface AcpInitializeResult {
  protocolVersion?: number;
  agentInfo?: { name?: string; version?: string; title?: string };
  agentCapabilities?: {
    loadSession?: boolean;
    sessionCapabilities?: {
      list?: unknown;
      resume?: unknown;
      fork?: unknown;
      close?: unknown;
    };
    promptCapabilities?: {
      image?: boolean;
      audio?: boolean;
      embeddedContext?: boolean;
    };
    mcpCapabilities?: {
      http?: boolean;
      sse?: boolean;
    };
    _meta?: Record<string, unknown>;
  };
  authMethods?: AcpAuthMethod[];
}

interface AcpConfigOption {
  id: string;
  category?: string;
  name?: string;
  currentValue?: string;
  options?: Array<{ value: string; name?: string }>;
}

interface AcpSessionSetupResult {
  sessionId?: string;
  configOptions?: AcpConfigOption[];
  modes?: {
    currentModeId?: string;
    availableModes?: Array<{ id: string; name?: string }>;
  };
  models?: {
    currentModelId?: string;
    availableModels?: Array<{ modelId?: string; id?: string; name?: string }>;
  };
}

interface AcpPermissionOption {
  optionId?: string;
  id?: string;
  name?: string;
  label?: string;
  kind?: string;
}

interface PendingPermission {
  rpcId: string | number;
  options: AcpPermissionOption[];
}

interface PendingRpcRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_RPC_TIMEOUT_MS = 30_000;
const PROMPT_RPC_TIMEOUT_MS = 24 * 60 * 60 * 1000;

class AcpRpcClient {
  private nextId = 1;
  private readonly pending = new Map<string | number, PendingRpcRequest>();
  private notificationHandler:
    | ((method: string, params: unknown) => void)
    | null = null;
  private requestHandler:
    | ((id: string | number, method: string, params: unknown) => void)
    | null = null;
  private closeHandler:
    | ((info: { code: number | null; stderr?: string }) => void)
    | null = null;
  private readonly unsubs: Array<() => void> = [];
  private closed = false;

  constructor(readonly transport: AcpTransport) {
    this.unsubs.push(
      transport.onMessage((msg) => this.handleMessage(msg)),
      transport.onError((err) => this.handleTransportError(err)),
      transport.onClose((info) => this.handleTransportClose(info)),
    );
  }

  onNotification(handler: (method: string, params: unknown) => void): void {
    this.notificationHandler = handler;
  }

  onServerRequest(
    handler: (id: string | number, method: string, params: unknown) => void,
  ): void {
    this.requestHandler = handler;
  }

  onClose(
    handler: (info: { code: number | null; stderr?: string }) => void,
  ): void {
    this.closeHandler = handler;
  }

  private handleMessage(msg: JsonRpcMessage): void {
    if (typeof msg.method === "string") {
      if (msg.id !== undefined && msg.id !== null) {
        this.requestHandler?.(msg.id, msg.method, msg.params);
      } else {
        this.notificationHandler?.(msg.method, msg.params);
      }
      return;
    }

    if (msg.id !== undefined && msg.id !== null) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(
          new AcpRpcError(msg.error.code, msg.error.message, msg.error.data),
        );
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  private handleTransportError(_err: Error): void {
    // Non-fatal framing errors do not kill active pending RPCs unless the transport closes.
  }

  private handleTransportClose(info: {
    code: number | null;
    stderr?: string;
  }): void {
    if (this.closed) return;
    this.closed = true;
    const detail = info.stderr ? `: ${info.stderr.slice(-400)}` : "";
    const err = new Error(
      `ACP transport closed (code=${String(info.code)})${detail}`,
    );
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
    this.closeHandler?.(info);
  }

  request<T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        new Error(`ACP client is closed; cannot invoke ${method}`),
      );
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const entry: PendingRpcRequest = {
        resolve: resolve as (v: unknown) => void,
        reject,
      };
      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        entry.timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          reject(
            new Error(`ACP request "${method}" timed out after ${timeoutMs}ms`),
          );
        }, timeoutMs);
      }
      // Register BEFORE transport.send so sync-response transports (HTTP/Desktop) resolve cleanly.
      this.pending.set(id, entry);

      void this.transport
        .send({ jsonrpc: "2.0", id, method, params })
        .catch((err) => {
          if (!this.pending.delete(id)) return;
          if (entry.timer) clearTimeout(entry.timer);
          reject(err);
        });
    });
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.closed) return;
    await this.transport.send({ jsonrpc: "2.0", method, params });
  }

  async respond(id: string | number, result: unknown): Promise<void> {
    if (this.closed) return;
    await this.transport.send({ jsonrpc: "2.0", id, result });
  }

  async respondError(
    id: string | number,
    code: number,
    message: string,
  ): Promise<void> {
    if (this.closed) return;
    await this.transport.send({
      jsonrpc: "2.0",
      id,
      error: { code, message },
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(new Error("ACP client closed"));
    }
    this.pending.clear();
    for (const unsub of this.unsubs) unsub();
    this.unsubs.length = 0;
    await this.transport.close();
  }
}

export interface AcpPresetCommand {
  command: string;
  args: readonly string[];
  apiKeyEnvVar?: string;
  nativeMidTurnSteer?: boolean;
}

const KNOWN_ACP_PRESETS: Record<string, AcpPresetCommand> = {
  antigravity: {
    command: "agy",
    args: ["acp", "--process-per-session"],
    apiKeyEnvVar: "GEMINI_API_KEY",
    nativeMidTurnSteer: true,
  },
  agy: {
    command: "agy",
    args: ["acp", "--process-per-session"],
    apiKeyEnvVar: "GEMINI_API_KEY",
    nativeMidTurnSteer: true,
  },
  gemini: {
    command: "gemini",
    args: ["--acp"],
    apiKeyEnvVar: "GEMINI_API_KEY",
    nativeMidTurnSteer: false,
  },
  "gemini-cli": {
    command: "gemini",
    args: ["--acp"],
    apiKeyEnvVar: "GEMINI_API_KEY",
    nativeMidTurnSteer: false,
  },
  opencode: {
    command: "opencode",
    args: ["acp"],
    nativeMidTurnSteer: true,
  },
  goose: {
    command: "goose",
    args: ["acp"],
    nativeMidTurnSteer: false,
  },
  cursor: {
    command: "agent",
    args: ["acp"],
    apiKeyEnvVar: "CURSOR_API_KEY",
    nativeMidTurnSteer: false,
  },
  "cursor-cli": {
    command: "agent",
    args: ["acp"],
    apiKeyEnvVar: "CURSOR_API_KEY",
    nativeMidTurnSteer: false,
  },
  droid: {
    command: "droid",
    args: ["exec", "--output-format", "acp"],
    apiKeyEnvVar: "FACTORY_API_KEY",
    nativeMidTurnSteer: false,
  },
  "factory-droid": {
    command: "droid",
    args: ["exec", "--output-format", "acp"],
    apiKeyEnvVar: "FACTORY_API_KEY",
    nativeMidTurnSteer: false,
  },
  hermes: {
    command: "hermes",
    args: ["acp"],
    nativeMidTurnSteer: false,
  },
  openclaw: {
    command: "openclaw",
    args: ["acp"],
    nativeMidTurnSteer: false,
  },
  claude: {
    command: "npx",
    args: ["-y", "@agentclientprotocol/claude-agent-acp"],
    apiKeyEnvVar: "ANTHROPIC_API_KEY",
    nativeMidTurnSteer: false,
  },
  "claude-code": {
    command: "npx",
    args: ["-y", "@agentclientprotocol/claude-agent-acp"],
    apiKeyEnvVar: "ANTHROPIC_API_KEY",
    nativeMidTurnSteer: false,
  },
  codex: {
    command: "npx",
    args: ["-y", "@agentclientprotocol/codex-acp"],
    apiKeyEnvVar: "OPENAI_API_KEY",
    nativeMidTurnSteer: false,
  },
  pi: {
    command: "npx",
    args: ["-y", "pi-acp"],
    nativeMidTurnSteer: false,
  },
};

export function resolveAcpCommand(
  ctx: DriverConnectionContext,
): AcpPresetCommand {
  const cfg = ctx.commandConfig;
  const key = (cfg?.manifestId ?? ctx.slug).toLowerCase();
  const preset = KNOWN_ACP_PRESETS[key];

  if (cfg?.command && cfg.command !== "$DETECTED") {
    return {
      command: cfg.command,
      args: cfg.args ?? [],
      apiKeyEnvVar: preset?.apiKeyEnvVar,
      nativeMidTurnSteer: preset?.nativeMidTurnSteer,
    };
  }
  if (cfg?.acpAdapterPackage) {
    return {
      command: "npx",
      args: ["-y", cfg.acpAdapterPackage, ...(cfg.args ?? [])],
      apiKeyEnvVar: preset?.apiKeyEnvVar,
      nativeMidTurnSteer: preset?.nativeMidTurnSteer,
    };
  }
  if (preset) {
    return {
      ...preset,
      args: cfg?.args && cfg.args.length > 0 ? cfg.args : preset.args,
    };
  }
  throw new Error(
    `ACP driver "${ctx.slug}" requires commandConfig.command, commandConfig.acpAdapterPackage, or a known manifestId.`,
  );
}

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

  const supportsHttpMcp =
    init.agentCapabilities?.mcpCapabilities?.http === true ||
    ctx.executionLocality === "remote_http" ||
    ctx.executionLocality === "desktop_bridge";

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

  // Stdio-only local MCP CLI: inject bundled bun stdio-to-Streamable-HTTP bridge.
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

function preferredModesForPermission(
  mode: DriverStartInput["permissionMode"],
): readonly string[] {
  switch (mode) {
    case "read_only":
      return ["plan", "ask", "read-only", "default"];
    case "worktree_auto":
      return ["accept-edits", "auto_edit", "acceptEdits", "code", "default"];
    case "full_auto_sandbox":
      return ["auto", "yolo", "bypassPermissions", "accept-edits", "default"];
    case "ask_always":
      return ["default", "ask"];
  }
}

function pickFirstMatchingValue(
  preferred: readonly string[],
  available: readonly string[],
): string | undefined {
  const lowerMap = new Map(available.map((v) => [v.toLowerCase(), v]));
  for (const candidate of preferred) {
    const exact = lowerMap.get(candidate.toLowerCase());
    if (exact) return exact;
  }
  return undefined;
}

function extractAutoReview(meta: unknown): boolean | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  const ag = (meta as Record<string, unknown>).antigravity;
  if (!ag || typeof ag !== "object") return undefined;
  const ar = (ag as Record<string, unknown>).autoReview;
  if (typeof ar === "boolean") return ar;
  if (ar && typeof ar === "object") {
    const rec = ar as Record<string, unknown>;
    if (typeof rec.autoApproved === "boolean") return rec.autoApproved;
    if (typeof rec.approved === "boolean") return rec.approved;
    const decision = String(
      rec.decision ?? rec.outcome ?? rec.status ?? "",
    ).toLowerCase();
    if (
      decision === "approve" ||
      decision === "approved" ||
      decision === "auto_approved" ||
      decision === "allow"
    ) {
      return true;
    }
    if (
      decision === "escalate" ||
      decision === "deny" ||
      decision === "rejected"
    ) {
      return false;
    }
  }
  return undefined;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!content || typeof content !== "object") return "";
  if (Array.isArray(content)) {
    return content.map(extractTextFromContent).filter(Boolean).join("");
  }
  const rec = content as Record<string, unknown>;
  if (rec.type === "text" && typeof rec.text === "string") return rec.text;
  if (rec.type === "content" && rec.content) {
    return extractTextFromContent(rec.content);
  }
  if (typeof rec.text === "string") return rec.text;
  return "";
}

function extractDiffFromContent(
  content: unknown,
):
  | { path: string; oldText?: string; newText?: string; unified?: string }
  | undefined {
  const items = Array.isArray(content) ? content : content ? [content] : [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.type === "diff" && typeof rec.path === "string") {
      return {
        path: rec.path,
        ...(typeof rec.oldText === "string" ? { oldText: rec.oldText } : {}),
        ...(typeof rec.newText === "string" ? { newText: rec.newText } : {}),
        ...(typeof rec.unified === "string" ? { unified: rec.unified } : {}),
      };
    }
  }
  return undefined;
}

function mapToolKindToPermissionKind(
  kind: string | undefined,
  meta: unknown,
): "command" | "edit" | "network" | "mcp" | "other" {
  if (meta && typeof meta === "object") {
    const geminiMeta = (meta as Record<string, unknown>)["gemini-cli"];
    if (
      geminiMeta &&
      typeof geminiMeta === "object" &&
      "mcp" in (geminiMeta as Record<string, unknown>)
    ) {
      return "mcp";
    }
  }
  switch ((kind ?? "").toLowerCase()) {
    case "execute":
    case "command":
    case "bash":
    case "terminal":
      return "command";
    case "edit":
    case "write":
    case "delete":
    case "move":
      return "edit";
    case "fetch":
    case "network":
    case "http":
      return "network";
    case "mcp":
      return "mcp";
    default:
      return "other";
  }
}

function mapPermissionOptionKind(
  kind: string | undefined,
): "allow_once" | "allow_always" | "deny" {
  switch ((kind ?? "").toLowerCase()) {
    case "allow_always":
      return "allow_always";
    case "allow_once":
      return "allow_once";
    default:
      return "deny";
  }
}

function normalizeAcpUpdate(
  update: Record<string, unknown>,
  ts: number,
): BgAgentEvent[] {
  const variant = String(update.sessionUpdate ?? update.type ?? "");
  switch (variant) {
    case "agent_message_chunk": {
      const delta = extractTextFromContent(update.content ?? update.text);
      return delta
        ? [{ type: "text.delta", channel: "output", delta, ts }]
        : [];
    }
    case "agent_thought_chunk": {
      const delta = extractTextFromContent(update.content ?? update.text);
      return delta
        ? [{ type: "text.delta", channel: "thought", delta, ts }]
        : [];
    }
    case "tool_call":
    case "tool_call_update": {
      const callId = String(update.toolCallId ?? update.id ?? "tool");
      const name = String(update.name ?? update.title ?? "tool");
      const kind = typeof update.kind === "string" ? update.kind : undefined;
      const rawStatus = String(update.status ?? "").toLowerCase();
      let phase: "started" | "updated" | "completed" | "failed";
      if (rawStatus === "completed" || rawStatus === "done") {
        phase = "completed";
      } else if (rawStatus === "failed" || rawStatus === "error") {
        phase = "failed";
      } else if (variant === "tool_call" || rawStatus === "pending") {
        phase = "started";
      } else {
        phase = "updated";
      }

      const diff = extractDiffFromContent(update.content);
      const output =
        extractTextFromContent(update.content) ||
        (typeof update.rawOutput === "string"
          ? update.rawOutput
          : update.rawOutput !== undefined
            ? JSON.stringify(update.rawOutput)
            : undefined);
      const autoReviewed = extractAutoReview(update._meta);

      return [
        {
          type: "tool.activity",
          callId,
          name,
          ...(kind ? { kind } : {}),
          phase,
          ...(update.rawInput !== undefined ? { input: update.rawInput } : {}),
          ...(output ? { output } : {}),
          ...(diff ? { diff } : {}),
          ...(autoReviewed !== undefined ? { autoReviewed } : {}),
          ts,
        },
      ];
    }
    case "plan": {
      const rawSteps = Array.isArray(update.entries)
        ? update.entries
        : Array.isArray(update.steps)
          ? update.steps
          : [];
      const steps = rawSteps.map((s, idx) => {
        const rec = (s && typeof s === "object" ? s : {}) as Record<
          string,
          unknown
        >;
        const rawSt = String(rec.status ?? "pending").toLowerCase();
        const status: "pending" | "in_progress" | "completed" | "failed" =
          rawSt === "in_progress" || rawSt === "running"
            ? "in_progress"
            : rawSt === "completed" || rawSt === "done"
              ? "completed"
              : rawSt === "failed" || rawSt === "error"
                ? "failed"
                : "pending";
        return {
          id: String(rec.id ?? `step_${idx + 1}`),
          title: String(rec.content ?? rec.title ?? ""),
          status,
        };
      });
      return [{ type: "plan.updated", steps, ts }];
    }
    case "usage_update": {
      const usageObj = (
        update.usage && typeof update.usage === "object" ? update.usage : update
      ) as Record<string, unknown>;
      const num = (v: unknown): number | undefined =>
        typeof v === "number" && Number.isFinite(v) ? v : undefined;
      const costObj = update.cost as Record<string, unknown> | undefined;
      const rawCostUsd =
        num(costObj?.amount) ?? num(usageObj.costUsd) ?? num(usageObj.cost_usd);
      const costUsdMicros =
        num(usageObj.costUsdMicros) ??
        (rawCostUsd !== undefined
          ? Math.round(rawCostUsd * 1_000_000)
          : undefined);

      return [
        {
          type: "usage",
          inputTokens: num(usageObj.inputTokens ?? usageObj.input_tokens),
          outputTokens: num(usageObj.outputTokens ?? usageObj.output_tokens),
          cachedTokens: num(
            usageObj.cachedTokens ??
              usageObj.cached_tokens ??
              usageObj.cacheReadTokens,
          ),
          reasoningTokens: num(
            usageObj.reasoningTokens ??
              usageObj.thinkingTokens ??
              usageObj.thinking_tokens,
          ),
          ...(costUsdMicros !== undefined ? { costUsdMicros } : {}),
          contextWindow: num(
            usageObj.contextWindow ?? usageObj.context_window ?? update.size,
          ),
          ...(typeof update.model === "string" ? { model: update.model } : {}),
          ts,
        },
      ];
    }
    case "state_update": {
      const st = String(update.state ?? "").toLowerCase();
      if (st === "waiting_permission") {
        return [{ type: "status", status: "waiting_permission", ts }];
      }
      if (st === "waiting_input") {
        return [{ type: "status", status: "waiting_input", ts }];
      }
      return [];
    }
    default:
      return [];
  }
}

interface ActiveAcpSession {
  connectionId: string;
  externalSessionId: string;
  externalRunId: string;
  client: AcpRpcClient;
  initResult: AcpInitializeResult;
  nativeMidTurnSteer: boolean;
  onEvent: (e: BgAgentEvent) => void;
  pendingPermissions: Map<string, PendingPermission>;
  replayingHistory: boolean;
  turnActive: boolean;
  turnGeneration: number;
  steerCancelGeneration: number | null;
  terminalEmitted: boolean;
  activeSignal?: AbortSignal;
  abortCleanup?: () => void;
}

function createAbortError(message = "Background agent run aborted."): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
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
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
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
          `sandbox executionLocality requires commandConfig.sandboxContainerId.`,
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
      if (!params || typeof params !== "object") return;
      const rec = params as Record<string, unknown>;
      const update =
        rec.update && typeof rec.update === "object"
          ? (rec.update as Record<string, unknown>)
          : rec;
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
      const rec = (
        params && typeof params === "object" ? params : {}
      ) as Record<string, unknown>;
      const toolCall = (
        rec.toolCall && typeof rec.toolCall === "object" ? rec.toolCall : {}
      ) as Record<string, unknown>;
      const rawOptions = Array.isArray(rec.options)
        ? (rec.options as AcpPermissionOption[])
        : [];
      const requestId = `acp_perm_${String(rpcId)}`;
      session.pendingPermissions.set(requestId, {
        rpcId,
        options: rawOptions,
      });

      const rawInput = toolCall.rawInput;
      const inputRec =
        rawInput && typeof rawInput === "object"
          ? (rawInput as Record<string, unknown>)
          : undefined;
      const command =
        typeof inputRec?.command === "string"
          ? inputRec.command
          : typeof inputRec?.cmd === "string"
            ? inputRec.cmd
            : undefined;
      const locations = Array.isArray(toolCall.locations)
        ? (toolCall.locations as Array<Record<string, unknown>>)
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

    const onStartupAbort = () => {
      if (newlyCreatedClient) {
        void newlyCreatedClient.close().catch(() => {});
      }
    };
    input.signal.addEventListener("abort", onStartupAbort, { once: true });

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

      input.signal.removeEventListener("abort", onStartupAbort);
      if (input.signal.aborted) {
        throw createAbortError();
      }

      const activeSession = session;
      activeSession.activeSignal = input.signal;

      // Wire per-run AbortSignal cleanly so aborts send session/cancel and clean listeners.
      activeSession.abortCleanup?.();
      const onAbort = () => {
        void this.cancelRun(ctx, {
          externalSessionId: activeSession.externalSessionId,
          externalRunId: activeSession.externalRunId,
        });
      };
      input.signal.addEventListener("abort", onAbort, { once: true });
      activeSession.abortCleanup = () => {
        input.signal.removeEventListener("abort", onAbort);
      };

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
      input.signal.removeEventListener("abort", onStartupAbort);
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
