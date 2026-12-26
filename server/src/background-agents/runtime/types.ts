import type {
  CallbackMode,
  MessageDirection,
  MessageKind,
  PermissionMode,
  RunStatus,
  SessionStatus,
} from "@openbot/shared/background-agents";
import type { ActionCardEventHub } from "../../action-cards/events";
import type { ActionCardStore } from "../../action-cards/store";
import type { ActionCardPushNotifier } from "../../action-cards/tools";
import type { DnsLookup } from "../../agents/endpoint";
import type { AuditInitiator, AuditStore } from "../../audit";
import type { GoalBarrierPort } from "../../bot-dock/barrier-port";
import type { BotGoalsStore } from "../../bot-dock/goals-store";
import type { CredentialSecretReader } from "../../credentials";
import type { Database } from "../../db/client";
import type {
  BackgroundAgentDiffSummary,
  BackgroundAgentRow,
  BackgroundAgentSessionRow,
} from "../../db/schema";
import type { WorkQueue } from "../../work/queue";
import type { BgAgentActor } from "../actor-types";
import type { DriverRegistry } from "../drivers/registry";
import type { BgStreamBus } from "../events";
import type { BgPermissionPolicy } from "../permission-policy";
import type { GitWorktreeManager } from "../worktree-manager";

export {
  assertLocalHostSubprocessAllowed,
  type BgAgentActor,
  type BotGrantPolicy,
  getBotGrantPolicy,
  isLocalHostSubprocessAllowed,
  mergeLimitsPreservingGrantPolicies,
  type PersistedBackgroundAgentLimits,
  parseAllowLocalHostDetect,
  readBotGrantPolicies,
} from "../actor-types";
export {
  BG_AGENT_CALLBACK_KIND,
  BG_AGENT_CONTROL_KIND,
  BG_AGENT_DISPATCH_KIND,
  BG_AGENT_REAP_KIND,
  BG_AGENT_WATCH_KIND,
  BG_REPLY_NOTIFY_CHANNEL,
  buildBackgroundContextInstructions,
  type CallbackWorkPayload,
  type ControlWorkPayload,
  clipText,
  DAY_MS,
  DEFAULT_HOST_COMMAND_LEASE_MS,
  DEFAULT_HOST_COMMAND_TTL_MS,
  type DispatchWorkPayload,
  deriveTitle,
  formatUsd,
  MAX_MESSAGE_CONTENT_CHARS,
  MICROS_PER_USD,
  mintEphemeralCallbackToken,
  parseLimits,
  type RecordEventInput,
  type RecordEventResult,
  type WatchWorkPayload,
} from "./constants";

export type BgSessionStepEntry = {
  id: string;
  timestamp: string;
  text: string;
  status: "completed" | "in_progress" | "failed" | "steered";
};

export type BgSessionCallbackEntry = {
  id: string;
  timestamp: string;
  channel: "mcp" | "claude_hook" | "webhook" | "sse" | "ws" | "acp";
  summary: string;
};

export type BgPendingDecisionOption = {
  id: string;
  label: string;
  kind: "allow_once" | "allow_session" | "allow_always" | "deny" | "choice";
};

export type BgPendingSessionDecision = {
  requestId: string;
  kind: "permission" | "exec_approval" | "ask_bot";
  badgeLabel: string;
  tone: "warning" | "danger";
  description: string;
  commandOrDetail?: string;
  diffPreview?: string;
  expiresAt?: string | null;
  options: BgPendingDecisionOption[];
  callbackCount?: number;
};

export type BgSessionSummaryDto = {
  id: string;
  backgroundAgentId: string;
  agentName: string;
  backgroundAgentName: string;
  backgroundAgentMark?: string | null;
  agentSlug: string;
  driver: BackgroundAgentRow["driver"];
  executionLocality: BackgroundAgentRow["executionLocality"];
  ownerUserId: string;
  botId: string;
  botName: string;
  originChannelId: string | null;
  originThreadId: string;
  originInitiator?: AuditInitiator;
  handoffDepth: number;
  parentSessionId: string | null;
  externalSessionId: string | null;
  workspacePath: string | null;
  worktreePath: string | null;
  worktreeBranch: string | null;
  worktreeBaseCommit: string | null;
  worktreeState: BackgroundAgentSessionRow["worktreeState"];
  title: string;
  subtitle?: string | null;
  status: SessionStatus;
  runStatus?: RunStatus;
  callbackMode: CallbackMode;
  permissionMode: PermissionMode;
  pendingQuestionId: string | null;
  pendingPermissionId: string | null;
  pendingDecision?: BgPendingSessionDecision | null;
  steps?: BgSessionStepEntry[];
  callbackLog?: BgSessionCallbackEntry[];
  wakeupCount: number;
  maxWakeups?: number;
  totalCostUsdMicros: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  diffSummary: BackgroundAgentDiffSummary | null;
  actionCardId: string | null;
  botGoalId: string | null;
  lastCallbackAt: string | null;
  metadata: Record<string, unknown>;
  startedAt: string;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BgRunDto = {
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
};

export type BgMessageDto = {
  id: string;
  sessionId: string;
  runId: string | null;
  seq: number;
  direction: MessageDirection;
  kind: MessageKind;
  externalEventId: string | null;
  inReplyToId: string | null;
  inlineWaitExpiresAt: string | null;
  contentText: string;
  payload: Record<string, unknown>;
  botConsumedAt: string | null;
  createdAt: string;
};

export type BgSessionDetailDto = {
  session: BgSessionSummaryDto;
  runs: BgRunDto[];
  messages: BgMessageDto[];
};

export type BackgroundAgentRuntimeDeps = {
  database: Database;
  queue: WorkQueue;
  driverRegistry: DriverRegistry;
  encryptionKey: string;
  auditStore: AuditStore;
  credentialReader?: CredentialSecretReader;
  worktreeManager?: GitWorktreeManager;
  permissionPolicy?: BgPermissionPolicy;
  actionCards?: {
    store: ActionCardStore;
    events: ActionCardEventHub;
    notifyPush?: ActionCardPushNotifier;
  };
  goalBarrierPort?: GoalBarrierPort;
  goalsStore?: BotGoalsStore;
  streamBus?: BgStreamBus;
  callbackBaseUrl: string;
  allowLocalHostSubprocess?: boolean;
  fetchFn?:
    | typeof fetch
    | ((input: string, init?: RequestInit) => Promise<Response>);
  createWebSocket?: (
    url: string,
    headers?: Record<string, string>,
  ) => WebSocket | Promise<WebSocket>;
  endpointOptions?: {
    allowPrivateHosts?: boolean;
    allowedHosts?: ReadonlySet<string>;
    thisMachineHost?: string;
    fetchImpl?: typeof fetch;
    createWebSocketImpl?: (
      url: string,
      headers?: Record<string, string>,
    ) => WebSocket;
    dnsLookup?: DnsLookup;
  };
  resolveBotName?: (botId: string) => Promise<string | null>;
  resolveDirectThread?: (
    ownerUserId: string,
    botId: string,
  ) => Promise<{ threadId: string; channelId: string | null } | null>;
  onThreadWorkChanged?: (threadId: string) => Promise<void>;
  onGoalWaitBarrierCleared?: (input: {
    userId: string;
    botId: string;
    threadId: string;
    channelId: string | null;
  }) => Promise<void>;
  now?: () => Date;
};

export type CreateSessionInput = {
  actor: BgAgentActor;
  backgroundAgentId: string;
  botId: string;
  originThreadId: string;
  originChannelId?: string | null;
  originRunId?: string | null;
  originInitiator?: AuditInitiator;
  handoffDepth?: number;
  parentSessionId?: string | null;
  title: string;
  workspace?: string;
  callbackMode?: CallbackMode;
  permissionMode?: PermissionMode;
  botGoalId?: string | null;
  metadata?: Record<string, unknown>;
};

export type StartRunInput = {
  actor: BgAgentActor;
  sessionId: string;
  prompt: string;
  constraints?: string;
  expecting?: string;
  model?: string;
  effort?: string;
  maxBudgetUsd?: number;
  attachments?: readonly {
    id: string;
    name: string;
    mimeType: string;
    localPath?: string;
    url?: string;
  }[];
  originRunId?: string | null;
  maxPerOriginRun?: number;
  forkFromExternalSessionId?: string;
  idempotencySalt?: string;
};

export type DispatchFromBotInput = {
  actor: BgAgentActor;
  backgroundAgentId: string;
  botId: string;
  originThreadId: string;
  originChannelId?: string | null;
  originRunId?: string | null;
  originInitiator?: AuditInitiator;
  handoffDepth: number;
  sessionId?: string;
  forkFromSessionId?: string;
  mode?: "auto" | "steer" | "follow_up";
  inReplyTo?: string;
  title?: string;
  message: string;
  constraints?: string;
  expecting?: string;
  workspace?: string;
  maxBudgetUsd?: number;
  callbackMode?: CallbackMode;
  attachments?: readonly {
    id: string;
    name: string;
    mimeType: string;
    localPath?: string;
    url?: string;
  }[];
  maxPerOriginRun?: number;
  humanApprovedDispatch?: boolean;
};

export type DispatchFromBotResult =
  | {
      ok: true;
      action: "delivered_inline";
      sessionId: string;
      replyId: string;
      agentName: string;
    }
  | {
      ok: true;
      action: "steered";
      sessionId: string;
      runId: string;
      messageId: string;
      branch?: string | null;
      agentName: string;
    }
  | {
      ok: true;
      action: "dispatched";
      sessionId: string;
      runId: string;
      branch?: string | null;
      agentName: string;
      ephemeralToken?: string;
      runAssertion?: string;
    }
  | {
      ok: false;
      reason: string;
      refusal: string;
    };

export type RuntimeCore = {
  database: Database;
  queue: WorkQueue;
  driverRegistry: DriverRegistry;
  encryptionKey: string;
  auditStore: AuditStore;
  credentialReader: CredentialSecretReader;
  worktreeManager: GitWorktreeManager;
  permissionPolicy: BgPermissionPolicy;
  actionCards?: BackgroundAgentRuntimeDeps["actionCards"];
  goalBarrierPort?: GoalBarrierPort;
  goalsStore?: BotGoalsStore;
  streamBus: BgStreamBus;
  callbackBase: string;
  guardedFetch: typeof fetch;
  guardedCreateWebSocket: (
    url: string,
    headers?: Record<string, string>,
  ) => WebSocket | Promise<WebSocket>;
  resolveBotNameOverride?: BackgroundAgentRuntimeDeps["resolveBotName"];
  resolveDirectThread?: BackgroundAgentRuntimeDeps["resolveDirectThread"];
  onThreadWorkChanged?: BackgroundAgentRuntimeDeps["onThreadWorkChanged"];
  onGoalWaitBarrierCleared?: BackgroundAgentRuntimeDeps["onGoalWaitBarrierCleared"];
  now: () => Date;
  isLocalHostAllowed: () => boolean;
  trackConnectionId: (connectionId: string) => void;
  withLocalAgentTxQueue: <T>(
    agentId: string,
    fn: () => Promise<T>,
  ) => Promise<T>;
  withSessionEventQueue: <T>(
    sessionId: string,
    fn: () => Promise<T>,
  ) => Promise<T>;
  withEventWriteSlot: <T>(fn: () => Promise<T>) => Promise<T>;
};
