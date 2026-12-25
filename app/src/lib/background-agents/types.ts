/**
 * Frontend domain types for SupaBots Background Agents.
 *
 * Mirrors §3, §4, §5, and §7 of `background-agents-plan.md` and Slice 1's API DTOs while staying
 * strictly self-contained inside `app/` so UI builds independently of backend rollout timing.
 */

export const BACKGROUND_AGENT_DRIVERS = [
  "acp_stdio",
  "desktop_acp",
  "acp_remote",
  "a2a_http",
  "http_async",
  "cli_jsonl",
  "hermes_gateway",
  "openclaw_gateway",
  "codex_app_server",
  "claude_native",
  "pi_rpc",
] as const;

export type BackgroundAgentDriverId = (typeof BACKGROUND_AGENT_DRIVERS)[number];

export const EXECUTION_LOCALITIES = [
  "local_host",
  "desktop_bridge",
  "sandbox",
  "remote_http",
] as const;

export type ExecutionLocality = (typeof EXECUTION_LOCALITIES)[number];

export type ManifestLocality = ExecutionLocality | "hybrid";

export const AUTH_MODES = [
  "consumer_oauth",
  "api_key",
  "enterprise_cloud",
  "service_token",
  "none",
] as const;

export type AuthMode = (typeof AUTH_MODES)[number];

export const BACKGROUND_AGENT_STATUSES = [
  "online",
  "busy",
  "needs_auth",
  "pending_pairing",
  "offline",
  "paused",
  "error",
] as const;

export type BackgroundAgentStatus = (typeof BACKGROUND_AGENT_STATUSES)[number];

export const SESSION_STATUSES = [
  "active",
  "running",
  "waiting_permission",
  "waiting_bot",
  "waiting_human",
  "completed",
  "failed",
  "cancelled",
] as const;

export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const RUN_STATUSES = [
  "queued",
  "dispatching",
  "running",
  "waiting_input",
  "waiting_permission",
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "budget_exceeded",
] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

export type PermissionMode =
  | "worktree_auto"
  | "ask_always"
  | "read_only"
  | "full_auto_sandbox";

export type CallbackMode = "wake_bot" | "notify_only" | "action_card_only";

export type BotGrantPolicy = "auto" | "ask";

export interface DriverModelOption {
  id: string;
  label: string;
  efforts?: string[];
}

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
  modes?: string[];
  models?: DriverModelOption[];
}

export interface DriverProbeResult {
  ok: boolean;
  status: "online" | "needs_auth" | "pending_pairing" | "offline" | "error";
  latencyMs?: number;
  version?: string;
  binaryPath?: string;
  capabilities?: Partial<DriverCapabilities>;
  authInstructions?: string;
  pairingRequestId?: string;
  mcpCallbackVerified?: boolean;
  message?: string;
  error?: string;
}

export interface BackgroundAgentCommandConfig {
  command?: string;
  args?: string[];
  allowedWorkspaces?: string[];
  defaultWorkspace?: string;
  worktreeEnabled?: boolean;
  envAllowlist?: string[];
}

export interface BackgroundAgentRemoteConfig {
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
  permissionMode?: PermissionMode;
  a2aVersion?: "1.0" | "0.3" | "auto";
  allowTokenOnlyPush?: boolean;
  httpFallbackOnly?: boolean;
  customHeaders?: Record<string, string>;
  endpoints?: Record<string, unknown>;
}

export interface BackgroundAgentLimitsConfig {
  maxConcurrentRuns: number;
  defaultTimeoutSec: number;
  maxRunCostUsd: number;
  maxDailyCostUsd: number;
  maxWakeupsPerSession: number;
  maxCallbacksPerMinute: number;
  maxDepth: number;
}

export interface BackgroundAgent {
  id: string;
  ownerUserId: string | null;
  visibility: "public" | "private";
  defaultBotId: string | null;
  manifestId: string | null;
  name: string;
  slug: string;
  description: string;
  driver: BackgroundAgentDriverId;
  executionLocality: ExecutionLocality;
  authMode: AuthMode;
  hostId: string | null;
  endpointUrl: string | null;
  commandConfig: BackgroundAgentCommandConfig | null;
  remoteConfig: BackgroundAgentRemoteConfig | null;
  capabilities: Partial<DriverCapabilities>;
  limitsConfig: BackgroundAgentLimitsConfig;
  hasOutboundCredential: boolean;
  hasWebhookSecret: boolean;
  hasDeviceCredential: boolean;
  hasCallbackToken: boolean;
  callbackTokenIssuedAt: string | null;
  allowProactiveNotify: boolean;
  status: BackgroundAgentStatus;
  lastHeartbeatAt: string | null;
  lastProbeAt: string | null;
  lastError: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  /** Optional UI projection fields populated by list/session joins when available. */
  mark?: string | null;
  activeRuns?: number;
  grantedBotIds?: string[];
  liveRun?: {
    sessionId: string;
    label: string;
    tone: "accent" | "warning" | "danger";
  } | null;
}

export interface BackgroundAgentBotGrant {
  backgroundAgentId: string;
  botId: string;
  grantedBy: string | null;
  grantedAs: "admin" | "owner" | null;
  grantedAt: string;
  policy?: BotGrantPolicy;
}

export interface AcpDistribution {
  npx?: {
    package: string;
    args?: string[];
    env?: Record<string, string>;
  };
  uvx?: {
    package: string;
    args?: string[];
    env?: Record<string, string>;
  };
  binary?: Record<
    string,
    {
      archive: string;
      cmd: string;
      args?: string[];
      sha256?: string;
      env?: Record<string, string>;
    }
  >;
}

export interface BackgroundAgentManifest {
  $schema?: string;
  schemaVersion: 1;
  id: string;
  name: string;
  version: string;
  description: string;
  maintainer: "first-party" | "partnership" | "community";
  category: "coding" | "research" | "ops" | "browser" | "general";
  locality: ManifestLocality;
  driver: BackgroundAgentDriverId;
  nativeUpgradeDriver?: BackgroundAgentDriverId;
  mark: string | null;
  website?: string;
  repository?: string;
  license?: string;
  supportedAuthModes: AuthMode[];
  tosPolicy: {
    allowConsumerOAuthInTeam: boolean;
    notice?: string;
  };
  distribution?: AcpDistribution;
  local?: {
    detect: {
      binaries: string[];
      fallbackPaths?: string[];
      versionArgs: string[];
      versionRegex?: string;
      authCheck?: {
        commandArgs?: string[];
        okExitCodes?: number[];
        okStdoutRegex?: string;
        envVarsAny?: string[];
        configFilesAny?: string[];
        loginHint: string;
      };
      installHints?: {
        brew?: string;
        npm?: string;
        uvx?: string;
        curl?: string;
        docsUrl?: string;
      };
    };
    spawn: {
      command: string;
      args: string[];
      cancelSignal?: "acp_cancel" | "SIGINT" | "SIGTERM";
      envAllowlist: string[];
    };
    worktree?: {
      supported: boolean;
      defaultEnabled?: boolean;
    };
  };
  remote?: {
    defaultBaseUrl: string | null;
    auth: {
      type:
        | "none"
        | "bearer"
        | "api_key_header"
        | "ed25519_pairing"
        | "oauth2"
        | "standard_webhook";
      headerName?: string;
      prefix?: string;
      docsUrl?: string;
    };
    callbackSnippetTemplate?: {
      language: "yaml" | "json" | "bash";
      title: string;
      template: string;
    };
  };
  capabilities?: Partial<DriverCapabilities>;
}

export interface DetectedLocalAgent {
  id: string;
  manifestId: string;
  name: string;
  driver: BackgroundAgentDriverId;
  nativeUpgradeDriver?: BackgroundAgentDriverId;
  mark: string | null;
  binaryPath: string;
  command: string;
  args: string[];
  version: string | null;
  authStatus: "ready" | "needs_auth" | "unknown";
  authSource?: "cli_status" | "env_var" | "config_file" | "none";
  authHint: string;
  loginCommand?: string;
  alreadyEnabled: boolean;
  registeredAgentId?: string | null;
  worktreeSupported?: boolean;
}

export interface DiffFileStat {
  path: string;
  insertions: number;
  deletions: number;
}

export interface DiffSummary {
  filesChanged: number;
  insertions: number;
  deletions: number;
  commits?: number | string[];
  dirty?: boolean;
  prUrl?: string | null;
  files?: DiffFileStat[];
  patchPreview?: string | null;
}

export interface SessionStepEntry {
  id: string;
  timestamp: string;
  text: string;
  status: "completed" | "in_progress" | "failed" | "steered";
}

export interface SessionCallbackEntry {
  id: string;
  timestamp: string;
  channel: "mcp" | "claude_hook" | "webhook" | "sse" | "ws" | "acp";
  summary: string;
}

export interface PendingDecisionOption {
  id: string;
  label: string;
  kind: "allow_once" | "allow_session" | "allow_always" | "deny" | "choice";
}

export interface PendingSessionDecision {
  requestId: string;
  kind: "permission" | "exec_approval" | "ask_bot";
  badgeLabel: string;
  tone: "warning" | "danger";
  description: string;
  commandOrDetail?: string;
  diffPreview?: string;
  expiresAt?: string | null;
  options: PendingDecisionOption[];
  callbackCount?: number;
}

export interface BackgroundAgentSession {
  id: string;
  backgroundAgentId: string;
  backgroundAgentName: string;
  backgroundAgentMark?: string | null;
  driver: BackgroundAgentDriverId;
  botId: string;
  botName: string;
  originChannelId: string | null;
  originThreadId: string;
  title: string;
  subtitle?: string | null;
  status: SessionStatus;
  runStatus?: RunStatus;
  worktreeBranch: string | null;
  workspacePath: string | null;
  permissionMode: PermissionMode;
  callbackMode: CallbackMode;
  wakeupCount: number;
  maxWakeups?: number;
  handoffDepth: number;
  totalCostUsdMicros: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  diffSummary: DiffSummary | null;
  actionCardId: string | null;
  pendingDecision?: PendingSessionDecision | null;
  steps?: SessionStepEntry[];
  callbackLog?: SessionCallbackEntry[];
  startedAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface BackgroundAgentTimelineMessage {
  id: string;
  sessionId: string;
  runId: string | null;
  seq: number;
  direction: "bot_to_agent" | "agent_to_bot" | "human_to_agent" | "system";
  kind: string;
  contentText: string;
  payload?: Record<string, unknown>;
  createdAt: string;
}

export interface BackgroundAgentRun {
  id: string;
  sessionId: string;
  backgroundAgentId: string;
  runNumber: number;
  externalRunId: string | null;
  watchCursor: string | null;
  status: RunStatus;
  modelUsed: string | null;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  costUsdMicros: number;
  budgetLimitUsdMicros: number | null;
  resultSummary: string | null;
  error: string | null;
  startedAt: string | null;
  heartbeatAt: string | null;
  finishedAt: string | null;
  timeoutAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface BackgroundAgentSessionDetail {
  session: BackgroundAgentSession;
  runs?: BackgroundAgentRun[];
  messages: BackgroundAgentTimelineMessage[];
}

export interface CreateBackgroundAgentInput {
  name: string;
  slug?: string;
  description?: string;
  manifestId?: string | null;
  visibility?: "public" | "private";
  defaultBotId?: string | null;
  driver: BackgroundAgentDriverId;
  executionLocality: ExecutionLocality;
  authMode?: AuthMode;
  hostId?: string | null;
  endpointUrl?: string | null;
  commandConfig?: BackgroundAgentCommandConfig | null;
  remoteConfig?: BackgroundAgentRemoteConfig | null;
  capabilities?: Partial<DriverCapabilities>;
  limitsConfig?: Partial<BackgroundAgentLimitsConfig>;
  outboundSecret?: string;
  webhookSecret?: string;
  deviceKey?: string;
  issueCallbackToken?: boolean;
  allowProactiveNotify?: boolean;
  enabled?: boolean;
  grantBotIds?: string[];
}

export interface UpdateBackgroundAgentInput {
  name?: string;
  slug?: string;
  description?: string;
  visibility?: "public" | "private";
  defaultBotId?: string | null;
  endpointUrl?: string | null;
  commandConfig?: BackgroundAgentCommandConfig | null;
  remoteConfig?: BackgroundAgentRemoteConfig | null;
  limitsConfig?: Partial<BackgroundAgentLimitsConfig>;
  outboundSecret?: string;
  webhookSecret?: string;
  allowProactiveNotify?: boolean;
  status?: BackgroundAgentStatus;
  enabled?: boolean;
}

export interface ProbeDraftInput {
  driver: BackgroundAgentDriverId;
  executionLocality: ExecutionLocality;
  endpointUrl?: string | null;
  commandConfig?: BackgroundAgentCommandConfig | null;
  remoteConfig?: BackgroundAgentRemoteConfig | null;
  outboundSecret?: string;
  authMode?: AuthMode;
}

export type SessionActionInput =
  | { action: "steer"; text: string; mode?: "auto" | "steer" | "follow_up" }
  | { action: "cancel"; reason?: string; cleanupWorktree?: boolean }
  | {
      action: "permission";
      requestId: string;
      decision: "allow_once" | "allow_session" | "allow_always" | "deny";
      optionId?: string;
      note?: string;
    }
  | {
      action: "input";
      requestId: string;
      answer: string;
      optionId?: string;
    }
  | {
      action: "approve" | "deny";
      requestId?: string;
      optionId?: string;
      text?: string;
    }
  | { action: "cleanup_worktree" };

export interface BackgroundAgentsListResponse {
  agents: BackgroundAgent[];
  catalog?: BackgroundAgentManifest[];
  detected?: DetectedLocalAgent[];
}

export interface BackgroundAgentSessionsResponse {
  sessions: BackgroundAgentSession[];
  counts?: {
    needsDecision: number;
    running: number;
    completed: number;
    total: number;
  };
}

export interface RegistryListResponse {
  schemaVersion: 1;
  count: number;
  manifests: BackgroundAgentManifest[];
}

export interface RegistryImportResponse {
  valid: boolean;
  adaptedFromAcp?: boolean;
  source?: "registry_index";
  count?: number;
  manifest?: BackgroundAgentManifest;
  manifests?: BackgroundAgentManifest[];
}
