/**
 * Frontend domain types for Supabots Background Agents.
 *
 * Re-exports canonical enums, manifest schemas, and built-in manifests directly from
 * `@openbot/shared/background-agents` so frontend and backend stay strictly aligned.
 */

export {
  type AcpDistribution,
  AUTH_MODES,
  type AuthMode,
  BACKGROUND_AGENT_DRIVERS,
  BACKGROUND_AGENT_STATUSES,
  type BackgroundAgentCommandConfig,
  type BackgroundAgentDriverId,
  type BackgroundAgentLimitsConfig,
  type BackgroundAgentManifest,
  type BackgroundAgentRemoteConfig,
  type BackgroundAgentStatus,
  BUILTIN_BACKGROUND_AGENT_BY_ID,
  BUILTIN_BACKGROUND_AGENT_MANIFESTS,
  type CallbackMode,
  type DriverCapabilities,
  EXECUTION_LOCALITIES,
  type ExecutionLocality,
  getBuiltinBackgroundAgentManifest,
  listBuiltinBackgroundAgentManifests,
  type ManifestLocality,
  type PermissionMode,
  RUN_STATUSES,
  type RunStatus,
  SESSION_STATUSES,
  type SessionStatus,
} from "@openbot/shared/background-agents";

import type {
  AuthMode,
  BackgroundAgentCommandConfig,
  BackgroundAgentDriverId,
  BackgroundAgentLimitsConfig,
  BackgroundAgentManifest,
  BackgroundAgentRemoteConfig,
  BackgroundAgentStatus,
  CallbackMode,
  DriverCapabilities,
  ExecutionLocality,
  PermissionMode,
  RunStatus,
  SessionStatus,
} from "@openbot/shared/background-agents";

export type BotGrantPolicy = "auto" | "ask";

export interface DriverModelOption {
  id: string;
  label: string;
  efforts?: string[];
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
