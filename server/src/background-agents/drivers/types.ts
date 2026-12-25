/**
 * Canonical BackgroundAgentDriver & BgAgentEvent contract shared byte-for-byte
 * across all parallel driver worktrees (Slices 3, 4, and 5) so branches merge cleanly.
 */

export const BACKGROUND_AGENT_DRIVERS = [
  "acp_stdio",
  "desktop_acp",
  "acp_remote",
  "a2a_http",
  "hermes_gateway",
  "openclaw_gateway",
  "http_async",
  "cli_jsonl",
  "codex_app_server",
  "claude_native",
  "pi_rpc",
] as const;

export type BackgroundAgentDriverId = (typeof BACKGROUND_AGENT_DRIVERS)[number];

export type ExecutionLocality =
  | "local_host"
  | "desktop_bridge"
  | "sandbox"
  | "remote_http";

export type AuthMode =
  | "consumer_oauth"
  | "api_key"
  | "enterprise_cloud"
  | "service_token"
  | "none";

export type RunStatus =
  | "queued"
  | "dispatching"
  | "running"
  | "waiting_input"
  | "waiting_permission"
  | "completed"
  | "failed"
  | "cancelled"
  | "timed_out"
  | "budget_exceeded";

export interface DriverCapabilities {
  streaming: boolean;
  nativeMidTurnSteer: boolean;
  sessionResume: boolean;
  sessionFork: boolean;
  gitWorktree: boolean;
  interactivePermissions: boolean;
  structuredDiffs: boolean;
  mcpInjection: boolean;
  httpPushHooks: boolean;
  pushWebhooks: boolean;
  costTelemetry: "exact" | "tokens_only" | "none";
  resumableWatchCursor: boolean;
  modes?: readonly string[];
  models?: readonly { id: string; label: string; efforts?: string[] }[];
}

export interface DriverCommandConfig {
  command?: string;
  args?: readonly string[];
  allowedWorkspaces?: readonly string[];
  defaultWorkspace?: string;
  worktreeEnabled?: boolean;
  envAllowlist?: readonly string[];
  acpAdapterPackage?: string;
  manifestId?: string;
  sandboxContainerId?: string;
}

export interface DriverRemoteConfig {
  profile?: string;
  agentId?: string;
  sessionKeyPrefix?: string;
  transportMode?:
    | "ws"
    | "http_responses"
    | "hooks_agent"
    | "sse"
    | "streamable_http"
    | "a2a";
  modelOverride?: string;
  permissionMode?: string;
  a2aVersion?: "1.0" | "0.3" | "auto";
  allowTokenOnlyPush?: boolean;
  httpFallbackOnly?: boolean;
  customHeaders?: Record<string, string>;
  endpoints?: object;
}

export interface DriverConnectionContext {
  connectionId: string;
  slug: string;
  name: string;
  driver: BackgroundAgentDriverId;
  executionLocality: ExecutionLocality;
  authMode: AuthMode;
  endpointUrl?: string | null;
  commandConfig?: DriverCommandConfig | null;
  remoteConfig?: DriverRemoteConfig | null;
  /** Decrypted secrets passed strictly in-memory by the runtime; never log or persist. */
  secrets?: {
    outboundToken?: string | null;
    webhookSecret?: string | null;
    devicePrivateKeyPem?: string | null;
    deviceToken?: string | null;
    deviceId?: string | null;
  };
  /** Optional SSRF-hardened fetch function injected by runtime/tests. */
  fetchFn?: typeof fetch;
  /** Optional SSRF-hardened WebSocket factory injected by runtime/tests. */
  createWebSocket?: (
    url: string,
    headers?: Record<string, string>,
  ) => WebSocket | Promise<WebSocket>;
  /** Optional desktop outbox enqueue bridge for desktop_acp locality. */
  desktopBridge?: {
    enqueueCommand: (input: {
      connectionId: string;
      sessionId?: string | null;
      runId?: string | null;
      op: string;
      payload: Record<string, unknown>;
      expiresAt: Date;
    }) => Promise<{ commandId: string }>;
    awaitCommandResult: (
      commandId: string,
      signal?: AbortSignal,
    ) => Promise<{ ok: boolean; result?: unknown; error?: string }>;
  };
}

export interface DriverProbeResult {
  ok: boolean;
  status: "online" | "needs_auth" | "pending_pairing" | "offline" | "error";
  latencyMs?: number;
  version?: string;
  binaryPath?: string;
  capabilities: DriverCapabilities;
  authInstructions?: string;
  pairingRequestId?: string;
  mcpCallbackVerified?: boolean;
  error?: string;
}

export interface DriverStartInput {
  sessionId: string;
  runId: string;
  idempotencyKey: string;
  bot?: { id: string; name: string };
  externalSessionId?: string;
  forkFromExternalSessionId?: string;
  prompt: string;
  instructions?: string;
  cwd?: string;
  model?: string;
  effort?: string;
  permissionMode:
    | "worktree_auto"
    | "ask_always"
    | "read_only"
    | "full_auto_sandbox";
  maxBudgetUsd?: number;
  attachments?: readonly {
    id: string;
    name: string;
    mimeType: string;
    localPath?: string;
    url?: string;
  }[];
  callbacks: {
    mcpSessionUrl: string;
    webhookUrl: string;
    claudeHookBaseUrl: string;
    ephemeralToken: string;
    runAssertion: string;
  };
  signal: AbortSignal;
}

export interface DriverRunHandle {
  externalSessionId: string;
  externalRunId: string;
  watchCursor?: string;
  attachRequired: boolean;
}

export interface PermissionReply {
  decision: "allow_once" | "allow_session" | "allow_always" | "deny" | "cancel";
  optionId?: string;
  updatedInput?: unknown;
  policyAmendment?: unknown;
  note?: string;
}

export type BgAgentEvent =
  | {
      type: "session.bound";
      externalSessionId: string;
      externalRunId: string;
      model?: string;
      sessionFilePath?: string;
      ts: number;
    }
  | {
      type: "status";
      status:
        | "running"
        | "waiting_permission"
        | "waiting_input"
        | "completed"
        | "failed"
        | "cancelled";
      label?: string;
      ts: number;
    }
  | {
      type: "text.delta";
      channel: "output" | "thought";
      delta: string;
      ts: number;
    }
  | {
      type: "tool.activity";
      callId: string;
      name: string;
      kind?: string;
      phase: "started" | "updated" | "completed" | "failed";
      input?: unknown;
      output?: string;
      diff?: {
        path: string;
        oldText?: string;
        newText?: string;
        unified?: string;
      };
      autoReviewed?: boolean;
      ts: number;
    }
  | {
      type: "plan.updated";
      steps: Array<{
        id: string;
        title: string;
        status: "pending" | "in_progress" | "completed" | "failed";
      }>;
      ts: number;
    }
  | {
      type: "permission.requested";
      requestId: string;
      toolName: string;
      kind: "command" | "edit" | "network" | "mcp" | "other";
      title: string;
      command?: string;
      filePath?: string;
      diff?: string;
      rawInput?: unknown;
      options: Array<{
        id: string;
        label: string;
        kind: "allow_once" | "allow_always" | "deny";
      }>;
      ts: number;
    }
  | {
      type: "input.requested";
      requestId: string;
      prompt: string;
      choices?: string[];
      inputKind: "question" | "select" | "confirm" | "text" | "auth";
      ts: number;
    }
  | {
      type: "artifact";
      kind: "pr" | "commit" | "diff" | "file" | "url";
      title: string;
      uri?: string;
      meta?: Record<string, unknown>;
      ts: number;
    }
  | {
      type: "usage";
      inputTokens?: number;
      outputTokens?: number;
      cachedTokens?: number;
      reasoningTokens?: number;
      costUsdMicros?: number;
      contextWindow?: number;
      model?: string;
      ts: number;
    }
  | { type: "cursor"; cursor: string; ts: number }
  | {
      type: "run.terminal";
      outcome: "completed" | "failed" | "cancelled";
      summary?: string;
      error?: string;
      exitCode?: number;
      structuredOutput?: unknown;
      ts: number;
    };

export interface BackgroundAgentDriver {
  readonly id: BackgroundAgentDriverId;
  probe(ctx: DriverConnectionContext): Promise<DriverProbeResult>;
  startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle>;
  reattachWatch?(
    ctx: DriverConnectionContext,
    ref: {
      sessionId: string;
      runId: string;
      externalSessionId: string;
      externalRunId: string;
      cursor?: string;
    },
    onEvent: (e: BgAgentEvent) => void,
    signal: AbortSignal,
  ): Promise<void>;
  steerRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    instruction: string,
    mode?: "auto" | "steer" | "follow_up",
  ): Promise<void>;
  resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void>;
  respondInput?(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    answer: string,
  ): Promise<void>;
  cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void>;
  ingestWebhook?(
    rawBody: string,
    headers: Record<string, string>,
  ): Promise<BgAgentEvent[]>;
  disposeConnection?(connectionId: string): Promise<void>;
}
