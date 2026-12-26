import { randomBytes } from "node:crypto";
import {
  type BackgroundAgentDriverId,
  type BackgroundAgentLimitsConfig,
  BackgroundAgentLimitsConfigSchema,
  type CallbackMode,
  DEFAULT_BACKGROUND_AGENT_LIMITS,
  driverRunsHostSubprocess,
  type ExecutionLocality,
  type MessageDirection,
  type MessageKind,
  type PermissionMode,
  type RunStatus,
  type SessionStatus,
} from "@openbot/shared/background-agents";
import type { ActionCardEventHub } from "../../action-cards/events";
import type { ActionCardStore } from "../../action-cards/store";
import type { ActionCardPushNotifier } from "../../action-cards/tools";
import type { DnsLookup } from "../../agents/endpoint";
import type { AuditInitiator, AuditStore } from "../../audit";
import type { BotGoalsStore } from "../../bot-dock/goals-store";
import type { CredentialSecretReader } from "../../credentials";
import type { Database } from "../../db/client";
import type {
  BackgroundAgentDiffSummary,
  BackgroundAgentRow,
  BackgroundAgentSessionRow,
} from "../../db/schema";
import { currentEdition, type Edition } from "../../edition";
import type { WorkQueue } from "../../work/queue";
import type { DriverRegistry } from "../drivers/registry";
import type { DriverStartInput, PermissionReply } from "../drivers/types";
import { BgAgentForbiddenError } from "../errors";
import type { BgStreamBus } from "../events";
import type { BgPermissionPolicy } from "../permission-policy";
import type { BgAgentActor } from "../store";
import type { GitWorktreeManager } from "../worktree-manager";

/** Priority-isolated `work_items` queue kinds for Background Agent workers. */
export const BG_AGENT_CONTROL_KIND = "bg_agent.control" as const;
export const BG_AGENT_CALLBACK_KIND = "bg_agent.callback" as const;
export const BG_AGENT_DISPATCH_KIND = "bg_agent.dispatch" as const;
export const BG_AGENT_WATCH_KIND = "bg_agent.watch" as const;
export const BG_AGENT_REAP_KIND = "bg_agent.reap" as const;

/** Postgres `LISTEN/NOTIFY` topic for cross-replica blocking MCP `ask_bot` wakeups. */
export const BG_REPLY_NOTIFY_CHANNEL = "openbot_bg_reply" as const;

export const MAX_MESSAGE_CONTENT_CHARS = 32_000;
export const MICROS_PER_USD = 1_000_000;
export const DAY_MS = 24 * 60 * 60 * 1_000;
export const DEFAULT_HOST_COMMAND_TTL_MS = 5 * 60 * 1_000;
export const DEFAULT_HOST_COMMAND_LEASE_MS = 30_000;

export type BotGrantPolicy = "auto" | "ask";

export type PersistedBackgroundAgentLimits = BackgroundAgentLimitsConfig & {
  botGrantPolicies?: Record<string, BotGrantPolicy>;
};

/**
 * Edition boundary resolver for local-host CLI scanning and subprocess execution:
 * enabled in `personal` edition or when explicitly opted in via
 * `SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS=true|1`.
 * Hosted `team` deployments NEVER scan or spawn server host binaries by default.
 */
export function parseAllowLocalHostDetect(
  edition: Edition,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS?.trim().toLowerCase();
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return edition === "personal";
}

export function isLocalHostSubprocessAllowed(
  override?: boolean,
  edition?: Edition,
): boolean {
  if (override !== undefined) return override;
  return parseAllowLocalHostDetect(edition ?? currentEdition());
}

export function assertLocalHostSubprocessAllowed(
  driver: BackgroundAgentDriverId,
  locality: ExecutionLocality,
  options?: {
    allowLocalHostSubprocess?: boolean;
    edition?: Edition;
    actionLabel?: string;
  },
): void {
  if (
    !isLocalHostSubprocessAllowed(
      options?.allowLocalHostSubprocess,
      options?.edition,
    ) &&
    driverRunsHostSubprocess(driver, locality)
  ) {
    const label = options?.actionLabel ?? "Local host Background Agents";
    throw new BgAgentForbiddenError(
      `${label} are disabled on hosted team deployments. Use a Desktop bridge or remote gateway instead, or opt in explicitly with SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS=true.`,
    );
  }
}

export function readBotGrantPolicies(
  limitsConfig: unknown,
): Record<string, BotGrantPolicy> {
  if (
    !limitsConfig ||
    typeof limitsConfig !== "object" ||
    Array.isArray(limitsConfig)
  ) {
    return {};
  }
  const rawPolicies = (limitsConfig as { botGrantPolicies?: unknown })
    .botGrantPolicies;
  if (
    !rawPolicies ||
    typeof rawPolicies !== "object" ||
    Array.isArray(rawPolicies)
  ) {
    return {};
  }
  const out: Record<string, BotGrantPolicy> = {};
  for (const [botId, value] of Object.entries(
    rawPolicies as Record<string, unknown>,
  )) {
    if (botId && (value === "auto" || value === "ask")) {
      out[botId] = value;
    }
  }
  return out;
}

export function getBotGrantPolicy(
  limitsConfig: unknown,
  botId: string,
): BotGrantPolicy {
  const policies = readBotGrantPolicies(limitsConfig);
  return policies[botId] ?? "auto";
}

export function mergeLimitsPreservingGrantPolicies(
  existing: unknown,
  patch?: Partial<BackgroundAgentLimitsConfig>,
  overridePolicies?: Record<string, BotGrantPolicy>,
): PersistedBackgroundAgentLimits {
  const existingRecord =
    existing && typeof existing === "object" && !Array.isArray(existing)
      ? (existing as Partial<BackgroundAgentLimitsConfig>)
      : {};
  const parsed = BackgroundAgentLimitsConfigSchema.parse({
    ...DEFAULT_BACKGROUND_AGENT_LIMITS,
    ...existingRecord,
    ...(patch ?? {}),
  });
  const { botGrantPolicies: _dropped, ...base } =
    parsed as PersistedBackgroundAgentLimits;
  const policies = overridePolicies ?? readBotGrantPolicies(existing);
  return Object.keys(policies).length > 0
    ? { ...base, botGrantPolicies: policies }
    : base;
}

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
  /** Optional secret reader for Vault credentials; defaults to reading `credentials` table directly. */
  credentialReader?: CredentialSecretReader;
  worktreeManager?: GitWorktreeManager;
  permissionPolicy?: BgPermissionPolicy;
  actionCards?: {
    store: ActionCardStore;
    events: ActionCardEventHub;
    notifyPush?: ActionCardPushNotifier;
  };
  goalsStore?: BotGoalsStore;
  streamBus?: BgStreamBus;
  /** Base URL used when constructing injected MCP, hook, and webhook callback URLs. */
  callbackBaseUrl: string;
  /** Explicit override for whether local-host subprocess execution is permitted (defaults to edition policy). */
  allowLocalHostSubprocess?: boolean;
  /** Optional SSRF-hardened fetch passed into `DriverConnectionContext`. */
  fetchFn?:
    | typeof fetch
    | ((input: string, init?: RequestInit) => Promise<Response>);
  /** Optional SSRF + DNS-checked WebSocket factory passed into `DriverConnectionContext`. */
  createWebSocket?: (
    url: string,
    headers?: Record<string, string>,
  ) => WebSocket | Promise<WebSocket>;
  /** Optional SSRF endpoint policy used to construct default guarded fetch & WebSocket factories. */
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
  /** Optional Bot display-name lookup (defaults to querying `agents.name`). */
  resolveBotName?: (botId: string) => Promise<string | null>;
  /** Optional direct-thread resolver for static `notify_bot` without an explicit `session_id`. */
  resolveDirectThread?: (
    ownerUserId: string,
    botId: string,
  ) => Promise<{ threadId: string; channelId: string | null } | null>;
  /** Optional callback notifying a channel that its active work changed (`channelStore.signalWork`). */
  onThreadWorkChanged?: (threadId: string) => Promise<void>;
  /** Optional hook triggered when a Background Agent clears a standing goal's wait barrier. */
  onGoalWaitBarrierCleared?: (input: {
    userId: string;
    botId: string;
    threadId: string;
    channelId: string | null;
  }) => Promise<void>;
  /** Injectable clock for deterministic tests. */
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
  /** True when human approval already succeeded for an `"ask"` grant policy. */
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

export type ControlWorkPayload =
  | {
      op: "steer";
      sessionId: string;
      runId: string;
      instruction: string;
      mode: "auto" | "steer" | "follow_up";
    }
  | {
      op: "permission_reply";
      sessionId: string;
      runId: string;
      requestId: string;
      reply: PermissionReply;
    }
  | {
      op: "input_reply";
      sessionId: string;
      runId: string;
      requestId: string;
      answer: string;
    }
  | {
      op: "cancel";
      sessionId: string;
      runId: string;
      reason?: string;
    };

export type DispatchWorkPayload = {
  sessionId: string;
  runId: string;
  encryptedCallbackToken: string;
  forkFromExternalSessionId?: string;
};

export type WatchWorkPayload = {
  sessionId: string;
  runId: string;
  externalSessionId: string;
  externalRunId: string;
};

export type CallbackWorkPayload = {
  sessionId: string;
  busyRetries?: number;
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

export function parseLimits(
  raw: Partial<BackgroundAgentLimitsConfig> | null | undefined,
): BackgroundAgentLimitsConfig {
  return BackgroundAgentLimitsConfigSchema.parse({
    ...DEFAULT_BACKGROUND_AGENT_LIMITS,
    ...(raw ?? {}),
  });
}

export function clipText(input: string, maxLen: number): string {
  const trimmed = input.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxLen - 1))}…`;
}

export function deriveTitle(message: string, explicit?: string): string {
  const candidate = explicit?.trim();
  if (candidate) return clipText(candidate, 80);
  const firstLine = message.trim().split(/\r?\n/)[0] ?? "Background task";
  return clipText(firstLine, 80) || "Background task";
}

export function formatUsd(micros: number): string {
  return `$${(micros / MICROS_PER_USD).toFixed(4).replace(/0+$/, "").replace(/\.$/, ".00")}`;
}

export function mintEphemeralCallbackToken(): string {
  return `bgt_${randomBytes(32).toString("base64url")}`;
}

export function buildBackgroundContextInstructions(input: {
  bot: { id: string; name: string };
  agentName: string;
  sessionId: string;
  runId: string;
  callbacks: DriverStartInput["callbacks"];
  constraints?: string;
  expecting?: string;
}): string {
  const lines = [
    "[SupaBots Background Context]",
    `Originating Bot: ${input.bot.name} (id: ${input.bot.id})`,
    `Background Agent: ${input.agentName}`,
    `Session ID: ${input.sessionId}`,
    `Run ID: ${input.runId}`,
    "",
    "How to communicate back to the Bot in 1 call:",
    `- Preferred (injected session MCP at ${input.callbacks.mcpSessionUrl}):`,
    "  * report_progress({ summary, step?, total_steps?, percent? }) for live progress updates (does not interrupt the Bot)",
    "  * ask_bot({ question, context?, options?, blocking?: true }) to ask the Bot a mid-run question",
    "  * deliver_result({ status, headline, summary, deliverables?, verification?, recommend_action_card? }) when done",
    "  * request_human_decision({ headline, summary, choices?, recommendation?, safety_note? }) when human sign-off is needed",
    `- Remote static MCP alternative: notify_bot({ message, session_id: "${input.sessionId}" })`,
    `- Signed callback URL fallback: POST ${input.callbacks.webhookUrl} with Authorization: Bearer <ephemeralToken> and X-Supabots-Run-Assertion`,
  ];
  if (input.constraints?.trim()) {
    lines.push("", `Constraints: ${input.constraints.trim()}`);
  }
  if (input.expecting?.trim()) {
    lines.push("", `Expected deliverable: ${input.expecting.trim()}`);
  }
  return lines.join("\n");
}
