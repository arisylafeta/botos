import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  ACTION_CARD_LIMITS,
  type ActionCard,
  type ResolveActionCardInput,
} from "@openbot/shared/action-card";
import {
  ACTIVE_RUN_STATUSES,
  type BackgroundAgentLimitsConfig,
  BackgroundAgentLimitsConfigSchema,
  type CallbackMode,
  DEFAULT_BACKGROUND_AGENT_LIMITS,
  getBuiltinBackgroundAgentManifest,
  type HostCommandKind,
  isDriverLocalityCompatible,
  type MessageDirection,
  type MessageKind,
  OPEN_SESSION_STATUSES,
  type PermissionMode,
  type RunStatus,
  type SessionStatus,
} from "@openbot/shared/background-agents";
import { redactSecrets, sanitizeRunError } from "@openbot/shared/run-error";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  sql,
} from "drizzle-orm";
import type { ActionCardEventHub } from "../action-cards/events";
import type { ActionCardStore } from "../action-cards/store";
import {
  backgroundRunAssertionTtlMs,
  hashCallbackToken,
  mintBackgroundRunAssertion,
} from "../agents/callback-token";
import {
  createAgentFetch,
  createAgentWebSocketFactory,
  type DnsLookup,
  EndpointNotAllowedError,
} from "../agents/endpoint";
import {
  type AuditInitiator,
  type AuditStore,
  PERSON_INITIATOR,
  recordAuditEvent,
} from "../audit";
import type { BotGoalsStore } from "../bot-dock/goals-store";
import {
  type CredentialSecretReader,
  decryptCredentialForUse,
  decryptSecret,
  encryptSecret,
} from "../credentials";
import type { Database } from "../db/client";
import {
  agents,
  type BackgroundAgentDiffSummary,
  type BackgroundAgentHostCommandRow,
  type BackgroundAgentMessageRow,
  type BackgroundAgentRow,
  type BackgroundAgentRunRow,
  type BackgroundAgentSessionRow,
  backgroundAgentHostCommands,
  backgroundAgentMessages,
  backgroundAgentRuns,
  backgroundAgentSessions,
  backgroundAgents,
  credentials,
  pluginGrants,
} from "../db/schema";
import type { WorkQueue } from "../work/queue";
import type { DriverRegistry } from "./drivers/registry";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverProbeResult,
  DriverStartInput,
  PermissionReply,
} from "./drivers/types";
import {
  BgAgentConflictError,
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentValidationError,
} from "./errors";
import { type BgStreamBus, createBgStreamBus } from "./events";
import {
  type BgPermissionPolicy,
  createBgPermissionPolicy,
} from "./permission-policy";
import { BG_AGENT_PLUGIN_GRANT_KIND, type BgAgentActor } from "./store";
import {
  createGitWorktreeManager,
  type GitWorktreeManager,
} from "./worktree-manager";

/** Priority-isolated `work_items` queue kinds (§5.3). */
export const BG_AGENT_CONTROL_KIND = "bg_agent.control" as const;
export const BG_AGENT_CALLBACK_KIND = "bg_agent.callback" as const;
export const BG_AGENT_DISPATCH_KIND = "bg_agent.dispatch" as const;
export const BG_AGENT_WATCH_KIND = "bg_agent.watch" as const;
export const BG_AGENT_REAP_KIND = "bg_agent.reap" as const;

export const BG_AGENT_WORK_KINDS = [
  BG_AGENT_CONTROL_KIND,
  BG_AGENT_CALLBACK_KIND,
  BG_AGENT_DISPATCH_KIND,
  BG_AGENT_WATCH_KIND,
] as const;

/** Postgres `LISTEN/NOTIFY` topic for cross-replica blocking MCP `ask_bot` wakeups. */
export const BG_REPLY_NOTIFY_CHANNEL = "openbot_bg_reply" as const;

const MAX_MESSAGE_CONTENT_CHARS = 32_000;
const MICROS_PER_USD = 1_000_000;
const DAY_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_HOST_COMMAND_TTL_MS = 5 * 60 * 1_000;
const DEFAULT_HOST_COMMAND_LEASE_MS = 30_000;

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
  };
  goalsStore?: BotGoalsStore;
  streamBus?: BgStreamBus;
  /** Base URL used when constructing injected MCP, hook, and webhook callback URLs. */
  callbackBaseUrl: string;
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

export function parseLimits(
  raw: Partial<BackgroundAgentLimitsConfig> | null | undefined,
): BackgroundAgentLimitsConfig {
  return BackgroundAgentLimitsConfigSchema.parse({
    ...DEFAULT_BACKGROUND_AGENT_LIMITS,
    ...(raw ?? {}),
  });
}

function clipText(input: string, maxLen: number): string {
  const trimmed = input.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxLen - 1))}…`;
}

function deriveTitle(message: string, explicit?: string): string {
  const candidate = explicit?.trim();
  if (candidate) return clipText(candidate, 80);
  const firstLine = message.trim().split(/\r?\n/)[0] ?? "Background task";
  return clipText(firstLine, 80) || "Background task";
}

function formatUsd(micros: number): string {
  return `$${(micros / MICROS_PER_USD).toFixed(4).replace(/0+$/, "").replace(/\.$/, ".00")}`;
}

function mintEphemeralCallbackToken(): string {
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

function formatRelativeMmSs(from: Date, at: Date): string {
  const sec = Math.max(0, Math.floor((at.getTime() - from.getTime()) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, "0");
  const ss = String(sec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function inferCallbackChannel(
  driver: BackgroundAgentRow["driver"],
  payload: Record<string, unknown>,
): BgSessionCallbackEntry["channel"] {
  const raw = payload.channel;
  if (
    raw === "mcp" ||
    raw === "claude_hook" ||
    raw === "webhook" ||
    raw === "sse" ||
    raw === "ws" ||
    raw === "acp"
  ) {
    return raw;
  }
  switch (driver) {
    case "openclaw_gateway":
      return "ws";
    case "hermes_gateway":
    case "a2a_http":
    case "http_async":
      return "sse";
    case "acp_stdio":
    case "desktop_acp":
    case "acp_remote":
      return "acp";
    case "claude_native":
      return "claude_hook";
    default:
      return "mcp";
  }
}

function hydrateSessionEnrichment(input: {
  session: BackgroundAgentSessionRow;
  agent: Pick<
    BackgroundAgentRow,
    "name" | "slug" | "driver" | "executionLocality"
  > & {
    manifestId?: string | null;
    limitsConfig?: BackgroundAgentRow["limitsConfig"] | null;
  };
  latestRun?: BackgroundAgentRunRow;
  messages?: readonly BackgroundAgentMessageRow[];
}): Pick<
  BgSessionSummaryDto,
  | "backgroundAgentMark"
  | "maxWakeups"
  | "runStatus"
  | "startedAt"
  | "subtitle"
  | "pendingDecision"
  | "steps"
  | "callbackLog"
> {
  const { session, agent, latestRun, messages = [] } = input;
  const manifest = agent.manifestId
    ? getBuiltinBackgroundAgentManifest(agent.manifestId)
    : undefined;
  const maxWakeups = parseLimits(agent.limitsConfig).maxWakeupsPerSession;
  const startedAt = (latestRun?.startedAt ?? session.createdAt).toISOString();

  const ordered = [...messages].sort((a, b) => a.seq - b.seq);
  const inboundCount = ordered.filter(
    (m) => m.direction === "agent_to_bot",
  ).length;

  let pendingDecision: BgPendingSessionDecision | null = null;
  if (session.pendingPermissionId) {
    const permMsg = [...ordered]
      .reverse()
      .find(
        (m) =>
          m.kind === "permission_request" &&
          (m.payload as { requestId?: unknown } | null)?.requestId ===
            session.pendingPermissionId,
      );
    const payload = (permMsg?.payload ?? {}) as Record<string, unknown>;
    const rawOptions = Array.isArray(payload.options) ? payload.options : [];
    const options: BgPendingDecisionOption[] = [];
    for (const entry of rawOptions) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id : "";
      const label = typeof rec.label === "string" ? rec.label : id;
      const kind =
        rec.kind === "allow_once" ||
        rec.kind === "allow_session" ||
        rec.kind === "allow_always" ||
        rec.kind === "deny"
          ? rec.kind
          : "allow_once";
      if (id) options.push({ id, label, kind });
    }
    if (options.length === 0) {
      options.push(
        { id: "allow_once", label: "Allow once", kind: "allow_once" },
        { id: "deny", label: "Deny", kind: "deny" },
      );
    }
    const command =
      typeof payload.command === "string" ? payload.command : undefined;
    const filePath =
      typeof payload.filePath === "string" ? payload.filePath : undefined;
    const diff = typeof payload.diff === "string" ? payload.diff : undefined;
    const isExec =
      agent.driver === "openclaw_gateway" && payload.kind === "command";
    pendingDecision = {
      requestId: session.pendingPermissionId,
      kind: isExec ? "exec_approval" : "permission",
      badgeLabel: isExec ? "Exec Approval" : "Tier-2 Permission",
      tone: "danger",
      description:
        permMsg?.contentText.split("\n")[0]?.trim() ||
        "Approval required before continuing.",
      ...(command || filePath ? { commandOrDetail: command ?? filePath } : {}),
      ...(diff ? { diffPreview: diff } : {}),
      options,
      callbackCount: inboundCount,
    };
  } else if (session.pendingQuestionId) {
    const qMsg =
      ordered.find((m) => m.id === session.pendingQuestionId) ??
      [...ordered].reverse().find((m) => m.kind === "question");
    const payload = (qMsg?.payload ?? {}) as Record<string, unknown>;
    const rawChoices = Array.isArray(payload.choices)
      ? payload.choices
      : Array.isArray(payload.options)
        ? payload.options
        : [];
    const options: BgPendingDecisionOption[] = rawChoices
      .filter((c): c is string => typeof c === "string" && c.trim().length > 0)
      .map((choice, idx) => ({
        id: `choice_${idx}`,
        label: choice,
        kind: "choice",
      }));
    pendingDecision = {
      requestId: session.pendingQuestionId,
      kind: "ask_bot",
      badgeLabel: "Mid-Run Question",
      tone: "warning",
      description: qMsg?.contentText.trim() || "Waiting for a reply.",
      ...(qMsg?.inlineWaitExpiresAt
        ? { expiresAt: qMsg.inlineWaitExpiresAt.toISOString() }
        : {}),
      options,
      callbackCount: inboundCount,
    };
  }

  const stepKinds = new Set<MessageKind>([
    "dispatch",
    "steer",
    "progress",
    "artifact",
    "completed",
    "failed",
    "cancelled",
  ]);
  const steps: BgSessionStepEntry[] = ordered
    .filter((m) => stepKinds.has(m.kind))
    .slice(-12)
    .map((m) => ({
      id: m.id,
      timestamp: formatRelativeMmSs(session.createdAt, m.createdAt),
      text: clipText(m.contentText, 240),
      status:
        m.kind === "failed" || m.kind === "cancelled"
          ? "failed"
          : m.kind === "steer"
            ? "steered"
            : "completed",
    }));

  const callbackLog: BgSessionCallbackEntry[] = ordered
    .filter((m) => m.direction === "agent_to_bot")
    .slice(-12)
    .map((m) => ({
      id: m.id,
      timestamp: formatRelativeMmSs(session.createdAt, m.createdAt),
      channel: inferCallbackChannel(
        agent.driver,
        (m.payload ?? {}) as Record<string, unknown>,
      ),
      summary: clipText(
        `${m.kind} · seq #${m.seq} · ${m.contentText.split("\n")[0] ?? ""}`,
        200,
      ),
    }));

  const lastUpdateMsg = [...ordered]
    .reverse()
    .find(
      (m) =>
        m.kind === "progress" ||
        m.kind === "completed" ||
        m.kind === "failed" ||
        m.kind === "artifact",
    );
  const subtitleRaw =
    lastUpdateMsg?.contentText.split("\n")[0]?.trim() ||
    latestRun?.resultSummary?.split("\n")[0]?.trim() ||
    null;

  return {
    backgroundAgentMark: manifest?.mark ?? null,
    maxWakeups,
    ...(latestRun ? { runStatus: latestRun.status } : {}),
    startedAt,
    subtitle: subtitleRaw ? clipText(subtitleRaw, 140) : null,
    pendingDecision,
    ...(steps.length > 0 ? { steps } : {}),
    ...(callbackLog.length > 0 ? { callbackLog } : {}),
  };
}

function toSessionSummaryDto(
  session: BackgroundAgentSessionRow,
  agent: Pick<
    BackgroundAgentRow,
    "name" | "slug" | "driver" | "executionLocality"
  > & {
    manifestId?: string | null;
    limitsConfig?: BackgroundAgentRow["limitsConfig"] | null;
  },
  options: {
    botName?: string | null;
    latestRun?: BackgroundAgentRunRow;
    messages?: readonly BackgroundAgentMessageRow[];
  } = {},
): BgSessionSummaryDto {
  const enrichment = hydrateSessionEnrichment({
    session,
    agent,
    latestRun: options.latestRun,
    messages: options.messages,
  });
  return {
    id: session.id,
    backgroundAgentId: session.backgroundAgentId,
    agentName: agent.name,
    backgroundAgentName: agent.name,
    backgroundAgentMark: enrichment.backgroundAgentMark,
    agentSlug: agent.slug,
    driver: agent.driver,
    executionLocality: agent.executionLocality,
    ownerUserId: session.ownerUserId,
    botId: session.botId,
    botName: options.botName?.trim() || session.botId,
    originChannelId: session.originChannelId,
    originThreadId: session.originThreadId,
    originInitiator: session.originInitiator,
    handoffDepth: session.handoffDepth,
    parentSessionId: session.parentSessionId,
    externalSessionId: session.externalSessionId,
    workspacePath: session.workspacePath,
    worktreePath: session.worktreePath,
    worktreeBranch: session.worktreeBranch,
    worktreeBaseCommit: session.worktreeBaseCommit,
    worktreeState: session.worktreeState,
    title: session.title,
    subtitle: enrichment.subtitle,
    status: session.status,
    ...(enrichment.runStatus ? { runStatus: enrichment.runStatus } : {}),
    callbackMode: session.callbackMode,
    permissionMode: session.permissionMode,
    pendingQuestionId: session.pendingQuestionId,
    pendingPermissionId: session.pendingPermissionId,
    pendingDecision: enrichment.pendingDecision,
    ...(enrichment.steps ? { steps: enrichment.steps } : {}),
    ...(enrichment.callbackLog ? { callbackLog: enrichment.callbackLog } : {}),
    wakeupCount: session.wakeupCount,
    maxWakeups: enrichment.maxWakeups,
    totalCostUsdMicros: session.totalCostUsdMicros,
    totalInputTokens: session.totalInputTokens,
    totalOutputTokens: session.totalOutputTokens,
    diffSummary: session.diffSummary ?? null,
    actionCardId: session.actionCardId,
    botGoalId: session.botGoalId,
    lastCallbackAt: session.lastCallbackAt?.toISOString() ?? null,
    metadata: (session.metadata ?? {}) as Record<string, unknown>,
    startedAt: enrichment.startedAt,
    closedAt: session.closedAt?.toISOString() ?? null,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
  };
}

function toRunDto(run: BackgroundAgentRunRow): BgRunDto {
  return {
    id: run.id,
    sessionId: run.sessionId,
    backgroundAgentId: run.backgroundAgentId,
    runNumber: run.runNumber,
    externalRunId: run.externalRunId,
    watchCursor: run.watchCursor,
    status: run.status,
    modelUsed: run.modelUsed,
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    cachedTokens: run.cachedTokens,
    reasoningTokens: run.reasoningTokens,
    costUsdMicros: run.costUsdMicros,
    budgetLimitUsdMicros: run.budgetLimitUsdMicros,
    resultSummary: run.resultSummary,
    error: run.error,
    startedAt: run.startedAt?.toISOString() ?? null,
    heartbeatAt: run.heartbeatAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
    timeoutAt: run.timeoutAt.toISOString(),
    createdAt: run.createdAt.toISOString(),
    updatedAt: run.updatedAt.toISOString(),
  };
}

function toMessageDto(msg: BackgroundAgentMessageRow): BgMessageDto {
  return {
    id: msg.id,
    sessionId: msg.sessionId,
    runId: msg.runId,
    seq: msg.seq,
    direction: msg.direction,
    kind: msg.kind,
    externalEventId: msg.externalEventId,
    inReplyToId: msg.inReplyToId,
    inlineWaitExpiresAt: msg.inlineWaitExpiresAt?.toISOString() ?? null,
    contentText: msg.contentText,
    payload: (msg.payload ?? {}) as Record<string, unknown>,
    botConsumedAt: msg.botConsumedAt?.toISOString() ?? null,
    createdAt: msg.createdAt.toISOString(),
  };
}

export type BackgroundAgentRuntime = ReturnType<
  typeof createBackgroundAgentRuntime
>;

export function createBackgroundAgentRuntime(deps: BackgroundAgentRuntimeDeps) {
  const {
    database,
    queue,
    driverRegistry,
    encryptionKey,
    auditStore,
    actionCards,
    goalsStore,
    fetchFn,
    onThreadWorkChanged,
    onGoalWaitBarrierCleared,
  } = deps;

  const now = deps.now ?? (() => new Date());
  const worktreeManager = deps.worktreeManager ?? createGitWorktreeManager();
  const permissionPolicy = deps.permissionPolicy ?? createBgPermissionPolicy();
  const streamBus = deps.streamBus ?? createBgStreamBus();
  const callbackBase = deps.callbackBaseUrl.replace(/\/+$/, "");

  const recordDialRefusal = ({
    address,
    reason,
  }: {
    address: string;
    reason: string;
  }) => {
    void recordAuditEvent(auditStore, {
      eventType: "bg_agent.dial_refused",
      targetType: "background_agent",
      targetId: address,
      payload: { address, reason },
    }).catch(() => {});
  };

  // Fail-closed SSRF-hardened HTTP fetch & DNS-checked WebSocket factory injected into every
  // DriverConnectionContext across both `probe()` and live runs/watches/controls.
  const guardedFetch = (fetchFn ??
    createAgentFetch({
      allowPrivateHosts: deps.endpointOptions?.allowPrivateHosts ?? false,
      ...(deps.endpointOptions?.allowedHosts
        ? { allowedHosts: deps.endpointOptions.allowedHosts }
        : {}),
      ...(deps.endpointOptions?.thisMachineHost
        ? { thisMachineHost: deps.endpointOptions.thisMachineHost }
        : {}),
      ...(deps.endpointOptions?.fetchImpl
        ? { fetchImpl: deps.endpointOptions.fetchImpl }
        : {}),
      ...(deps.endpointOptions?.dnsLookup
        ? { dnsLookup: deps.endpointOptions.dnsLookup }
        : {}),
      onRefusal: recordDialRefusal,
    })) as typeof fetch;

  const guardedCreateWebSocket =
    deps.createWebSocket ??
    createAgentWebSocketFactory({
      allowPrivateHosts: deps.endpointOptions?.allowPrivateHosts ?? false,
      ...(deps.endpointOptions?.allowedHosts
        ? { allowedHosts: deps.endpointOptions.allowedHosts }
        : {}),
      ...(deps.endpointOptions?.thisMachineHost
        ? { thisMachineHost: deps.endpointOptions.thisMachineHost }
        : {}),
      ...(deps.endpointOptions?.createWebSocketImpl
        ? { createWebSocketImpl: deps.endpointOptions.createWebSocketImpl }
        : {}),
      ...(deps.endpointOptions?.dnsLookup
        ? { dnsLookup: deps.endpointOptions.dnsLookup }
        : {}),
      onRefusal: recordDialRefusal,
    });
  /**
   * Per-agent in-process queue ahead of `pg_advisory_xact_lock` transactions so a burst of
   * parallel dispatches on one replica never starves the Postgres connection pool waiting on the
   * same advisory lock (while `pg_advisory_xact_lock` continues to serialize across replicas).
   */
  const agentLockTails = new Map<string, Promise<void>>();
  async function withLocalAgentTxQueue<T>(
    agentId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = agentLockTails.get(agentId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    agentLockTails.set(agentId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (agentLockTails.get(agentId) === tail) {
        agentLockTails.delete(agentId);
      }
    }
  }

  /**
   * Per-session causal event queue + bounded DB write concurrency (max 4) for `recordEvent`.
   * Guarantees events emitted by a single stream (e.g. `cursor`/`usage` followed by `run.terminal`)
   * persist in emission order and prevents 50–100 concurrent SSE/WS watches from saturating the
   * Postgres connection pool or triggering Bun.SQL high-contention prepared-statement drops.
   */
  const sessionEventTails = new Map<string, Promise<void>>();
  async function withSessionEventQueue<T>(
    sessionId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = sessionEventTails.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    sessionEventTails.set(sessionId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (sessionEventTails.get(sessionId) === tail) {
        sessionEventTails.delete(sessionId);
      }
    }
  }

  let activeEventWrites = 0;
  const eventWriteWaiters: Array<() => void> = [];
  const MAX_CONCURRENT_EVENT_WRITES = 4;
  async function withEventWriteSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (activeEventWrites >= MAX_CONCURRENT_EVENT_WRITES) {
      await new Promise<void>((resolve) => {
        eventWriteWaiters.push(resolve);
      });
    }
    activeEventWrites += 1;
    try {
      return await fn();
    } finally {
      activeEventWrites -= 1;
      eventWriteWaiters.shift()?.();
    }
  }

  const credentialReader: CredentialSecretReader = deps.credentialReader ?? {
    async readSecret(id: string) {
      const [row] = await database
        .select({
          encryptedValue: credentials.encryptedValue,
          revokedAt: credentials.revokedAt,
        })
        .from(credentials)
        .where(eq(credentials.id, id))
        .limit(1);
      return row ?? null;
    },
  };

  async function resolveBotName(botId: string): Promise<string> {
    if (deps.resolveBotName) {
      const custom = await deps.resolveBotName(botId).catch(() => null);
      if (custom) return custom;
    }
    const [row] = await database
      .select({ name: agents.name })
      .from(agents)
      .where(eq(agents.id, botId))
      .limit(1);
    return row?.name ?? botId;
  }

  async function loadAgentById(id: string): Promise<BackgroundAgentRow | null> {
    const [row] = await database
      .select()
      .from(backgroundAgents)
      .where(
        and(eq(backgroundAgents.id, id), isNull(backgroundAgents.deletedAt)),
      )
      .limit(1);
    return row ?? null;
  }

  async function loadSessionAndAgent(sessionId: string): Promise<{
    session: BackgroundAgentSessionRow;
    agent: BackgroundAgentRow;
  } | null> {
    const [row] = await database
      .select({
        session: backgroundAgentSessions,
        agent: backgroundAgents,
      })
      .from(backgroundAgentSessions)
      .innerJoin(
        backgroundAgents,
        eq(backgroundAgents.id, backgroundAgentSessions.backgroundAgentId),
      )
      .where(eq(backgroundAgentSessions.id, sessionId))
      .limit(1);
    return row ?? null;
  }

  function assertCanAccessSession(
    actor: BgAgentActor,
    session: BackgroundAgentSessionRow,
  ): void {
    if (actor.role === "admin") return;
    if (session.ownerUserId !== actor.id) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
  }

  function canAccessAgent(
    actor: BgAgentActor,
    agent: BackgroundAgentRow,
  ): boolean {
    if (agent.deletedAt !== null) return false;
    if (agent.visibility === "public") return true;
    if (actor.role === "admin") return true;
    return agent.ownerUserId === actor.id;
  }

  async function decryptOptionalCredential(
    credentialId: string | null | undefined,
  ): Promise<string | null> {
    if (!credentialId) return null;
    try {
      return await decryptCredentialForUse(
        encryptionKey,
        credentialReader,
        credentialId,
      );
    } catch {
      return null;
    }
  }

  async function resolveDriverConnectionContext(
    agent: BackgroundAgentRow,
  ): Promise<DriverConnectionContext> {
    const [outboundToken, webhookSecret, deviceKey] = await Promise.all([
      decryptOptionalCredential(agent.outboundCredentialId),
      decryptOptionalCredential(agent.webhookSecretCredentialId),
      decryptOptionalCredential(agent.deviceCredentialId),
    ]);

    const ctx: DriverConnectionContext = {
      connectionId: agent.id,
      slug: agent.slug,
      name: agent.name,
      driver: agent.driver,
      executionLocality: agent.executionLocality,
      authMode: agent.authMode,
      endpointUrl: agent.endpointUrl,
      commandConfig: agent.commandConfig
        ? {
            ...agent.commandConfig,
            ...(agent.manifestId &&
            !(agent.commandConfig as { manifestId?: unknown }).manifestId
              ? { manifestId: agent.manifestId }
              : {}),
          }
        : agent.manifestId
          ? { manifestId: agent.manifestId }
          : null,
      remoteConfig: agent.remoteConfig
        ? (() => {
            const raw = agent.remoteConfig as Record<string, unknown>;
            const a2aVersion =
              raw.a2aVersion === "1.0" ||
              raw.a2aVersion === "0.3" ||
              raw.a2aVersion === "auto"
                ? raw.a2aVersion
                : undefined;
            const transportMode =
              raw.transportMode === "ws" ||
              raw.transportMode === "http_responses" ||
              raw.transportMode === "hooks_agent" ||
              raw.transportMode === "sse" ||
              raw.transportMode === "streamable_http" ||
              raw.transportMode === "a2a"
                ? raw.transportMode
                : undefined;
            const httpFallbackOnly =
              typeof raw.httpFallbackOnly === "boolean"
                ? raw.httpFallbackOnly
                : transportMode === "http_responses" ||
                    transportMode === "hooks_agent"
                  ? true
                  : undefined;
            const customHeaders =
              raw.customHeaders &&
              typeof raw.customHeaders === "object" &&
              !Array.isArray(raw.customHeaders)
                ? Object.fromEntries(
                    Object.entries(
                      raw.customHeaders as Record<string, unknown>,
                    ).filter(([, v]) => typeof v === "string") as [
                      string,
                      string,
                    ][],
                  )
                : undefined;
            const endpoints =
              raw.endpoints &&
              typeof raw.endpoints === "object" &&
              !Array.isArray(raw.endpoints)
                ? (raw.endpoints as Record<string, unknown>)
                : undefined;
            return {
              profile: agent.remoteConfig.profile,
              agentId: agent.remoteConfig.agentId,
              ...(agent.remoteConfig.sessionKeyPrefix !== undefined
                ? { sessionKeyPrefix: agent.remoteConfig.sessionKeyPrefix }
                : {}),
              ...(transportMode !== undefined ? { transportMode } : {}),
              ...(agent.remoteConfig.modelOverride !== undefined
                ? { modelOverride: agent.remoteConfig.modelOverride }
                : {}),
              ...(agent.remoteConfig.permissionMode !== undefined
                ? { permissionMode: agent.remoteConfig.permissionMode }
                : {}),
              allowTokenOnlyPush: agent.remoteConfig.allowTokenOnlyPush,
              ...(endpoints !== undefined ? { endpoints } : {}),
              ...(a2aVersion !== undefined ? { a2aVersion } : {}),
              ...(httpFallbackOnly !== undefined ? { httpFallbackOnly } : {}),
              ...(customHeaders !== undefined ? { customHeaders } : {}),
            };
          })()
        : null,
      secrets: {
        outboundToken,
        webhookSecret,
        devicePrivateKeyPem: deviceKey,
      },
      fetchFn: guardedFetch,
      createWebSocket: guardedCreateWebSocket,
    };

    if (agent.executionLocality === "desktop_bridge" && agent.hostId) {
      const hostId = agent.hostId;
      ctx.desktopBridge = {
        enqueueCommand: async (input) => {
          const cmd = await enqueueHostCommand({
            hostId,
            ownerUserId: agent.ownerUserId ?? "system",
            backgroundAgentId: input.connectionId,
            sessionId: input.sessionId ?? null,
            runId: input.runId ?? null,
            commandKind: input.op as HostCommandKind,
            priority:
              input.op === "cancel" ||
              input.op === "permission_reply" ||
              input.op === "steer" ||
              input.op === "input_reply"
                ? 1
                : 10,
            payload: input.payload,
            expiresAt: input.expiresAt,
          });
          return { commandId: cmd.id };
        },
        awaitCommandResult: async (commandId, signal) => {
          const deadline = Date.now() + 60_000;
          while (Date.now() < deadline) {
            if (signal?.aborted) {
              return { ok: false, error: "Aborted" };
            }
            const [row] = await database
              .select()
              .from(backgroundAgentHostCommands)
              .where(eq(backgroundAgentHostCommands.id, commandId))
              .limit(1);
            if (!row) return { ok: false, error: "Host command not found." };
            if (row.status === "acked") {
              return { ok: true, result: row.result };
            }
            if (row.status === "failed" || row.status === "expired") {
              const errMsg =
                row.result &&
                typeof row.result === "object" &&
                "error" in row.result
                  ? String((row.result as { error?: unknown }).error)
                  : `Host command ${row.status}.`;
              return { ok: false, error: errMsg };
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          return { ok: false, error: "Timed out waiting for Desktop host." };
        },
      };
    }

    return ctx;
  }

  function buildCallbacksForRun(input: {
    sessionId: string;
    runId: string;
    backgroundAgentId: string;
    botId: string;
    actorId: string;
    threadId: string;
    depth: number;
    originInitiator?: AuditInitiator;
    ephemeralToken: string;
    timeoutMs: number;
  }): DriverStartInput["callbacks"] {
    const ttlMs = backgroundRunAssertionTtlMs(input.timeoutMs);
    const baseOrigin = !input.originInitiator
      ? undefined
      : input.originInitiator.kind === "background_agent" ||
          input.originInitiator.kind === "handoff"
        ? input.originInitiator.origin
        : input.originInitiator;
    const runAssertion = mintBackgroundRunAssertion(
      {
        backgroundAgentId: input.backgroundAgentId,
        sessionId: input.sessionId,
        runId: input.runId,
        botId: input.botId,
        actorId: input.actorId,
        threadId: input.threadId,
        depth: input.depth,
        initiator: {
          kind: "background_agent",
          id: input.backgroundAgentId,
          sessionId: input.sessionId,
          ...(baseOrigin ? { origin: baseOrigin } : {}),
        },
      },
      encryptionKey,
      ttlMs,
      now().getTime(),
    );

    return {
      mcpSessionUrl: `${callbackBase}/api/background-agents/mcp/${encodeURIComponent(input.sessionId)}`,
      webhookUrl: `${callbackBase}/api/background-agents/callbacks/${encodeURIComponent(input.sessionId)}`,
      claudeHookBaseUrl: `${callbackBase}/api/background-agents/hooks/claude/${encodeURIComponent(input.sessionId)}`,
      ephemeralToken: input.ephemeralToken,
      runAssertion,
    };
  }

  async function buildDriverStartInput(input: {
    session: BackgroundAgentSessionRow;
    run: BackgroundAgentRunRow;
    agent: BackgroundAgentRow;
    ephemeralToken: string;
    signal: AbortSignal;
    forkFromExternalSessionId?: string;
  }): Promise<DriverStartInput> {
    const botName = await resolveBotName(input.session.botId);
    const envelope = (input.run.inputEnvelope ?? {}) as {
      prompt?: string;
      constraints?: string;
      expecting?: string;
      model?: string;
      effort?: string;
      attachments?: DriverStartInput["attachments"];
    };
    const timeoutMs = Math.max(
      30_000,
      input.run.timeoutAt.getTime() - input.run.createdAt.getTime(),
    );
    const callbacks = buildCallbacksForRun({
      sessionId: input.session.id,
      runId: input.run.id,
      backgroundAgentId: input.agent.id,
      botId: input.session.botId,
      actorId: input.session.ownerUserId,
      threadId: input.session.originThreadId,
      depth: input.session.handoffDepth,
      originInitiator: input.session.originInitiator,
      ephemeralToken: input.ephemeralToken,
      timeoutMs,
    });
    const instructions = buildBackgroundContextInstructions({
      bot: { id: input.session.botId, name: botName },
      agentName: input.agent.name,
      sessionId: input.session.id,
      runId: input.run.id,
      callbacks,
      constraints: envelope.constraints,
      expecting: envelope.expecting,
    });

    const cwd =
      input.session.worktreePath ?? input.session.workspacePath ?? undefined;

    return {
      sessionId: input.session.id,
      runId: input.run.id,
      idempotencyKey: input.run.idempotencyKey,
      bot: { id: input.session.botId, name: botName },
      ...(input.session.externalSessionId && !input.forkFromExternalSessionId
        ? { externalSessionId: input.session.externalSessionId }
        : {}),
      ...(input.forkFromExternalSessionId
        ? { forkFromExternalSessionId: input.forkFromExternalSessionId }
        : {}),
      prompt: envelope.prompt ?? "",
      instructions,
      ...(cwd ? { cwd } : {}),
      ...(envelope.model ? { model: envelope.model } : {}),
      ...(envelope.effort ? { effort: envelope.effort } : {}),
      permissionMode: input.session.permissionMode,
      ...(input.run.budgetLimitUsdMicros !== null
        ? { maxBudgetUsd: input.run.budgetLimitUsdMicros / MICROS_PER_USD }
        : {}),
      ...(envelope.attachments ? { attachments: envelope.attachments } : {}),
      callbacks,
      signal: input.signal,
    };
  }

  async function rollingDailySpendMicros(ownerUserId: string): Promise<number> {
    const since = new Date(now().getTime() - DAY_MS);
    const [row] = await database
      .select({
        total: sql<string>`coalesce(sum(${backgroundAgentRuns.costUsdMicros}), 0)::text`,
      })
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.ownerUserId, ownerUserId),
          gte(backgroundAgentRuns.createdAt, since),
        ),
      );
    const parsed = Number(row?.total ?? 0);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  async function autoBindDefaultBotIfUnset(
    agent: BackgroundAgentRow,
    botId: string,
  ): Promise<void> {
    if (!agent.allowProactiveNotify || agent.defaultBotId !== null) return;
    await database
      .update(backgroundAgents)
      .set({
        defaultBotId: botId,
        updatedAt: now(),
      })
      .where(
        and(
          eq(backgroundAgents.id, agent.id),
          isNull(backgroundAgents.defaultBotId),
          eq(backgroundAgents.allowProactiveNotify, true),
          isNull(backgroundAgents.deletedAt),
        ),
      );
  }

  async function appendMessage(input: {
    sessionId: string;
    runId?: string | null;
    direction: MessageDirection;
    kind: MessageKind;
    contentText: string;
    externalEventId?: string | null;
    inReplyToId?: string | null;
    inlineWaitSeconds?: number | null;
    payload?: Record<string, unknown>;
    botWakeupWorkKey?: string | null;
    ownerUserId?: string;
  }): Promise<{
    message: BackgroundAgentMessageRow | null;
    inserted: boolean;
  }> {
    const id = `bgm_${randomUUID()}`;
    const boundedContent = input.contentText.slice(
      0,
      MAX_MESSAGE_CONTENT_CHARS,
    );
    const inlineWaitExpr =
      input.inlineWaitSeconds && input.inlineWaitSeconds > 0
        ? sql`now() + make_interval(secs => ${input.inlineWaitSeconds})`
        : null;

    const query = database
      .insert(backgroundAgentMessages)
      .values({
        id,
        sessionId: input.sessionId,
        runId: input.runId ?? null,
        direction: input.direction,
        kind: input.kind,
        externalEventId: input.externalEventId ?? null,
        inReplyToId: input.inReplyToId ?? null,
        ...(inlineWaitExpr ? { inlineWaitExpiresAt: inlineWaitExpr } : {}),
        contentText: boundedContent,
        payload: input.payload ?? {},
        botWakeupWorkKey: input.botWakeupWorkKey ?? null,
      })
      .onConflictDoNothing()
      .returning();

    const [inserted] = await query;
    if (!inserted) {
      return { message: null, inserted: false };
    }

    if (input.ownerUserId) {
      streamBus.publish(input.ownerUserId, {
        type: "message.appended",
        sessionId: input.sessionId,
        runId: inserted.runId,
        messageId: inserted.id,
        direction: inserted.direction,
        kind: inserted.kind,
        contentText: inserted.contentText.slice(0, 500),
        ts: now().toISOString(),
      });
    }

    return { message: inserted, inserted: true };
  }

  async function upsertBackgroundActionCard(input: {
    session: BackgroundAgentSessionRow;
    agent: BackgroundAgentRow;
    sourceRef: string;
    kind: ActionCard["kind"];
    status: ActionCard["status"];
    stopReason: ActionCard["stopReason"];
    headline: string;
    summary: string;
    ctaLabel: string;
    safetyFloor?: string;
    recommendation?: string;
    rows?: ActionCard["rows"];
    preview?: ActionCard["preview"];
    icons?: ActionCard["icons"];
  }): Promise<ActionCard | null> {
    if (!actionCards) return null;
    const { card, created } = await actionCards.store.upsertCard({
      ownerUserId: input.session.ownerUserId,
      botId: input.session.botId,
      channelId: input.session.originChannelId,
      sourceKind: "background_agent",
      sourceRef: clipText(input.sourceRef, ACTION_CARD_LIMITS.sourceRefMax),
      kind: input.kind,
      status: input.status,
      stopReason: input.stopReason,
      headline: clipText(input.headline, ACTION_CARD_LIMITS.headlineMax),
      summary: clipText(
        redactSecrets(input.summary),
        ACTION_CARD_LIMITS.summaryMax,
      ),
      ctaLabel: clipText(input.ctaLabel, ACTION_CARD_LIMITS.ctaLabelMax),
      ...(input.safetyFloor
        ? {
            safetyFloor: clipText(
              input.safetyFloor,
              ACTION_CARD_LIMITS.safetyFloorMax,
            ),
          }
        : {}),
      ...(input.recommendation
        ? {
            recommendation: clipText(
              input.recommendation,
              ACTION_CARD_LIMITS.recommendationMax,
            ),
          }
        : {}),
      rows: input.rows ?? [],
      ...(input.preview ? { preview: input.preview } : {}),
      ...(input.icons ? { icons: input.icons } : {}),
    });

    await database
      .update(backgroundAgentSessions)
      .set({
        actionCardId: card.id,
        updatedAt: now(),
      })
      .where(eq(backgroundAgentSessions.id, input.session.id));

    actionCards.events.publish(input.session.ownerUserId, {
      type: created ? "card.created" : "card.updated",
      card,
    });
    return card;
  }

  /**
   * Attempts to increment `wakeup_count` and enqueue `bg_agent.callback`.
   * If `wakeup_count >= limits.maxWakeupsPerSession`, trips the loop circuit breaker:
   * transitions session -> `waiting_human`, audits `bg_agent.loop_breaker_tripped`,
   * upserts a Tier-2 `/board` Action Card, and does NOT wake the Bot!
   */
  async function scheduleBotWakeupOrTripBreaker(input: {
    session: BackgroundAgentSessionRow;
    agent: BackgroundAgentRow;
    reason: string;
  }): Promise<{ woken: boolean; breakerTripped: boolean; workKey?: string }> {
    const limits = parseLimits(input.agent.limitsConfig);
    const maxWakeups = limits.maxWakeupsPerSession;

    // Atomic conditional increment so concurrent callbacks cannot bypass `maxWakeups`.
    const [incremented] = await database
      .update(backgroundAgentSessions)
      .set({
        wakeupCount: sql`${backgroundAgentSessions.wakeupCount} + 1`,
        lastCallbackAt: now(),
        updatedAt: now(),
      })
      .where(
        and(
          eq(backgroundAgentSessions.id, input.session.id),
          sql`${backgroundAgentSessions.wakeupCount} < ${maxWakeups}`,
        ),
      )
      .returning();

    if (!incremented) {
      // Loop breaker tripped!
      const [current] = await database
        .update(backgroundAgentSessions)
        .set({
          status: "waiting_human",
          lastCallbackAt: now(),
          updatedAt: now(),
        })
        .where(eq(backgroundAgentSessions.id, input.session.id))
        .returning();

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.loop_breaker_tripped",
        targetType: "background_agent_session",
        targetId: input.session.id,
        actorUserId: input.session.ownerUserId,
        initiator: {
          kind: "background_agent",
          id: input.agent.id,
          sessionId: input.session.id,
        },
        payload: {
          backgroundAgentId: input.agent.id,
          botId: input.session.botId,
          wakeupCount: current?.wakeupCount ?? maxWakeups,
          maxWakeups,
          reason: input.reason,
        },
      });

      await upsertBackgroundActionCard({
        session: current ?? input.session,
        agent: input.agent,
        sourceRef: `bg-session:${input.session.id}`,
        kind: "steps",
        status: "needs_you",
        stopReason: "decision",
        headline: `${input.agent.name} paused — loop limit reached (${maxWakeups}/${maxWakeups} wakeups)`,
        summary: `Session "${input.session.title}" reached the automatic Bot wakeup limit (${maxWakeups}). Review progress and approve to reset the budget and continue, or dismiss to stop.`,
        ctaLabel: "Reset & Continue",
        safetyFloor:
          "Loop circuit breaker resets only after explicit human confirmation.",
        icons: ["warning", "bot"],
        rows: [
          {
            key: "Session",
            lead: input.session.title,
            tone: "warn",
            details: [
              { k: "Agent", v: input.agent.name },
              {
                k: "Wakeups",
                v: `${current?.wakeupCount ?? maxWakeups}/${maxWakeups}`,
              },
              {
                k: "Spend",
                v: formatUsd(
                  current?.totalCostUsdMicros ??
                    input.session.totalCostUsdMicros,
                ),
              },
            ],
          },
        ],
      });

      streamBus.publish(input.session.ownerUserId, {
        type: "session.updated",
        sessionId: input.session.id,
        backgroundAgentId: input.agent.id,
        botId: input.session.botId,
        status: "waiting_human",
        title: input.session.title,
        wakeupCount: current?.wakeupCount ?? maxWakeups,
        totalCostUsdMicros:
          current?.totalCostUsdMicros ?? input.session.totalCostUsdMicros,
        ts: now().toISOString(),
      });

      return { woken: false, breakerTripped: true };
    }

    // Strictly monotonic unique key so human resets (`wakeupCount = 0`) NEVER collide
    // with retained finished `work_items` rows from prior wakeups.
    const workKey = `cb:${input.session.id}:${randomUUID()}`;
    await queue.offer({
      kind: BG_AGENT_CALLBACK_KIND,
      key: workKey,
      payload: {
        sessionId: input.session.id,
        busyRetries: 0,
      } satisfies CallbackWorkPayload,
    });

    streamBus.publish(input.session.ownerUserId, {
      type: "session.updated",
      sessionId: input.session.id,
      backgroundAgentId: input.agent.id,
      botId: input.session.botId,
      status: incremented.status,
      title: incremented.title,
      wakeupCount: incremented.wakeupCount,
      totalCostUsdMicros: incremented.totalCostUsdMicros,
      ts: now().toISOString(),
    });

    return { woken: true, breakerTripped: false, workKey };
  }

  async function syncGoalWaitBarrierOnSessionOpen(input: {
    ownerUserId: string;
    botId: string;
    sessionId: string;
    agentName: string;
  }): Promise<string | null> {
    if (!goalsStore) return null;
    const goal = await goalsStore
      .getLatestForOwner(input.ownerUserId, input.botId)
      .catch(() => null);
    if (goal?.status !== "active") return null;

    const openSessions = await database
      .select({ id: backgroundAgentSessions.id })
      .from(backgroundAgentSessions)
      .where(
        and(
          eq(backgroundAgentSessions.ownerUserId, input.ownerUserId),
          eq(backgroundAgentSessions.botId, input.botId),
          eq(backgroundAgentSessions.botGoalId, goal.id),
          inArray(backgroundAgentSessions.status, [...OPEN_SESSION_STATUSES]),
        ),
      );

    const hasMultiple =
      openSessions.filter((row) => row.id !== input.sessionId).length > 0;
    const target = hasMultiple
      ? "background_agents"
      : `bg-session:${input.sessionId}`;
    const reason = hasMultiple
      ? "Waiting for active Background Agents to finish."
      : `Waiting for Background Agent ${input.agentName} (${input.sessionId}).`;

    await goalsStore
      .setWaitBarrierForOwner(input.ownerUserId, input.botId, {
        type: "session",
        target,
        reason,
      })
      .catch(() => null);

    return goal.id;
  }

  async function clearGoalWaitBarrierIfDone(
    session: BackgroundAgentSessionRow,
  ): Promise<void> {
    if (!goalsStore || !session.botGoalId) return;
    const remaining = await database
      .select({ id: backgroundAgentSessions.id })
      .from(backgroundAgentSessions)
      .where(
        and(
          eq(backgroundAgentSessions.botGoalId, session.botGoalId),
          inArray(backgroundAgentSessions.status, [...OPEN_SESSION_STATUSES]),
        ),
      )
      .limit(1);

    if (remaining.length > 0) return;

    const clearedSingle = await goalsStore
      .clearWaitBarrierIfMatches(
        session.ownerUserId,
        session.botId,
        `bg-session:${session.id}`,
      )
      .catch(() => null);
    const clearedMulti = clearedSingle
      ? null
      : await goalsStore
          .clearWaitBarrierIfMatches(
            session.ownerUserId,
            session.botId,
            "background_agents",
          )
          .catch(() => null);

    if (clearedSingle || clearedMulti) {
      await onGoalWaitBarrierCleared?.({
        userId: session.ownerUserId,
        botId: session.botId,
        threadId: session.originThreadId,
        channelId: session.originChannelId,
      }).catch(() => {});
    }
  }

  async function enqueueControl(
    sessionId: string,
    msgId: string,
    payload: ControlWorkPayload,
  ): Promise<void> {
    await queue.offer({
      kind: BG_AGENT_CONTROL_KIND,
      key: `ctrl:${sessionId}:${msgId}`,
      payload: payload as unknown as Record<string, unknown>,
    });
  }

  async function enqueueHostCommand(input: {
    hostId: string;
    ownerUserId: string;
    backgroundAgentId: string;
    sessionId?: string | null;
    runId?: string | null;
    commandKind: HostCommandKind;
    priority?: number;
    payload?: Record<string, unknown>;
    expiresAt?: Date;
  }): Promise<BackgroundAgentHostCommandRow> {
    const id = `bgh_${randomUUID()}`;
    const [row] = await database
      .insert(backgroundAgentHostCommands)
      .values({
        id,
        hostId: input.hostId,
        ownerUserId: input.ownerUserId,
        backgroundAgentId: input.backgroundAgentId,
        sessionId: input.sessionId ?? null,
        runId: input.runId ?? null,
        commandKind: input.commandKind,
        priority: input.priority ?? 10,
        payload: {
          ...(input.payload ?? {}),
          ...(input.expiresAt
            ? { expiresAt: input.expiresAt.toISOString() }
            : {
                expiresAt: new Date(
                  now().getTime() + DEFAULT_HOST_COMMAND_TTL_MS,
                ).toISOString(),
              }),
        },
        status: "pending",
      })
      .returning();
    if (!row) {
      throw new Error("Failed to enqueue background agent host command.");
    }
    return row;
  }

  /**
   * Executes a per-run atomic budget circuit breaker when `cost_usd_micros` exceeds
   * `budget_limit_usd_micros` or the owner's rolling 24h spend exceeds `maxDailyCostUsd`.
   */
  async function tripBudgetBreaker(input: {
    session: BackgroundAgentSessionRow;
    run: BackgroundAgentRunRow;
    agent: BackgroundAgentRow;
    reason: string;
    runCostMicros: number;
    dailyCostMicros: number;
    limitUsd: number;
  }): Promise<boolean> {
    const timestamp = now();
    const [latched] = await database
      .update(backgroundAgentRuns)
      .set({
        status: "budget_exceeded",
        callbackNonceHash: null,
        error: input.reason,
        finishedAt: timestamp,
        updatedAt: timestamp,
      })
      .where(
        and(
          eq(backgroundAgentRuns.id, input.run.id),
          inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      )
      .returning();

    if (!latched) return false;

    const [updatedSession] = await database
      .update(backgroundAgentSessions)
      .set({
        status: "waiting_human",
        pendingPermissionId: null,
        pendingQuestionId: null,
        updatedAt: timestamp,
      })
      .where(eq(backgroundAgentSessions.id, input.session.id))
      .returning();

    const { message } = await appendMessage({
      sessionId: input.session.id,
      runId: input.run.id,
      direction: "system",
      kind: "decision_needed",
      contentText: input.reason,
      payload: {
        budgetBreaker: true,
        runCostMicros: input.runCostMicros,
        dailyCostMicros: input.dailyCostMicros,
        limitUsd: input.limitUsd,
      },
      ownerUserId: input.session.ownerUserId,
    });

    await enqueueControl(input.session.id, message?.id ?? randomUUID(), {
      op: "cancel",
      sessionId: input.session.id,
      runId: input.run.id,
      reason: input.reason,
    });

    await recordAuditEvent(auditStore, {
      eventType: "bg_agent.budget_breaker_tripped",
      targetType: "background_agent_run",
      targetId: input.run.id,
      actorUserId: input.session.ownerUserId,
      initiator: {
        kind: "background_agent",
        id: input.agent.id,
        sessionId: input.session.id,
      },
      payload: {
        sessionId: input.session.id,
        backgroundAgentId: input.agent.id,
        botId: input.session.botId,
        runCostMicros: input.runCostMicros,
        dailyCostMicros: input.dailyCostMicros,
        limitUsd: input.limitUsd,
        reason: input.reason,
      },
    });

    await upsertBackgroundActionCard({
      session: updatedSession ?? input.session,
      agent: input.agent,
      sourceRef: `bg-session:${input.session.id}`,
      kind: "choice",
      status: "needs_you",
      stopReason: "decision",
      headline: `${input.agent.name} stopped — USD budget cap reached`,
      summary: input.reason,
      ctaLabel: "Confirm decision",
      safetyFloor:
        "Spend circuit breaker halted execution automatically. Choose whether to raise budget or keep partial work.",
      icons: ["payment", "warning"],
      preview: {
        type: "choices",
        options: [
          {
            id: "raise_budget_resume",
            title: "Raise Budget & Resume",
            meta: "Reset wakeup counter and resume this session with an increased cap",
          },
          {
            id: "keep_partial_close",
            title: "Keep Partial Diff & Close",
            meta: "Preserve current worktree changes for review without spending more",
          },
        ],
      },
      rows: [
        {
          key: "Spend",
          lead: `Run ${formatUsd(input.runCostMicros)} · 24h ${formatUsd(input.dailyCostMicros)}`,
          tone: "danger",
        },
      ],
    });

    streamBus.publish(input.session.ownerUserId, {
      type: "run.updated",
      sessionId: input.session.id,
      runId: input.run.id,
      backgroundAgentId: input.agent.id,
      status: "budget_exceeded",
      costUsdMicros: input.runCostMicros,
      ts: timestamp.toISOString(),
    });
    streamBus.publish(input.session.ownerUserId, {
      type: "session.updated",
      sessionId: input.session.id,
      backgroundAgentId: input.agent.id,
      botId: input.session.botId,
      status: "waiting_human",
      title: input.session.title,
      totalCostUsdMicros:
        updatedSession?.totalCostUsdMicros ?? input.session.totalCostUsdMicros,
      ts: timestamp.toISOString(),
    });

    return true;
  }

  /**
   * Attempts a cross-replica atomic inline-reply CAS for a blocking MCP `ask_bot` question.
   * Returns `{ delivered: true, replyId }` ONLY if this transaction cleared `inline_wait_expires_at`
   * before DB `now()`. Otherwise returns `{ delivered: false }`.
   */
  async function tryInlineReplyCas(input: {
    sessionId: string;
    questionId: string;
    direction: "bot_to_agent" | "human_to_agent";
    contentText: string;
    actorUserId: string;
    fromHuman: boolean;
  }): Promise<{ delivered: true; replyId: string } | { delivered: false }> {
    return database.transaction(async (tx) => {
      const [claimed] = await tx
        .update(backgroundAgentMessages)
        .set({ inlineWaitExpiresAt: null })
        .where(
          and(
            eq(backgroundAgentMessages.id, input.questionId),
            eq(backgroundAgentMessages.sessionId, input.sessionId),
            sql`${backgroundAgentMessages.inlineWaitExpiresAt} > now()`,
          ),
        )
        .returning({
          id: backgroundAgentMessages.id,
          runId: backgroundAgentMessages.runId,
        });

      if (!claimed) {
        return { delivered: false };
      }

      const replyId = `bgm_${randomUUID()}`;
      await tx.insert(backgroundAgentMessages).values({
        id: replyId,
        sessionId: input.sessionId,
        runId: claimed.runId,
        direction: input.direction,
        kind: "reply",
        inReplyToId: claimed.id,
        contentText: input.contentText.slice(0, MAX_MESSAGE_CONTENT_CHARS),
        payload: { inline: true },
      });

      await tx
        .update(backgroundAgentSessions)
        .set({
          pendingQuestionId: null,
          status: "running",
          ...(input.fromHuman ? { wakeupCount: 0 } : {}),
          updatedAt: now(),
        })
        .where(eq(backgroundAgentSessions.id, input.sessionId));

      if (claimed.runId) {
        await tx
          .update(backgroundAgentRuns)
          .set({ status: "running", updatedAt: now() })
          .where(
            and(
              eq(backgroundAgentRuns.id, claimed.runId),
              eq(backgroundAgentRuns.status, "waiting_input"),
            ),
          );
      }

      const notifyPayload = JSON.stringify({
        sessionId: input.sessionId,
        questionId: claimed.id,
        replyId,
      });
      await tx.execute(
        sql`select pg_notify(${BG_REPLY_NOTIFY_CHANNEL}, ${notifyPayload})`,
      );

      return { delivered: true, replyId };
    });
  }

  async function createSession(
    input: CreateSessionInput,
  ): Promise<BgSessionSummaryDto> {
    const agent = await loadAgentById(input.backgroundAgentId);
    if (!agent || !canAccessAgent(input.actor, agent)) {
      throw new BgAgentNotFoundError("Background agent not found.");
    }
    if (!agent.enabled || agent.status === "paused") {
      throw new BgAgentConflictError(
        `Background agent "${agent.name}" is currently paused or disabled.`,
      );
    }

    const limits = parseLimits(agent.limitsConfig);
    const depth = input.handoffDepth ?? 1;
    if (depth > limits.maxDepth) {
      throw new BgAgentConflictError(
        `Handoff depth ${depth} exceeds maxDepth ${limits.maxDepth} for "${agent.name}".`,
      );
    }

    const sessionId = `bgs_${randomUUID()}`;
    const permissionMode: PermissionMode =
      input.permissionMode ??
      agent.remoteConfig?.permissionMode ??
      (agent.executionLocality === "sandbox"
        ? "full_auto_sandbox"
        : "worktree_auto");
    const callbackMode: CallbackMode = input.callbackMode ?? "wake_bot";

    let workspacePath: string | null = null;
    let worktreePath: string | null = null;
    let worktreeBranch: string | null = null;
    let worktreeBaseCommit: string | null = null;
    let worktreeState: BackgroundAgentSessionRow["worktreeState"] = "none";

    if (
      agent.executionLocality === "local_host" ||
      input.workspace !== undefined
    ) {
      workspacePath = worktreeManager.resolveConfinedWorkspace(
        input.workspace,
        agent.commandConfig,
      );
    }

    const wantsWorktree =
      agent.executionLocality === "local_host" &&
      workspacePath !== null &&
      agent.commandConfig?.worktreeEnabled !== false &&
      agent.capabilities?.gitWorktree !== false;

    if (wantsWorktree && workspacePath) {
      const isRepo = await worktreeManager.isGitRepo(workspacePath);
      if (isRepo) {
        const provisioned = await worktreeManager.createWorktree({
          repoDir: workspacePath,
          agentSlug: agent.slug,
          sessionId,
          allowedWorkspaces: agent.commandConfig?.allowedWorkspaces,
        });
        workspacePath = provisioned.repoRoot;
        worktreePath = provisioned.worktreePath;
        worktreeBranch = provisioned.branch;
        worktreeBaseCommit = provisioned.baseCommit;
        worktreeState = "active";
      }
    }

    let botGoalId = input.botGoalId ?? null;
    if (!botGoalId && goalsStore) {
      const activeGoal = await goalsStore
        .getLatestForOwner(input.actor.id, input.botId)
        .catch(() => null);
      if (activeGoal && activeGoal.status === "active") {
        botGoalId = activeGoal.id;
      }
    }

    const [created] = await database
      .insert(backgroundAgentSessions)
      .values({
        id: sessionId,
        backgroundAgentId: agent.id,
        ownerUserId: input.actor.id,
        botId: input.botId,
        originChannelId: input.originChannelId ?? null,
        originThreadId: input.originThreadId,
        originRunId: input.originRunId ?? null,
        originInitiator: input.originInitiator ?? PERSON_INITIATOR,
        handoffDepth: depth,
        parentSessionId: input.parentSessionId ?? null,
        workspacePath,
        worktreePath,
        worktreeBranch,
        worktreeBaseCommit,
        worktreeState,
        title: deriveTitle(input.title),
        status: "active",
        callbackMode,
        permissionMode,
        botGoalId,
        ...(input.metadata ? { metadata: input.metadata } : {}),
      })
      .returning();

    if (!created) {
      throw new Error("Failed to create background agent session.");
    }

    await autoBindDefaultBotIfUnset(agent, input.botId);

    if (botGoalId) {
      await syncGoalWaitBarrierOnSessionOpen({
        ownerUserId: input.actor.id,
        botId: input.botId,
        sessionId: created.id,
        agentName: agent.name,
      });
    }

    streamBus.publish(input.actor.id, {
      type: "session.updated",
      sessionId: created.id,
      backgroundAgentId: agent.id,
      botId: created.botId,
      status: created.status,
      title: created.title,
      wakeupCount: created.wakeupCount,
      totalCostUsdMicros: created.totalCostUsdMicros,
      ts: now().toISOString(),
    });
    void onThreadWorkChanged?.(created.originThreadId).catch(() => {});

    const botName = await resolveBotName(created.botId);
    return toSessionSummaryDto(created, agent, { botName });
  }

  async function startRun(input: StartRunInput): Promise<{
    run: BgRunDto;
    session: BgSessionSummaryDto;
    ephemeralToken: string;
    runAssertion: string;
    deduplicated: boolean;
  }> {
    const loaded = await loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    const { session, agent } = loaded;
    assertCanAccessSession(input.actor, session);

    if (
      !agent.enabled ||
      agent.deletedAt !== null ||
      agent.status === "paused"
    ) {
      throw new BgAgentConflictError(
        `Background agent "${agent.name}" is paused or disabled.`,
      );
    }

    const limits = parseLimits(agent.limitsConfig);
    if (session.handoffDepth > limits.maxDepth) {
      throw new BgAgentConflictError(
        `Handoff depth ${session.handoffDepth} exceeds maxDepth ${limits.maxDepth}.`,
      );
    }

    const dailySpend = await rollingDailySpendMicros(session.ownerUserId);
    const maxDailyMicros = Math.round(limits.maxDailyCostUsd * MICROS_PER_USD);
    if (dailySpend >= maxDailyMicros) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.budget_breaker_tripped",
        targetType: "background_agent",
        targetId: agent.id,
        actorUserId: session.ownerUserId,
        payload: {
          sessionId: session.id,
          dailyCostMicros: dailySpend,
          maxDailyCostUsd: limits.maxDailyCostUsd,
          reason: "daily_budget_exceeded_before_dispatch",
        },
      });
      throw new BgAgentConflictError(
        `Daily Background Agent spend limit ($${limits.maxDailyCostUsd}) reached.`,
      );
    }

    const maxRunMicros = Math.round(limits.maxRunCostUsd * MICROS_PER_USD);
    const requestedMicros =
      input.maxBudgetUsd !== undefined
        ? Math.round(input.maxBudgetUsd * MICROS_PER_USD)
        : maxRunMicros;
    const budgetLimitUsdMicros = Math.min(requestedMicros, maxRunMicros);

    const envelope = {
      prompt: input.prompt,
      ...(input.constraints ? { constraints: input.constraints } : {}),
      ...(input.expecting ? { expecting: input.expecting } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.attachments ? { attachments: input.attachments } : {}),
    };

    const idempotencyKey = createHash("sha256")
      .update(
        JSON.stringify([
          input.actor.id,
          input.originRunId ?? session.originRunId ?? "",
          session.id,
          agent.id,
          envelope,
          input.idempotencySalt ?? "",
        ]),
      )
      .digest("hex");

    const ephemeralToken = mintEphemeralCallbackToken();
    const callbackNonceHash = hashCallbackToken(ephemeralToken);
    const encryptedCallbackToken = await encryptSecret(
      encryptionKey,
      ephemeralToken,
    );
    const timeoutMs = limits.defaultTimeoutSec * 1_000;
    const assertionTtlMs = backgroundRunAssertionTtlMs(timeoutMs);
    const currentNow = now();
    const timeoutAt = new Date(currentNow.getTime() + timeoutMs);
    const callbackExpiresAt = new Date(currentNow.getTime() + assertionTtlMs);

    const txResult = await withLocalAgentTxQueue(agent.id, () =>
      database.transaction(async (tx) => {
        // Serialize per-agent concurrency checks across all replicas.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`bg_agent_conc:${agent.id}`}))`,
        );

        // Idempotency check inside the lock.
        const [existingByKey] = await tx
          .select()
          .from(backgroundAgentRuns)
          .where(
            and(
              eq(backgroundAgentRuns.ownerUserId, session.ownerUserId),
              eq(backgroundAgentRuns.idempotencyKey, idempotencyKey),
            ),
          )
          .limit(1);

        if (existingByKey) {
          return { run: existingByKey, deduplicated: true };
        }

        const [activeCountRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(backgroundAgentRuns)
          .where(
            and(
              eq(backgroundAgentRuns.backgroundAgentId, agent.id),
              inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
            ),
          );

        if ((activeCountRow?.count ?? 0) >= limits.maxConcurrentRuns) {
          throw new BgAgentConflictError(
            `Background agent "${agent.name}" is already at its concurrency limit (${limits.maxConcurrentRuns} active runs).`,
          );
        }

        const [maxRunRow] = await tx
          .select({
            maxNum: sql<number>`coalesce(max(${backgroundAgentRuns.runNumber}), 0)::int`,
          })
          .from(backgroundAgentRuns)
          .where(eq(backgroundAgentRuns.sessionId, session.id));

        const nextRunNumber = (maxRunRow?.maxNum ?? 0) + 1;
        const runId = `bgr_${randomUUID()}`;

        const [insertedRun] = await tx
          .insert(backgroundAgentRuns)
          .values({
            id: runId,
            sessionId: session.id,
            backgroundAgentId: agent.id,
            ownerUserId: session.ownerUserId,
            botId: session.botId,
            runNumber: nextRunNumber,
            idempotencyKey,
            status: "queued",
            inputEnvelope: envelope,
            budgetLimitUsdMicros,
            callbackNonceHash,
            callbackExpiresAt,
            timeoutAt,
          })
          .returning();

        if (!insertedRun) {
          throw new Error("Failed to insert background agent run.");
        }

        await tx.insert(backgroundAgentMessages).values({
          id: `bgm_${randomUUID()}`,
          sessionId: session.id,
          runId: insertedRun.id,
          direction: "bot_to_agent",
          kind: "dispatch",
          contentText: input.prompt.slice(0, MAX_MESSAGE_CONTENT_CHARS),
          payload: {
            runNumber: nextRunNumber,
            ...(input.constraints ? { constraints: input.constraints } : {}),
            ...(input.expecting ? { expecting: input.expecting } : {}),
          },
        });

        await tx
          .update(backgroundAgentSessions)
          .set({
            status: "active",
            closedAt: null,
            updatedAt: currentNow,
          })
          .where(eq(backgroundAgentSessions.id, session.id));

        return { run: insertedRun, deduplicated: false };
      }),
    );

    await autoBindDefaultBotIfUnset(agent, session.botId);

    const dispatchKey = input.originRunId
      ? `disp:${input.originRunId}:${txResult.run.id}`
      : `disp:${txResult.run.id}`;

    if (!txResult.deduplicated) {
      const offerOutcome = await queue.offer({
        kind: BG_AGENT_DISPATCH_KIND,
        key: dispatchKey,
        payload: {
          sessionId: session.id,
          runId: txResult.run.id,
          encryptedCallbackToken,
          ...(input.forkFromExternalSessionId
            ? { forkFromExternalSessionId: input.forkFromExternalSessionId }
            : {}),
        } satisfies DispatchWorkPayload,
        ...(input.originRunId && input.maxPerOriginRun !== undefined
          ? {
              atMost: {
                keyPrefix: `disp:${input.originRunId}:`,
                max: input.maxPerOriginRun,
              },
            }
          : {}),
      });

      if (offerOutcome === "refused") {
        // Fan-out cap exceeded for this origin turn — mark run cancelled so concurrency isn't leaked!
        await database
          .update(backgroundAgentRuns)
          .set({
            status: "cancelled",
            callbackNonceHash: null,
            error: "Per-turn Background Agent fan-out cap reached.",
            finishedAt: now(),
            updatedAt: now(),
          })
          .where(eq(backgroundAgentRuns.id, txResult.run.id));

        await recordAuditEvent(auditStore, {
          eventType: "bg_agent.dispatch_refused",
          targetType: "background_agent",
          targetId: agent.id,
          actorUserId: session.ownerUserId,
          payload: {
            sessionId: session.id,
            botId: session.botId,
            reason: "fan_out_cap",
            maxPerOriginRun: input.maxPerOriginRun,
          },
        });
        throw new BgAgentConflictError(
          `This turn has already dispatched the maximum of ${input.maxPerOriginRun} Background Agents.`,
        );
      }

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.dispatched",
        targetType: "background_agent_run",
        targetId: txResult.run.id,
        actorUserId: session.ownerUserId,
        initiator: session.originInitiator,
        payload: {
          sessionId: session.id,
          backgroundAgentId: agent.id,
          botId: session.botId,
          runNumber: txResult.run.runNumber,
          depth: session.handoffDepth,
        },
      });
    }

    const callbacks = buildCallbacksForRun({
      sessionId: session.id,
      runId: txResult.run.id,
      backgroundAgentId: agent.id,
      botId: session.botId,
      actorId: session.ownerUserId,
      threadId: session.originThreadId,
      depth: session.handoffDepth,
      originInitiator: session.originInitiator,
      ephemeralToken,
      timeoutMs,
    });

    streamBus.publish(session.ownerUserId, {
      type: "run.updated",
      sessionId: session.id,
      runId: txResult.run.id,
      backgroundAgentId: agent.id,
      status: txResult.run.status,
      ts: now().toISOString(),
    });
    void onThreadWorkChanged?.(session.originThreadId).catch(() => {});

    const botName = await resolveBotName(session.botId);
    return {
      run: toRunDto(txResult.run),
      session: toSessionSummaryDto(session, agent, {
        botName,
        latestRun: txResult.run,
      }),
      ephemeralToken,
      runAssertion: callbacks.runAssertion,
      deduplicated: txResult.deduplicated,
    };
  }

  async function steerSession(input: {
    actor: BgAgentActor;
    sessionId: string;
    instruction: string;
    mode?: "auto" | "steer" | "follow_up";
    fromHuman?: boolean;
    clearPendingQuestion?: boolean;
  }): Promise<{
    sessionId: string;
    runId: string;
    messageId: string;
    startedNewRun: boolean;
  }> {
    const loaded = await loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    const { session, agent } = loaded;
    assertCanAccessSession(input.actor, session);

    const [activeRun] = await database
      .select()
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.sessionId, session.id),
          inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      )
      .orderBy(desc(backgroundAgentRuns.runNumber))
      .limit(1);

    const shouldClearQuestion = Boolean(
      input.clearPendingQuestion ||
        session.status === "waiting_bot" ||
        session.pendingQuestionId,
    );
    if (input.fromHuman || shouldClearQuestion) {
      await database
        .update(backgroundAgentSessions)
        .set({
          ...(input.fromHuman ? { wakeupCount: 0 } : {}),
          ...(shouldClearQuestion
            ? {
                pendingQuestionId: null,
                ...(session.status === "waiting_bot"
                  ? { status: activeRun ? "running" : "active" }
                  : {}),
              }
            : {}),
          updatedAt: now(),
        })
        .where(eq(backgroundAgentSessions.id, session.id));
    }

    const mode = input.mode ?? "auto";

    if (!activeRun || mode === "follow_up") {
      // No active run (or explicit follow_up): start a new resumed run on the same session!
      const started = await startRun({
        actor: input.actor,
        sessionId: session.id,
        prompt: input.instruction,
        idempotencySalt: `steer-${randomUUID()}`,
      });
      return {
        sessionId: session.id,
        runId: started.run.id,
        messageId: started.run.id,
        startedNewRun: true,
      };
    }

    const { message } = await appendMessage({
      sessionId: session.id,
      runId: activeRun.id,
      direction: input.fromHuman ? "human_to_agent" : "bot_to_agent",
      kind: "steer",
      contentText: input.instruction,
      payload: { mode, consumedByHook: false },
      ownerUserId: session.ownerUserId,
    });
    const messageId = message?.id ?? `bgm_${randomUUID()}`;

    await enqueueControl(session.id, messageId, {
      op: "steer",
      sessionId: session.id,
      runId: activeRun.id,
      instruction: input.instruction,
      mode,
    });

    await recordAuditEvent(auditStore, {
      eventType: "bg_agent.steered",
      targetType: "background_agent_session",
      targetId: session.id,
      actorUserId: input.actor.id,
      initiator: input.fromHuman ? PERSON_INITIATOR : session.originInitiator,
      payload: {
        backgroundAgentId: agent.id,
        runId: activeRun.id,
        mode,
        fromHuman: Boolean(input.fromHuman),
      },
    });

    return {
      sessionId: session.id,
      runId: activeRun.id,
      messageId,
      startedNewRun: false,
    };
  }

  async function replyToSession(input: {
    actor: BgAgentActor;
    sessionId: string;
    message: string;
    inReplyTo?: string;
    mode?: "auto" | "steer" | "follow_up";
    fromHuman?: boolean;
  }): Promise<
    | { delivered: "inline"; sessionId: string; replyId: string }
    | {
        delivered: "input_reply";
        sessionId: string;
        runId: string;
        messageId: string;
      }
    | {
        delivered: "steer" | "new_run";
        sessionId: string;
        runId: string;
        messageId: string;
      }
  > {
    const loaded = await loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    const { session, agent } = loaded;
    assertCanAccessSession(input.actor, session);

    const fromHuman = Boolean(input.fromHuman);
    const questionId =
      input.inReplyTo ?? session.pendingQuestionId ?? undefined;

    if (questionId) {
      const cas = await tryInlineReplyCas({
        sessionId: session.id,
        questionId,
        direction: fromHuman ? "human_to_agent" : "bot_to_agent",
        contentText: input.message,
        actorUserId: input.actor.id,
        fromHuman,
      });

      if (cas.delivered) {
        await recordAuditEvent(auditStore, {
          eventType: "bg_agent.replied",
          targetType: "background_agent_session",
          targetId: session.id,
          actorUserId: input.actor.id,
          initiator: fromHuman ? PERSON_INITIATOR : session.originInitiator,
          payload: {
            backgroundAgentId: agent.id,
            questionId,
            replyId: cas.replyId,
            inline: true,
          },
        });
        return {
          delivered: "inline",
          sessionId: session.id,
          replyId: cas.replyId,
        };
      }
    }

    if (fromHuman) {
      await database
        .update(backgroundAgentSessions)
        .set({ wakeupCount: 0, updatedAt: now() })
        .where(eq(backgroundAgentSessions.id, session.id));
    }

    // Check if an active `waiting_input` run expects an interactive `respondInput`.
    const [waitingRun] = await database
      .select()
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.sessionId, session.id),
          eq(backgroundAgentRuns.status, "waiting_input"),
        ),
      )
      .orderBy(desc(backgroundAgentRuns.runNumber))
      .limit(1);

    if (waitingRun && questionId) {
      const { message } = await appendMessage({
        sessionId: session.id,
        runId: waitingRun.id,
        direction: fromHuman ? "human_to_agent" : "bot_to_agent",
        kind: "reply",
        inReplyToId: questionId,
        contentText: input.message,
        ownerUserId: session.ownerUserId,
      });
      const messageId = message?.id ?? `bgm_${randomUUID()}`;

      const [questionRow] = await database
        .select({ payload: backgroundAgentMessages.payload })
        .from(backgroundAgentMessages)
        .where(eq(backgroundAgentMessages.id, questionId))
        .limit(1);
      const rawRequestId = (
        questionRow?.payload as { requestId?: unknown } | undefined
      )?.requestId;
      const requestId =
        typeof rawRequestId === "string" && rawRequestId
          ? rawRequestId
          : questionId;

      await database
        .update(backgroundAgentSessions)
        .set({
          pendingQuestionId: null,
          status: "running",
          updatedAt: now(),
        })
        .where(eq(backgroundAgentSessions.id, session.id));

      await database
        .update(backgroundAgentRuns)
        .set({ status: "running", updatedAt: now() })
        .where(eq(backgroundAgentRuns.id, waitingRun.id));

      await enqueueControl(session.id, messageId, {
        op: "input_reply",
        sessionId: session.id,
        runId: waitingRun.id,
        requestId,
        answer: input.message,
      });

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.replied",
        targetType: "background_agent_session",
        targetId: session.id,
        actorUserId: input.actor.id,
        initiator: fromHuman ? PERSON_INITIATOR : session.originInitiator,
        payload: {
          backgroundAgentId: agent.id,
          runId: waitingRun.id,
          questionId,
          requestId,
          inline: false,
        },
      });

      return {
        delivered: "input_reply",
        sessionId: session.id,
        runId: waitingRun.id,
        messageId,
      };
    }

    // Otherwise fall through to steer or follow-up run!
    const steered = await steerSession({
      actor: input.actor,
      sessionId: session.id,
      instruction: input.message,
      mode: input.mode ?? "auto",
      fromHuman,
      clearPendingQuestion: Boolean(questionId || session.pendingQuestionId),
    });
    return {
      delivered: steered.startedNewRun ? "new_run" : "steer",
      sessionId: steered.sessionId,
      runId: steered.runId,
      messageId: steered.messageId,
    };
  }

  async function dispatchFromBot(
    input: DispatchFromBotInput,
  ): Promise<DispatchFromBotResult> {
    const agent = await loadAgentById(input.backgroundAgentId);
    if (!agent || !canAccessAgent(input.actor, agent)) {
      return {
        ok: false,
        reason: "not_found",
        refusal:
          "That Background Agent was not found or is not available to you.",
      };
    }
    if (!agent.enabled || agent.status === "paused") {
      return {
        ok: false,
        reason: "paused",
        refusal: `${agent.name} is currently paused or disabled, so nothing was dispatched.`,
      };
    }

    const limits = parseLimits(agent.limitsConfig);
    if (input.handoffDepth > limits.maxDepth) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.dispatch_refused",
        targetType: "background_agent",
        targetId: agent.id,
        actorUserId: input.actor.id,
        payload: {
          botId: input.botId,
          depth: input.handoffDepth,
          maxDepth: limits.maxDepth,
          reason: "depth_cap",
        },
      });
      return {
        ok: false,
        reason: "depth_cap",
        refusal: `Delegation depth ${input.handoffDepth} exceeds the maximum allowed depth (${limits.maxDepth}).`,
      };
    }

    // Existing session path: inline reply CAS -> steer -> follow-up run!
    if (input.sessionId) {
      try {
        const existing = await loadSessionAndAgent(input.sessionId);
        if (
          !existing ||
          existing.session.ownerUserId !== input.actor.id ||
          existing.session.botId !== input.botId
        ) {
          return {
            ok: false,
            reason: "session_not_found",
            refusal: `Session "${input.sessionId}" was not found for this Bot.`,
          };
        }

        const outcome = await replyToSession({
          actor: input.actor,
          sessionId: input.sessionId,
          message: input.message,
          inReplyTo: input.inReplyTo,
          mode: input.mode ?? "auto",
          fromHuman: false,
        });

        if (outcome.delivered === "inline") {
          return {
            ok: true,
            action: "delivered_inline",
            sessionId: outcome.sessionId,
            replyId: outcome.replyId,
            agentName: existing.agent.name,
          };
        }
        if (
          outcome.delivered === "steer" ||
          outcome.delivered === "input_reply"
        ) {
          return {
            ok: true,
            action: "steered",
            sessionId: outcome.sessionId,
            runId: outcome.runId,
            messageId: outcome.messageId,
            branch: existing.session.worktreeBranch,
            agentName: existing.agent.name,
          };
        }
        return {
          ok: true,
          action: "dispatched",
          sessionId: outcome.sessionId,
          runId: outcome.runId,
          branch: existing.session.worktreeBranch,
          agentName: existing.agent.name,
        };
      } catch (error) {
        return {
          ok: false,
          reason: "dispatch_error",
          refusal: sanitizeRunError(
            error instanceof Error ? error.message : String(error),
          ),
        };
      }
    }

    // New session (or fork from an existing session)
    let forkExternalSessionId: string | undefined;
    let parentSessionId: string | undefined;
    if (input.forkFromSessionId) {
      const parent = await loadSessionAndAgent(input.forkFromSessionId);
      if (
        !parent ||
        parent.session.ownerUserId !== input.actor.id ||
        parent.session.botId !== input.botId
      ) {
        return {
          ok: false,
          reason: "parent_session_not_found",
          refusal: `Cannot fork: session "${input.forkFromSessionId}" was not found.`,
        };
      }
      parentSessionId = parent.session.id;
      forkExternalSessionId = parent.session.externalSessionId ?? undefined;
    }

    let createdSessionId: string | null = null;
    try {
      const created = await createSession({
        actor: input.actor,
        backgroundAgentId: agent.id,
        botId: input.botId,
        originThreadId: input.originThreadId,
        originChannelId: input.originChannelId,
        originRunId: input.originRunId,
        originInitiator: input.originInitiator,
        handoffDepth: input.handoffDepth,
        parentSessionId,
        title: deriveTitle(input.message, input.title),
        workspace: input.workspace,
        callbackMode: input.callbackMode ?? "wake_bot",
      });
      createdSessionId = created.id;

      const started = await startRun({
        actor: input.actor,
        sessionId: created.id,
        prompt: input.message,
        constraints: input.constraints,
        expecting: input.expecting,
        maxBudgetUsd: input.maxBudgetUsd,
        attachments: input.attachments,
        originRunId: input.originRunId,
        maxPerOriginRun: input.maxPerOriginRun,
        forkFromExternalSessionId: forkExternalSessionId,
      });

      return {
        ok: true,
        action: "dispatched",
        sessionId: created.id,
        runId: started.run.id,
        branch: created.worktreeBranch,
        agentName: agent.name,
        ephemeralToken: started.ephemeralToken,
        runAssertion: started.runAssertion,
      };
    } catch (error) {
      // Never leak an orphan "active" session, git worktree, or stranded goal wait-barrier
      // if `startRun` fails (fan-out cap, concurrency limit, or daily budget refusal).
      if (createdSessionId) {
        await (async () => {
          const orphan = await loadSessionAndAgent(createdSessionId);
          if (!orphan) return;
          let cleaned = false;
          if (
            orphan.session.workspacePath &&
            orphan.session.worktreePath &&
            orphan.session.worktreeState !== "cleaned"
          ) {
            const res = await worktreeManager
              .cleanupWorktree({
                repoRoot: orphan.session.workspacePath,
                worktreePath: orphan.session.worktreePath,
                branch: orphan.session.worktreeBranch,
                force: true,
              })
              .catch(() => ({ removed: false }));
            cleaned = res.removed;
          }
          const ts = now();
          await database
            .update(backgroundAgentSessions)
            .set({
              status: "cancelled",
              ...(cleaned ? { worktreeState: "cleaned" as const } : {}),
              closedAt: ts,
              updatedAt: ts,
            })
            .where(eq(backgroundAgentSessions.id, orphan.session.id));
          await clearGoalWaitBarrierIfDone(orphan.session);
        })().catch(() => {});
      }
      return {
        ok: false,
        reason:
          error instanceof BgAgentConflictError
            ? "conflict"
            : error instanceof BgAgentForbiddenError
              ? "forbidden"
              : "validation",
        refusal: sanitizeRunError(
          error instanceof Error ? error.message : String(error),
        ),
      };
    }
  }

  async function cancelSession(input: {
    actor: BgAgentActor;
    sessionId: string;
    reason?: string;
    cleanupWorktree?: boolean;
    fromHuman?: boolean;
  }): Promise<{
    sessionId: string;
    status: "cancelled";
    cancelledRunIds: string[];
    worktreeCleaned: boolean;
  }> {
    const loaded = await loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    const { session, agent } = loaded;
    assertCanAccessSession(input.actor, session);

    const timestamp = now();
    const cancelReason = input.reason?.trim() || "Cancelled by request.";

    const { cancelledRunIds, messageId } = await database.transaction(
      async (tx) => {
        const cancelledRuns = await tx
          .update(backgroundAgentRuns)
          .set({
            status: "cancelled",
            // IMMEDIATE cryptographic revocation of per-run callbacks!
            callbackNonceHash: null,
            error: cancelReason,
            finishedAt: timestamp,
            updatedAt: timestamp,
          })
          .where(
            and(
              eq(backgroundAgentRuns.sessionId, session.id),
              inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
            ),
          )
          .returning({ id: backgroundAgentRuns.id });

        await tx
          .update(backgroundAgentSessions)
          .set({
            status: "cancelled",
            pendingQuestionId: null,
            pendingPermissionId: null,
            ...(input.fromHuman ? { wakeupCount: 0 } : {}),
            closedAt: timestamp,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentSessions.id, session.id));

        const msgId = `bgm_${randomUUID()}`;
        await tx.insert(backgroundAgentMessages).values({
          id: msgId,
          sessionId: session.id,
          runId: cancelledRuns[0]?.id ?? null,
          direction: input.fromHuman ? "human_to_agent" : "bot_to_agent",
          kind: "cancelled",
          contentText: cancelReason,
          payload: {
            cancelledRunIds: cancelledRuns.map((r) => r.id),
            fromHuman: Boolean(input.fromHuman),
          },
        });

        return {
          cancelledRunIds: cancelledRuns.map((r) => r.id),
          messageId: msgId,
        };
      },
    );

    for (const runId of cancelledRunIds) {
      await enqueueControl(session.id, `${messageId}:${runId}`, {
        op: "cancel",
        sessionId: session.id,
        runId,
        reason: cancelReason,
      });
    }

    let worktreeCleaned = false;
    if (
      input.cleanupWorktree &&
      session.workspacePath &&
      session.worktreePath &&
      session.worktreeState !== "cleaned"
    ) {
      const cleaned = await worktreeManager
        .cleanupWorktree({
          repoRoot: session.workspacePath,
          worktreePath: session.worktreePath,
          branch: session.worktreeBranch,
          force: true,
        })
        .catch(() => ({ removed: false }));
      if (cleaned.removed) {
        worktreeCleaned = true;
        await database
          .update(backgroundAgentSessions)
          .set({ worktreeState: "cleaned", updatedAt: now() })
          .where(eq(backgroundAgentSessions.id, session.id));
      }
    }

    await clearGoalWaitBarrierIfDone(session);

    await recordAuditEvent(auditStore, {
      eventType: "bg_agent.cancelled",
      targetType: "background_agent_session",
      targetId: session.id,
      actorUserId: input.actor.id,
      initiator: input.fromHuman ? PERSON_INITIATOR : session.originInitiator,
      payload: {
        backgroundAgentId: agent.id,
        botId: session.botId,
        cancelledRunIds,
        reason: cancelReason,
        worktreeCleaned,
      },
    });

    streamBus.publish(session.ownerUserId, {
      type: "session.updated",
      sessionId: session.id,
      backgroundAgentId: agent.id,
      botId: session.botId,
      status: "cancelled",
      title: session.title,
      ts: now().toISOString(),
    });
    void onThreadWorkChanged?.(session.originThreadId).catch(() => {});

    return {
      sessionId: session.id,
      status: "cancelled",
      cancelledRunIds,
      worktreeCleaned,
    };
  }

  async function resolvePermission(input: {
    actor: BgAgentActor;
    sessionId: string;
    requestId: string;
    reply: PermissionReply;
    fromHuman: true;
    /** Set true when invoked from `action-cards/wiring.ts` (`POST /api/action-cards/:id/resolve`) to avoid double-resolving & double-publishing `card.resolved`. */
    skipActionCardReconcile?: boolean;
  }): Promise<{
    sessionId: string;
    requestId: string;
    decision: PermissionReply["decision"];
  }> {
    const loaded = await loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    const { session, agent } = loaded;
    assertCanAccessSession(input.actor, session);

    const [activeRun] = await database
      .select()
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.sessionId, session.id),
          inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      )
      .orderBy(desc(backgroundAgentRuns.runNumber))
      .limit(1);

    const timestamp = now();
    const { message } = await appendMessage({
      sessionId: session.id,
      runId: activeRun?.id ?? null,
      direction: "human_to_agent",
      kind: "permission_decision",
      contentText: `Permission ${input.requestId}: ${input.reply.decision}${input.reply.note ? ` (${input.reply.note})` : ""}`,
      payload: {
        requestId: input.requestId,
        reply: input.reply,
        tier: 2,
      },
      ownerUserId: session.ownerUserId,
    });

    const nextStatus: SessionStatus =
      input.reply.decision === "cancel" ? "cancelled" : "running";

    await database
      .update(backgroundAgentSessions)
      .set({
        pendingPermissionId:
          session.pendingPermissionId === input.requestId
            ? null
            : session.pendingPermissionId,
        status: nextStatus,
        // Authenticated human decision ALWAYS resets the loop breaker!
        wakeupCount: 0,
        ...(nextStatus === "cancelled" ? { closedAt: timestamp } : {}),
        updatedAt: timestamp,
      })
      .where(eq(backgroundAgentSessions.id, session.id));

    if (activeRun) {
      await database
        .update(backgroundAgentRuns)
        .set({
          status: input.reply.decision === "cancel" ? "cancelled" : "running",
          ...(input.reply.decision === "cancel"
            ? { callbackNonceHash: null, finishedAt: timestamp }
            : {}),
          updatedAt: timestamp,
        })
        .where(eq(backgroundAgentRuns.id, activeRun.id));

      await enqueueControl(session.id, message?.id ?? randomUUID(), {
        op: "permission_reply",
        sessionId: session.id,
        runId: activeRun.id,
        requestId: input.requestId,
        reply: input.reply,
      });
    }

    // Reconcile matching `/board` Action Card if still open (skipped when already resolving via `/api/action-cards/:id/resolve`).
    if (actionCards && !input.skipActionCardReconcile) {
      const card = await actionCards.store
        .findBySource(
          session.ownerUserId,
          "background_agent",
          `bg-perm:${session.id}:${input.requestId}`,
        )
        .catch(() => null);
      if (card && card.status !== "done") {
        const outcome =
          input.reply.decision === "deny" || input.reply.decision === "cancel"
            ? "rejected"
            : "approved";
        const resolvedCard = await actionCards.store
          .resolveCard(session.ownerUserId, card.id, { outcome })
          .catch(() => null);
        if (resolvedCard) {
          actionCards.events.publish(session.ownerUserId, {
            type: "card.resolved",
            card: resolvedCard,
          });
        }
      }
    }

    await recordAuditEvent(auditStore, {
      eventType: "bg_agent.permission_decided",
      targetType: "background_agent_session",
      targetId: session.id,
      actorUserId: input.actor.id,
      initiator: PERSON_INITIATOR,
      payload: {
        backgroundAgentId: agent.id,
        runId: activeRun?.id ?? null,
        requestId: input.requestId,
        decision: input.reply.decision,
        tier: 2,
      },
    });

    streamBus.publish(session.ownerUserId, {
      type: "permission.resolved",
      sessionId: session.id,
      runId: activeRun?.id ?? null,
      requestId: input.requestId,
      decision: input.reply.decision,
      tier: 2,
      ts: timestamp.toISOString(),
    });

    return {
      sessionId: session.id,
      requestId: input.requestId,
      decision: input.reply.decision,
    };
  }

  async function respondInput(input: {
    actor: BgAgentActor;
    sessionId: string;
    requestId: string;
    answer: string;
    fromHuman?: boolean;
  }) {
    return replyToSession({
      actor: input.actor,
      sessionId: input.sessionId,
      message: input.answer,
      inReplyTo: input.requestId,
      fromHuman: input.fromHuman ?? true,
    });
  }

  async function recordEvent(input: {
    sessionId: string;
    runId: string;
    event: BgAgentEvent;
    externalEventId?: string | null;
    autoReviewed?: boolean;
  }): Promise<{
    handled: boolean;
    deduplicated?: boolean;
    latched?: boolean;
    permissionVerdict?: ReturnType<BgPermissionPolicy["evaluatePermission"]>;
    actionCardId?: string | null;
  }> {
    return withSessionEventQueue(input.sessionId, () =>
      withEventWriteSlot(() => recordEventInner(input)),
    );
  }

  async function recordEventInner(input: {
    sessionId: string;
    runId: string;
    event: BgAgentEvent;
    externalEventId?: string | null;
    autoReviewed?: boolean;
  }): Promise<{
    handled: boolean;
    deduplicated?: boolean;
    latched?: boolean;
    permissionVerdict?: ReturnType<BgPermissionPolicy["evaluatePermission"]>;
    actionCardId?: string | null;
  }> {
    const loaded = await loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      return { handled: false };
    }
    const { session, agent } = loaded;
    const [run] = await database
      .select()
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.id, input.runId),
          eq(backgroundAgentRuns.sessionId, session.id),
        ),
      )
      .limit(1);

    if (!run) {
      return { handled: false };
    }

    const timestamp = now();
    const limits = parseLimits(agent.limitsConfig);

    // Renew callback lease on valid heartbeat (capped at 24h from creation).
    const maxCallbackExpiry = new Date(run.createdAt.getTime() + DAY_MS);
    const desiredExpiry = new Date(
      Math.min(
        maxCallbackExpiry.getTime(),
        timestamp.getTime() +
          backgroundRunAssertionTtlMs(limits.defaultTimeoutSec * 1_000),
      ),
    );

    const { event } = input;

    switch (event.type) {
      case "session.bound": {
        const nextMeta = {
          ...((session.metadata ?? {}) as Record<string, unknown>),
          ...(event.sessionFilePath
            ? { piSessionFile: event.sessionFilePath }
            : {}),
        };
        await database
          .update(backgroundAgentSessions)
          .set({
            externalSessionId: event.externalSessionId,
            metadata: nextMeta,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentSessions.id, session.id));

        await database
          .update(backgroundAgentRuns)
          .set({
            externalRunId: event.externalRunId,
            ...(event.model ? { modelUsed: event.model } : {}),
            heartbeatAt: timestamp,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentRuns.id, run.id));
        return { handled: true };
      }

      case "status": {
        if (
          !ACTIVE_RUN_STATUSES.includes(
            run.status as (typeof ACTIVE_RUN_STATUSES)[number],
          )
        ) {
          return { handled: true, latched: false };
        }
        if (
          event.status === "completed" ||
          event.status === "failed" ||
          event.status === "cancelled"
        ) {
          return recordEventInner({
            sessionId: input.sessionId,
            runId: input.runId,
            externalEventId: input.externalEventId,
            event: {
              type: "run.terminal",
              outcome: event.status,
              summary: event.label,
              ts: event.ts,
            },
          });
        }
        const sessionStatus: SessionStatus =
          event.status === "waiting_permission"
            ? "waiting_permission"
            : event.status === "waiting_input"
              ? "waiting_bot"
              : "running";
        await database
          .update(backgroundAgentRuns)
          .set({
            status: event.status,
            heartbeatAt: timestamp,
            callbackExpiresAt: desiredExpiry,
            updatedAt: timestamp,
          })
          .where(
            and(
              eq(backgroundAgentRuns.id, run.id),
              inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
            ),
          );
        await database
          .update(backgroundAgentSessions)
          .set({
            status: sessionStatus,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentSessions.id, session.id));

        streamBus.publish(session.ownerUserId, {
          type: "run.updated",
          sessionId: session.id,
          runId: run.id,
          backgroundAgentId: agent.id,
          status: event.status,
          ts: timestamp.toISOString(),
        });
        return { handled: true };
      }

      case "text.delta": {
        streamBus.publishProgressDebounced(session.ownerUserId, {
          type: "progress",
          sessionId: session.id,
          runId: run.id,
          summary: event.delta.slice(0, 400),
          ts: timestamp.toISOString(),
        });
        return { handled: true };
      }

      case "tool.activity": {
        if (event.phase === "completed" || event.phase === "failed") {
          await appendMessage({
            sessionId: session.id,
            runId: run.id,
            direction: "system",
            kind: "progress",
            externalEventId: input.externalEventId,
            contentText: `${event.name} (${event.phase})${event.output ? `: ${event.output.slice(0, 400)}` : ""}`,
            payload: {
              callId: event.callId,
              toolName: event.name,
              phase: event.phase,
              ...(event.diff ? { diff: event.diff } : {}),
              ...(event.autoReviewed !== undefined
                ? { autoReviewed: event.autoReviewed }
                : {}),
            },
            ownerUserId: session.ownerUserId,
          });
        } else {
          streamBus.publishProgressDebounced(session.ownerUserId, {
            type: "progress",
            sessionId: session.id,
            runId: run.id,
            summary: `Running ${event.name}…`,
            ts: timestamp.toISOString(),
          });
        }
        return { handled: true };
      }

      case "plan.updated": {
        const nextMeta = {
          ...((session.metadata ?? {}) as Record<string, unknown>),
          plan: event.steps,
        };
        await database
          .update(backgroundAgentSessions)
          .set({ metadata: nextMeta, updatedAt: timestamp })
          .where(eq(backgroundAgentSessions.id, session.id));
        streamBus.publishProgressDebounced(session.ownerUserId, {
          type: "progress",
          sessionId: session.id,
          runId: run.id,
          summary:
            event.steps.find((s) => s.status === "in_progress")?.title ??
            `Plan updated (${event.steps.length} steps)`,
          step: event.steps.filter((s) => s.status === "completed").length + 1,
          totalSteps: event.steps.length,
          ts: timestamp.toISOString(),
        });
        return { handled: true };
      }

      case "permission.requested": {
        const verdict = permissionPolicy.evaluatePermission({
          permissionMode: session.permissionMode,
          worktreePath: session.worktreePath,
          event,
          autoReviewed: input.autoReviewed,
        });

        const { inserted } = await appendMessage({
          sessionId: session.id,
          runId: run.id,
          direction: "agent_to_bot",
          kind: "permission_request",
          externalEventId:
            input.externalEventId ?? `perm:${run.id}:${event.requestId}`,
          contentText: `${event.title}${event.command ? `\nCommand: ${event.command}` : ""}${event.filePath ? `\nFile: ${event.filePath}` : ""}`,
          payload: {
            requestId: event.requestId,
            toolName: event.toolName,
            kind: event.kind,
            command: event.command,
            filePath: event.filePath,
            diff: event.diff,
            options: event.options,
            tier: verdict.tier,
          },
          ownerUserId: session.ownerUserId,
        });

        if (!inserted) {
          return {
            handled: true,
            deduplicated: true,
            permissionVerdict: verdict,
          };
        }

        if (verdict.tier === 0) {
          const allowOption =
            event.options.find((opt) => opt.kind === "allow_once") ??
            event.options[0];
          const reply: PermissionReply = {
            decision: "allow_once",
            ...(allowOption ? { optionId: allowOption.id } : {}),
            note: verdict.reason,
          };

          const { message: decisionMsg } = await appendMessage({
            sessionId: session.id,
            runId: run.id,
            direction: "system",
            kind: "permission_decision",
            contentText: `Auto-allowed (Tier 0): ${event.title} — ${verdict.reason}`,
            payload: {
              requestId: event.requestId,
              reply,
              tier: 0,
            },
            ownerUserId: session.ownerUserId,
          });

          await enqueueControl(session.id, decisionMsg?.id ?? randomUUID(), {
            op: "permission_reply",
            sessionId: session.id,
            runId: run.id,
            requestId: event.requestId,
            reply,
          });

          await recordAuditEvent(auditStore, {
            eventType: "bg_agent.permission_decided",
            targetType: "background_agent_session",
            targetId: session.id,
            actorUserId: session.ownerUserId,
            initiator: {
              kind: "background_agent",
              id: agent.id,
              sessionId: session.id,
            },
            payload: {
              backgroundAgentId: agent.id,
              runId: run.id,
              requestId: event.requestId,
              decision: "allow_once",
              tier: 0,
              reason: verdict.reason,
            },
          });

          streamBus.publish(session.ownerUserId, {
            type: "permission.resolved",
            sessionId: session.id,
            runId: run.id,
            requestId: event.requestId,
            decision: "allow_once",
            tier: 0,
            ts: timestamp.toISOString(),
          });

          return { handled: true, permissionVerdict: verdict };
        }

        // Tier 2: Park run + session and create `/board` Action Card with SlideToConfirm & real diff/command!
        const nextMeta = {
          ...((session.metadata ?? {}) as Record<string, unknown>),
          pendingPermissionRequestId: event.requestId,
        };
        await database
          .update(backgroundAgentRuns)
          .set({
            status: "waiting_permission",
            heartbeatAt: timestamp,
            updatedAt: timestamp,
          })
          .where(
            and(
              eq(backgroundAgentRuns.id, run.id),
              inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
            ),
          );
        await database
          .update(backgroundAgentSessions)
          .set({
            status: "waiting_permission",
            pendingPermissionId: event.requestId,
            metadata: nextMeta,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentSessions.id, session.id));

        const detailRows: ActionCard["rows"] = [
          {
            key: event.kind === "command" ? "Command" : "Target",
            lead: clipText(
              event.command ?? event.filePath ?? event.title,
              ACTION_CARD_LIMITS.rowLeadMax,
            ),
            tone: "danger",
            details: [
              { k: "Agent", v: clipText(agent.name, 100) },
              { k: "Tool", v: clipText(event.toolName, 100) },
              ...(session.worktreeBranch
                ? [{ k: "Branch", v: clipText(session.worktreeBranch, 100) }]
                : []),
            ],
            ...(event.diff
              ? {
                  body: clipText(
                    redactSecrets(event.diff),
                    ACTION_CARD_LIMITS.rowBodyMax,
                  ),
                }
              : {}),
          },
        ];

        const card = await upsertBackgroundActionCard({
          session,
          agent,
          sourceRef: `bg-perm:${session.id}:${event.requestId}`,
          kind: "steps",
          status: "needs_you",
          stopReason: "decision",
          headline: `${agent.name} requests approval: ${event.title}`,
          summary: verdict.reason,
          ctaLabel: "Slide to approve",
          safetyFloor: verdict.safetyFloor,
          icons: [
            event.kind === "command" ? "terminal" : "approval",
            "warning",
          ],
          rows: detailRows,
        });

        streamBus.publish(session.ownerUserId, {
          type: "permission.requested",
          sessionId: session.id,
          runId: run.id,
          requestId: event.requestId,
          title: event.title,
          kind: event.kind,
          ...(event.command ? { command: event.command } : {}),
          ...(event.filePath ? { filePath: event.filePath } : {}),
          actionCardId: card?.id ?? null,
          ts: timestamp.toISOString(),
        });

        return {
          handled: true,
          permissionVerdict: verdict,
          actionCardId: card?.id ?? null,
        };
      }

      case "input.requested": {
        const verdict = permissionPolicy.evaluateInputRequest({ event });
        const { message, inserted } = await appendMessage({
          sessionId: session.id,
          runId: run.id,
          direction: "agent_to_bot",
          kind: "question",
          externalEventId:
            input.externalEventId ?? `input:${run.id}:${event.requestId}`,
          contentText: event.prompt,
          payload: {
            requestId: event.requestId,
            inputKind: event.inputKind,
            ...(event.choices ? { choices: event.choices } : {}),
          },
          ownerUserId: session.ownerUserId,
        });

        if (!inserted || !message) {
          return { handled: true, deduplicated: true };
        }

        await database
          .update(backgroundAgentRuns)
          .set({
            status: "waiting_input",
            heartbeatAt: timestamp,
            updatedAt: timestamp,
          })
          .where(
            and(
              eq(backgroundAgentRuns.id, run.id),
              inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
            ),
          );

        if (verdict.tier === 2) {
          await database
            .update(backgroundAgentSessions)
            .set({
              status: "waiting_human",
              pendingQuestionId: message.id,
              updatedAt: timestamp,
            })
            .where(eq(backgroundAgentSessions.id, session.id));

          const card = await upsertBackgroundActionCard({
            session,
            agent,
            sourceRef: `bg-session:${session.id}`,
            kind: "steps",
            status: "needs_you",
            stopReason: "decision",
            headline: `${agent.name} needs your authentication`,
            summary: event.prompt,
            ctaLabel: "Confirm & Continue",
            safetyFloor: "Authentication prompts require direct human input.",
            icons: ["warning", "bot"],
          });
          return { handled: true, actionCardId: card?.id ?? null };
        }

        const [updatedSession] = await database
          .update(backgroundAgentSessions)
          .set({
            status: "waiting_bot",
            pendingQuestionId: message.id,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentSessions.id, session.id))
          .returning();

        await scheduleBotWakeupOrTripBreaker({
          session: updatedSession ?? session,
          agent,
          reason: `input.requested:${event.requestId}`,
        });
        return { handled: true };
      }

      case "artifact": {
        const { inserted } = await appendMessage({
          sessionId: session.id,
          runId: run.id,
          direction: "agent_to_bot",
          kind: "artifact",
          externalEventId: input.externalEventId,
          contentText: `${event.title}${event.uri ? ` (${event.uri})` : ""}`,
          payload: {
            kind: event.kind,
            title: event.title,
            ...(event.uri ? { uri: event.uri } : {}),
            ...(event.meta ? { meta: event.meta } : {}),
          },
          ownerUserId: session.ownerUserId,
        });
        if (!inserted) return { handled: true, deduplicated: true };

        if (event.kind === "pr" && event.uri) {
          const nextDiff: BackgroundAgentDiffSummary = {
            filesChanged: session.diffSummary?.filesChanged ?? 0,
            insertions: session.diffSummary?.insertions ?? 0,
            deletions: session.diffSummary?.deletions ?? 0,
            commits: session.diffSummary?.commits ?? [],
            dirty: session.diffSummary?.dirty ?? false,
            ...(session.diffSummary?.patchPreview
              ? { patchPreview: session.diffSummary.patchPreview }
              : {}),
            prUrl: event.uri,
          };
          await database
            .update(backgroundAgentSessions)
            .set({ diffSummary: nextDiff, updatedAt: timestamp })
            .where(eq(backgroundAgentSessions.id, session.id));
        }
        return { handled: true };
      }

      case "usage": {
        const deltaCost = Math.max(0, Math.round(event.costUsdMicros ?? 0));
        const deltaIn = Math.max(0, Math.round(event.inputTokens ?? 0));
        const deltaOut = Math.max(0, Math.round(event.outputTokens ?? 0));
        const deltaCached = Math.max(0, Math.round(event.cachedTokens ?? 0));
        const deltaReason = Math.max(0, Math.round(event.reasoningTokens ?? 0));

        // Deduplicate signed webhook / replayable usage events BEFORE mutating spend counters!
        if (input.externalEventId) {
          const { inserted } = await appendMessage({
            sessionId: session.id,
            runId: run.id,
            direction: "system",
            kind: "usage_snapshot",
            externalEventId: input.externalEventId,
            contentText: `Usage snapshot: in=${deltaIn} out=${deltaOut} cost=${formatUsd(deltaCost)}`,
            payload: {
              inputTokens: deltaIn,
              outputTokens: deltaOut,
              cachedTokens: deltaCached,
              reasoningTokens: deltaReason,
              costUsdMicros: deltaCost,
              ...(event.model ? { model: event.model } : {}),
            },
            ownerUserId: session.ownerUserId,
          });
          if (!inserted) {
            return { handled: true, deduplicated: true };
          }
        }

        const [updatedRun] = await database
          .update(backgroundAgentRuns)
          .set({
            inputTokens: sql`${backgroundAgentRuns.inputTokens} + ${deltaIn}`,
            outputTokens: sql`${backgroundAgentRuns.outputTokens} + ${deltaOut}`,
            cachedTokens: sql`${backgroundAgentRuns.cachedTokens} + ${deltaCached}`,
            reasoningTokens: sql`${backgroundAgentRuns.reasoningTokens} + ${deltaReason}`,
            costUsdMicros: sql`${backgroundAgentRuns.costUsdMicros} + ${deltaCost}`,
            ...(event.model ? { modelUsed: event.model } : {}),
            heartbeatAt: timestamp,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentRuns.id, run.id))
          .returning();

        const [updatedSession] = await database
          .update(backgroundAgentSessions)
          .set({
            totalInputTokens: sql`${backgroundAgentSessions.totalInputTokens} + ${deltaIn}`,
            totalOutputTokens: sql`${backgroundAgentSessions.totalOutputTokens} + ${deltaOut}`,
            totalCostUsdMicros: sql`${backgroundAgentSessions.totalCostUsdMicros} + ${deltaCost}`,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentSessions.id, session.id))
          .returning();

        const runCostMicros =
          updatedRun?.costUsdMicros ?? run.costUsdMicros + deltaCost;
        const runLimitMicros =
          updatedRun?.budgetLimitUsdMicros ??
          run.budgetLimitUsdMicros ??
          Math.round(limits.maxRunCostUsd * MICROS_PER_USD);

        if (runCostMicros >= runLimitMicros) {
          await tripBudgetBreaker({
            session: updatedSession ?? session,
            run: updatedRun ?? run,
            agent,
            reason: `Per-run USD budget exceeded (${formatUsd(runCostMicros)} >= ${formatUsd(runLimitMicros)}).`,
            runCostMicros,
            dailyCostMicros: await rollingDailySpendMicros(session.ownerUserId),
            limitUsd: runLimitMicros / MICROS_PER_USD,
          });
          return { handled: true };
        }

        const dailyCostMicros = await rollingDailySpendMicros(
          session.ownerUserId,
        );
        const dailyLimitMicros = Math.round(
          limits.maxDailyCostUsd * MICROS_PER_USD,
        );
        if (dailyCostMicros >= dailyLimitMicros) {
          await tripBudgetBreaker({
            session: updatedSession ?? session,
            run: updatedRun ?? run,
            agent,
            reason: `Rolling 24h USD spend exceeded (${formatUsd(dailyCostMicros)} >= $${limits.maxDailyCostUsd}).`,
            runCostMicros,
            dailyCostMicros,
            limitUsd: limits.maxDailyCostUsd,
          });
        }
        return { handled: true };
      }

      case "cursor": {
        await database
          .update(backgroundAgentRuns)
          .set({
            watchCursor: event.cursor,
            heartbeatAt: timestamp,
            callbackExpiresAt: desiredExpiry,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentRuns.id, run.id));
        return { handled: true };
      }

      case "run.terminal": {
        const sanitizedError = event.error
          ? sanitizeRunError(event.error)
          : null;
        const sanitizedSummary = event.summary
          ? redactSecrets(event.summary).slice(0, MAX_MESSAGE_CONTENT_CHARS)
          : null;

        // PER-RUN TERMINAL LATCH: Guarantees simultaneous MCP deliver_result + Claude Stop
        // hook + stream completion wakes the Bot EXACTLY ONCE!
        const [latched] = await database
          .update(backgroundAgentRuns)
          .set({
            status: event.outcome,
            resultSummary: sanitizedSummary,
            ...(event.structuredOutput !== undefined
              ? {
                  resultPayload: event.structuredOutput as Record<
                    string,
                    unknown
                  >,
                }
              : {}),
            error: sanitizedError,
            callbackNonceHash: null,
            finishedAt: timestamp,
            updatedAt: timestamp,
          })
          .where(
            and(
              eq(backgroundAgentRuns.id, run.id),
              inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
            ),
          )
          .returning();

        if (!latched) {
          return { handled: true, latched: false };
        }

        // Independent ground-truth git diff verification (never trust worker self-reports!)
        let diffSummary = session.diffSummary ?? null;
        let nextWorktreeState = session.worktreeState;
        if (
          agent.executionLocality === "local_host" &&
          session.worktreePath &&
          session.worktreeState === "active"
        ) {
          diffSummary = await worktreeManager
            .snapshotDiff({
              worktreePath: session.worktreePath,
              baseCommit: session.worktreeBaseCommit,
              prUrl: session.diffSummary?.prUrl,
            })
            .catch(() => diffSummary);
          if (
            diffSummary &&
            (diffSummary.dirty ||
              diffSummary.filesChanged > 0 ||
              diffSummary.commits.length > 0)
          ) {
            nextWorktreeState = "retained_for_review";
          }
        }

        const msgKind: MessageKind =
          event.outcome === "completed"
            ? "completed"
            : event.outcome === "cancelled"
              ? "cancelled"
              : "failed";
        const bodyText =
          sanitizedSummary ||
          sanitizedError ||
          `Run #${run.runNumber} ${event.outcome}.`;

        await appendMessage({
          sessionId: session.id,
          runId: run.id,
          direction: "agent_to_bot",
          kind: msgKind,
          externalEventId:
            input.externalEventId ?? `terminal:${run.id}:${event.outcome}`,
          contentText: bodyText,
          payload: {
            outcome: event.outcome,
            ...(event.exitCode !== undefined
              ? { exitCode: event.exitCode }
              : {}),
            ...(diffSummary ? { diffSummary } : {}),
            ...(event.structuredOutput !== undefined
              ? { structuredOutput: event.structuredOutput }
              : {}),
          },
          ownerUserId: session.ownerUserId,
        });

        const [updatedSession] = await database
          .update(backgroundAgentSessions)
          .set({
            status: event.outcome,
            pendingPermissionId: null,
            pendingQuestionId: null,
            diffSummary,
            worktreeState: nextWorktreeState,
            lastCallbackAt: timestamp,
            closedAt: timestamp,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentSessions.id, session.id))
          .returning();

        await clearGoalWaitBarrierIfDone(updatedSession ?? session);

        const recommendActionCard = Boolean(
          event.structuredOutput &&
            typeof event.structuredOutput === "object" &&
            (event.structuredOutput as { recommendActionCard?: unknown })
              .recommendActionCard === true,
        );

        let actionCardId: string | null = null;
        if (
          session.callbackMode === "action_card_only" ||
          recommendActionCard
        ) {
          const diffLine = diffSummary
            ? `Ground-truth git diff: ${diffSummary.filesChanged} file(s), +${diffSummary.insertions}/-${diffSummary.deletions}, ${diffSummary.commits.length} commit(s)`
            : "No local git diff";
          const card = await upsertBackgroundActionCard({
            session: updatedSession ?? session,
            agent,
            sourceRef: `bg-session:${session.id}`,
            kind: event.outcome === "failed" ? "error" : "artifact",
            status: event.outcome === "failed" ? "failed" : "ready",
            stopReason: event.outcome === "failed" ? "failed" : "review",
            headline: `${agent.name}: ${session.title}`,
            summary: bodyText,
            ctaLabel:
              event.outcome === "failed" ? "Acknowledge" : "Approve & Finish",
            icons: [event.outcome === "failed" ? "error" : "code", "bot"],
            rows: [
              {
                key: "Ground Truth",
                lead: diffLine,
                tone: event.outcome === "failed" ? "danger" : "good",
                details: [
                  { k: "Status", v: event.outcome },
                  {
                    k: "Spend",
                    v: formatUsd(
                      updatedSession?.totalCostUsdMicros ??
                        session.totalCostUsdMicros,
                    ),
                  },
                  ...(session.worktreeBranch
                    ? [{ k: "Branch", v: session.worktreeBranch }]
                    : []),
                ],
                ...(diffSummary?.patchPreview
                  ? {
                      body: clipText(
                        diffSummary.patchPreview,
                        ACTION_CARD_LIMITS.rowBodyMax,
                      ),
                    }
                  : {}),
              },
            ],
          });
          actionCardId = card?.id ?? null;
        }

        if (session.callbackMode === "wake_bot") {
          await scheduleBotWakeupOrTripBreaker({
            session: updatedSession ?? session,
            agent,
            reason: `run.terminal:${event.outcome}`,
          });
        }

        streamBus.publish(session.ownerUserId, {
          type: "run.updated",
          sessionId: session.id,
          runId: run.id,
          backgroundAgentId: agent.id,
          status: event.outcome,
          costUsdMicros: latched.costUsdMicros,
          ts: timestamp.toISOString(),
        });
        streamBus.publish(session.ownerUserId, {
          type: "session.updated",
          sessionId: session.id,
          backgroundAgentId: agent.id,
          botId: session.botId,
          status: event.outcome,
          title: session.title,
          totalCostUsdMicros:
            updatedSession?.totalCostUsdMicros ?? session.totalCostUsdMicros,
          ts: timestamp.toISOString(),
        });
        void onThreadWorkChanged?.(session.originThreadId).catch(() => {});

        return { handled: true, latched: true, actionCardId };
      }
    }
  }

  async function listSessions(
    actor: BgAgentActor,
    filters: {
      botId?: string;
      backgroundAgentId?: string;
      status?: SessionStatus;
      threadId?: string;
      openOnly?: boolean;
      limit?: number;
    } = {},
  ): Promise<BgSessionSummaryDto[]> {
    const conditions = [isNull(backgroundAgents.deletedAt)];
    if (actor.role !== "admin") {
      conditions.push(eq(backgroundAgentSessions.ownerUserId, actor.id));
    }
    if (filters.botId) {
      conditions.push(eq(backgroundAgentSessions.botId, filters.botId));
    }
    if (filters.backgroundAgentId) {
      conditions.push(
        eq(
          backgroundAgentSessions.backgroundAgentId,
          filters.backgroundAgentId,
        ),
      );
    }
    if (filters.status) {
      conditions.push(eq(backgroundAgentSessions.status, filters.status));
    }
    if (filters.openOnly) {
      conditions.push(
        inArray(backgroundAgentSessions.status, [...OPEN_SESSION_STATUSES]),
      );
    }
    if (filters.threadId) {
      conditions.push(
        eq(backgroundAgentSessions.originThreadId, filters.threadId),
      );
    }

    const limit = Math.max(1, Math.min(filters.limit ?? 100, 200));
    const rows = await database
      .select({
        session: backgroundAgentSessions,
        agent: {
          name: backgroundAgents.name,
          slug: backgroundAgents.slug,
          driver: backgroundAgents.driver,
          executionLocality: backgroundAgents.executionLocality,
          manifestId: backgroundAgents.manifestId,
          limitsConfig: backgroundAgents.limitsConfig,
        },
        botName: agents.name,
      })
      .from(backgroundAgentSessions)
      .innerJoin(
        backgroundAgents,
        eq(backgroundAgents.id, backgroundAgentSessions.backgroundAgentId),
      )
      .leftJoin(agents, eq(agents.id, backgroundAgentSessions.botId))
      .where(and(...conditions))
      .orderBy(desc(backgroundAgentSessions.updatedAt))
      .limit(limit);

    if (rows.length === 0) return [];

    const sessionIds = rows.map((row) => row.session.id);
    const sessionIdValues = sql.join(
      sessionIds.map((id) => sql`${id}`),
      sql`, `,
    );
    const pendingQuestionIds = rows
      .map((r) => r.session.pendingQuestionId)
      .filter((id): id is string => Boolean(id));
    const pendingPermissionPairs = rows
      .filter((r) => Boolean(r.session.pendingPermissionId))
      .map((r) => ({
        sessionId: r.session.id,
        requestId: r.session.pendingPermissionId as string,
      }));

    const [allRuns, rankedMsgResult, pendingPermResult] = await Promise.all([
      database
        .select()
        .from(backgroundAgentRuns)
        .where(inArray(backgroundAgentRuns.sessionId, sessionIds))
        .orderBy(desc(backgroundAgentRuns.runNumber)),
      database.execute(sql`
        select id
        from (
          select
            id,
            row_number() over (partition by session_id order by seq desc) as rn
          from background_agent_messages
          where session_id in (${sessionIdValues})
        ) ranked
        where rn <= 25
      `),
      pendingPermissionPairs.length > 0
        ? database.execute(sql`
            select id
            from background_agent_messages
            where kind = 'permission_request'
              and (${sql.join(
                pendingPermissionPairs.map(
                  (p) =>
                    sql`(session_id = ${p.sessionId} and payload->>'requestId' = ${p.requestId})`,
                ),
                sql` or `,
              )})
          `)
        : Promise.resolve([]),
    ]);

    const extractIds = (raw: unknown): string[] => {
      const list = (
        Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] })?.rows ?? [])
      ) as Array<{ id?: unknown }>;
      return list
        .map((row) => (typeof row.id === "string" ? row.id : ""))
        .filter(Boolean);
    };

    const messageIdSet = new Set<string>([
      ...extractIds(rankedMsgResult),
      ...extractIds(pendingPermResult),
      ...pendingQuestionIds,
    ]);
    const allMessages =
      messageIdSet.size > 0
        ? await database
            .select()
            .from(backgroundAgentMessages)
            .where(inArray(backgroundAgentMessages.id, [...messageIdSet]))
            .orderBy(desc(backgroundAgentMessages.seq))
        : [];

    const latestRunBySession = new Map<string, BackgroundAgentRunRow>();
    for (const run of allRuns) {
      if (!latestRunBySession.has(run.sessionId)) {
        latestRunBySession.set(run.sessionId, run);
      }
    }
    const messagesBySession = new Map<string, BackgroundAgentMessageRow[]>();
    for (const msg of allMessages) {
      const bucket = messagesBySession.get(msg.sessionId);
      if (bucket) {
        bucket.push(msg);
      } else {
        messagesBySession.set(msg.sessionId, [msg]);
      }
    }

    return rows.map((row) =>
      toSessionSummaryDto(row.session, row.agent, {
        botName: row.botName,
        latestRun: latestRunBySession.get(row.session.id),
        messages: messagesBySession.get(row.session.id) ?? [],
      }),
    );
  }

  async function getSessionDetail(
    actor: BgAgentActor,
    sessionId: string,
    options: { tailMessages?: number } = {},
  ): Promise<BgSessionDetailDto> {
    const loaded = await loadSessionAndAgent(sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    assertCanAccessSession(actor, loaded.session);

    const [botName, runs, descMessages] = await Promise.all([
      resolveBotName(loaded.session.botId),
      database
        .select()
        .from(backgroundAgentRuns)
        .where(eq(backgroundAgentRuns.sessionId, sessionId))
        .orderBy(asc(backgroundAgentRuns.runNumber)),
      database
        .select()
        .from(backgroundAgentMessages)
        .where(eq(backgroundAgentMessages.sessionId, sessionId))
        .orderBy(desc(backgroundAgentMessages.seq))
        .limit(Math.max(1, Math.min(options.tailMessages ?? 50, 200))),
    ]);

    const messages = descMessages.reverse();
    const latestRun = runs[runs.length - 1];

    return {
      session: toSessionSummaryDto(loaded.session, loaded.agent, {
        botName,
        latestRun,
        messages,
      }),
      runs: runs.map(toRunDto),
      messages: messages.map(toMessageDto),
    };
  }

  async function listReachableAgentsForBot(
    actor: BgAgentActor,
    botId: string,
  ): Promise<BackgroundAgentRow[]> {
    const visibilityCond =
      actor.role === "admin"
        ? isNull(backgroundAgents.deletedAt)
        : and(
            isNull(backgroundAgents.deletedAt),
            sql`(${backgroundAgents.visibility} = 'public' OR ${backgroundAgents.ownerUserId} = ${actor.id})`,
          );

    const rows = await database
      .select({ agent: backgroundAgents })
      .from(pluginGrants)
      .innerJoin(backgroundAgents, eq(backgroundAgents.id, pluginGrants.ref))
      .where(
        and(
          eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
          eq(pluginGrants.agentId, botId),
          eq(backgroundAgents.enabled, true),
          visibilityCond,
        ),
      )
      .orderBy(asc(backgroundAgents.name));

    return rows.map((r) => r.agent);
  }

  async function probeAgent(
    actor: BgAgentActor,
    backgroundAgentId: string,
  ): Promise<DriverProbeResult> {
    const agent = await loadAgentById(backgroundAgentId);
    if (!agent || !canAccessAgent(actor, agent)) {
      throw new BgAgentNotFoundError("Background agent not found.");
    }
    if (!isDriverLocalityCompatible(agent.driver, agent.executionLocality)) {
      throw new BgAgentValidationError(
        `Driver "${agent.driver}" is not compatible with executionLocality "${agent.executionLocality}".`,
      );
    }
    const driver = driverRegistry.require(agent.driver);
    const baseCtx = await resolveDriverConnectionContext(agent);
    let ssrfRefusal: EndpointNotAllowedError | null = null;
    const baseFetch = baseCtx.fetchFn;
    const baseCreateWs = baseCtx.createWebSocket;
    const ctx: DriverConnectionContext = {
      ...baseCtx,
      ...(baseFetch
        ? {
            fetchFn: (async (
              input: Parameters<typeof fetch>[0],
              init?: Parameters<typeof fetch>[1],
            ) => {
              try {
                return await baseFetch(input, init);
              } catch (err) {
                if (err instanceof EndpointNotAllowedError) {
                  ssrfRefusal = err;
                }
                throw err;
              }
            }) as typeof fetch,
          }
        : {}),
      ...(baseCreateWs
        ? {
            createWebSocket: async (url, headers) => {
              try {
                return await baseCreateWs(url, headers);
              } catch (err) {
                if (err instanceof EndpointNotAllowedError) {
                  ssrfRefusal = err;
                }
                throw err;
              }
            },
          }
        : {}),
    };
    const startedAt = Date.now();
    const rawResult = await driver.probe(ctx);
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const timestamp = now();
    if (ssrfRefusal) {
      const refusalErr: EndpointNotAllowedError = ssrfRefusal;
      await database
        .update(backgroundAgents)
        .set({
          status: "error",
          lastProbeAt: timestamp,
          lastError: sanitizeRunError(refusalErr.message),
          updatedAt: timestamp,
        })
        .where(eq(backgroundAgents.id, agent.id));
      throw refusalErr;
    }
    const result: DriverProbeResult = {
      ...rawResult,
      latencyMs: rawResult.latencyMs ?? latencyMs,
    };
    const { modes, models, ...restCaps } = result.capabilities;
    const mutableCapabilities = {
      ...restCaps,
      ...(modes ? { modes: [...modes] } : {}),
      ...(models
        ? {
            models: models.map((m) => ({
              id: m.id,
              label: m.label,
              ...(m.efforts ? { efforts: [...m.efforts] } : {}),
            })),
          }
        : {}),
    };
    await database
      .update(backgroundAgents)
      .set({
        status: result.status,
        capabilities: mutableCapabilities,
        lastProbeAt: timestamp,
        lastHeartbeatAt: result.ok ? timestamp : agent.lastHeartbeatAt,
        lastError: result.error ? sanitizeRunError(result.error) : null,
        updatedAt: timestamp,
      })
      .where(eq(backgroundAgents.id, agent.id));

    if (agent.ownerUserId) {
      streamBus.publish(agent.ownerUserId, {
        type: "agent.status",
        backgroundAgentId: agent.id,
        status: result.status,
        ts: timestamp.toISOString(),
      });
    }
    return result;
  }

  async function leaseNextHostCommand(input: {
    hostId: string;
    limit?: number;
    leaseMs?: number;
  }): Promise<BackgroundAgentHostCommandRow[]> {
    const limit = Math.max(1, Math.min(input.limit ?? 5, 25));
    const leaseMs = Math.max(
      5_000,
      Math.min(input.leaseMs ?? DEFAULT_HOST_COMMAND_LEASE_MS, 120_000),
    );

    return database.transaction(async (tx) => {
      // Update heartbeat for agents attached to this host.
      await tx
        .update(backgroundAgents)
        .set({ lastHeartbeatAt: sql`now()`, updatedAt: sql`now()` })
        .where(
          and(
            eq(backgroundAgents.hostId, input.hostId),
            isNull(backgroundAgents.deletedAt),
          ),
        );

      const due = await tx.execute(sql`
        select "id"
        from "background_agent_host_commands"
        where "host_id" = ${input.hostId}
          and (
            "status" = 'pending'
            or ("status" = 'leased' and ("leased_until" is null or "leased_until" <= now()))
          )
        order by "priority" asc, "created_at" asc
        limit ${limit}
        for update skip locked
      `);

      const rows = (
        Array.isArray(due) ? due : ((due as { rows?: unknown[] })?.rows ?? [])
      ) as Array<{ id: string }>;
      if (rows.length === 0) return [];

      const leased: BackgroundAgentHostCommandRow[] = [];
      for (const row of rows) {
        const [updated] = await tx
          .update(backgroundAgentHostCommands)
          .set({
            status: "leased",
            leasedUntil: sql`now() + make_interval(secs => ${leaseMs / 1000})`,
            updatedAt: sql`now()`,
          })
          .where(eq(backgroundAgentHostCommands.id, row.id))
          .returning();
        if (updated) leased.push(updated);
      }
      return leased;
    });
  }

  async function recordHostEvent(input: {
    hostId: string;
    commandId?: string;
    commandStatus?: "acked" | "failed";
    result?: Record<string, unknown>;
    sessionId?: string;
    runId?: string;
    event?: BgAgentEvent;
  }): Promise<{ ok: true }> {
    // Strictly authorize cross-host event injection BEFORE mutating any state!
    if (input.event !== undefined || input.sessionId || input.runId) {
      if (!input.sessionId || !input.runId) {
        throw new BgAgentValidationError(
          "Desktop host events require both sessionId and runId.",
        );
      }
      const loaded = await loadSessionAndAgent(input.sessionId);
      if (!loaded) {
        throw new BgAgentNotFoundError("Background agent session not found.");
      }
      if (
        loaded.agent.executionLocality !== "desktop_bridge" ||
        loaded.agent.hostId !== input.hostId
      ) {
        throw new BgAgentForbiddenError(
          "Desktop host is not authorized to post events for this Background Agent session.",
        );
      }
      const [runRow] = await database
        .select({ id: backgroundAgentRuns.id })
        .from(backgroundAgentRuns)
        .where(
          and(
            eq(backgroundAgentRuns.id, input.runId),
            eq(backgroundAgentRuns.sessionId, loaded.session.id),
          ),
        )
        .limit(1);
      if (!runRow) {
        throw new BgAgentNotFoundError(
          "Background agent run not found for this session.",
        );
      }
    }

    await database
      .update(backgroundAgents)
      .set({ lastHeartbeatAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          eq(backgroundAgents.hostId, input.hostId),
          isNull(backgroundAgents.deletedAt),
        ),
      );

    if (input.commandId && input.commandStatus) {
      await database
        .update(backgroundAgentHostCommands)
        .set({
          status: input.commandStatus,
          result: input.result ?? null,
          leasedUntil: null,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(backgroundAgentHostCommands.id, input.commandId),
            eq(backgroundAgentHostCommands.hostId, input.hostId),
          ),
        );
    }

    if (input.sessionId && input.runId && input.event) {
      await recordEvent({
        sessionId: input.sessionId,
        runId: input.runId,
        event: input.event,
      });
    }

    return { ok: true };
  }

  /**
   * Dual-ownership lookup for `action-cards/wiring.ts` (§6):
   * - `bg-perm:<sessionId>:<requestId>` matches EXCLUSIVELY when `sourceKind === "background_agent"`
   *   (NEVER `"tool"` — blocks prompt-injected Bot card spoofing of Tier-2 approvals!).
   * - `bg-session:<sessionId>` matches `sourceKind IN ("background_agent", "tool")` scoped to `(ownerUserId, botId)`.
   * - `action_card_id = card.id` fallback applies only to `sourceKind === "background_agent"`.
   */
  async function findSessionForActionCard(input: {
    ownerUserId: string;
    botId: string;
    cardId: string;
    sourceKind: ActionCard["sourceKind"];
    sourceRef: string | null;
  }): Promise<{
    sessionId: string;
    status: SessionStatus;
    kind: "permission" | "session";
    permissionRequestId?: string;
  } | null> {
    if (
      input.sourceKind !== "background_agent" &&
      input.sourceKind !== "tool"
    ) {
      return null;
    }

    let parsedSessionId: string | null = null;
    let kind: "permission" | "session" = "session";
    let permissionRequestId: string | undefined;

    if (
      input.sourceKind === "background_agent" &&
      input.sourceRef?.startsWith("bg-perm:")
    ) {
      const rest = input.sourceRef.slice("bg-perm:".length);
      const colonIdx = rest.indexOf(":");
      if (colonIdx > 0 && colonIdx < rest.length - 1) {
        parsedSessionId = rest.slice(0, colonIdx);
        permissionRequestId = rest.slice(colonIdx + 1);
        kind = "permission";
      }
    } else if (input.sourceRef?.startsWith("bg-session:")) {
      parsedSessionId =
        input.sourceRef.slice("bg-session:".length).trim() || null;
      kind = "session";
    }

    if (parsedSessionId) {
      const [row] = await database
        .select()
        .from(backgroundAgentSessions)
        .where(
          and(
            eq(backgroundAgentSessions.id, parsedSessionId),
            eq(backgroundAgentSessions.ownerUserId, input.ownerUserId),
            eq(backgroundAgentSessions.botId, input.botId),
          ),
        )
        .limit(1);
      if (row) {
        return {
          sessionId: row.id,
          status: row.status,
          kind,
          ...(permissionRequestId ? { permissionRequestId } : {}),
        };
      }
    }

    if (input.sourceKind !== "background_agent") {
      return null;
    }

    // Fallback: match by `action_card_id = card.id` strictly scoped to `(ownerUserId, botId)`.
    const [byCardId] = await database
      .select()
      .from(backgroundAgentSessions)
      .where(
        and(
          eq(backgroundAgentSessions.actionCardId, input.cardId),
          eq(backgroundAgentSessions.ownerUserId, input.ownerUserId),
          eq(backgroundAgentSessions.botId, input.botId),
        ),
      )
      .limit(1);

    if (!byCardId) return null;
    return {
      sessionId: byCardId.id,
      status: byCardId.status,
      kind: "session",
    };
  }

  async function resolveActionCard(input: {
    ownerUserId: string;
    botId: string;
    sessionId: string;
    card: ActionCard;
    resolution: ResolveActionCardInput;
    permissionRequestId?: string;
  }): Promise<void> {
    const actor: BgAgentActor = { id: input.ownerUserId, role: "user" };

    if (input.permissionRequestId) {
      if (input.card.sourceKind !== "background_agent") {
        throw new BgAgentForbiddenError(
          "Tier-2 Background Agent permissions can only be resolved from server-authored background_agent Action Cards.",
        );
      }
      const decision: PermissionReply["decision"] =
        input.resolution.outcome === "approved" ? "allow_once" : "deny";
      await resolvePermission({
        actor,
        sessionId: input.sessionId,
        requestId: input.permissionRequestId,
        reply: { decision },
        fromHuman: true,
        skipActionCardReconcile: true,
      });
      return;
    }

    // Always reset wakeup_count = 0 on human Action Card decision!
    await database
      .update(backgroundAgentSessions)
      .set({ wakeupCount: 0, updatedAt: now() })
      .where(
        and(
          eq(backgroundAgentSessions.id, input.sessionId),
          eq(backgroundAgentSessions.ownerUserId, input.ownerUserId),
        ),
      );

    if (input.resolution.outcome === "rejected") {
      await cancelSession({
        actor,
        sessionId: input.sessionId,
        reason: "Dismissed from Action Board.",
        fromHuman: true,
      }).catch(() => {});
      return;
    }

    // Choice / review / loop-reset / budget-raise decision:
    const loaded = await loadSessionAndAgent(input.sessionId);
    if (!loaded) return;

    const choiceId = input.resolution.choiceId;
    if (choiceId === "keep_partial_close") {
      await database
        .update(backgroundAgentSessions)
        .set({
          status: "completed",
          closedAt: now(),
          updatedAt: now(),
        })
        .where(eq(backgroundAgentSessions.id, input.sessionId));
      await clearGoalWaitBarrierIfDone(loaded.session);
      return;
    }

    if (choiceId === "raise_budget_resume") {
      const limits = parseLimits(loaded.agent.limitsConfig);
      await startRun({
        actor,
        sessionId: input.sessionId,
        prompt:
          "Human approved raising budget and resuming this session. Continue from current progress.",
        maxBudgetUsd: limits.maxRunCostUsd,
        idempotencySalt: `budget-resume-${input.card.id}-${randomUUID().slice(0, 8)}`,
      });
      return;
    }

    const decisionNote = choiceId
      ? `Human selected option "${choiceId}" on Action Card ${input.card.ref}.`
      : `Human approved Action Card ${input.card.ref}.`;

    await appendMessage({
      sessionId: input.sessionId,
      direction: "human_to_agent",
      kind: "reply",
      contentText: decisionNote,
      payload: { cardId: input.card.id, resolution: input.resolution },
      ownerUserId: input.ownerUserId,
    });

    // If session was parked in `waiting_human` (e.g. loop breaker or decision), resume or steer!
    if (loaded.session.status === "waiting_human") {
      await database
        .update(backgroundAgentSessions)
        .set({ status: "active", updatedAt: now() })
        .where(eq(backgroundAgentSessions.id, input.sessionId));

      const [activeRun] = await database
        .select()
        .from(backgroundAgentRuns)
        .where(
          and(
            eq(backgroundAgentRuns.sessionId, input.sessionId),
            inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
          ),
        )
        .limit(1);

      if (activeRun) {
        await steerSession({
          actor,
          sessionId: input.sessionId,
          instruction: decisionNote,
          mode: "steer",
          fromHuman: true,
        });
      } else {
        await scheduleBotWakeupOrTripBreaker({
          session: { ...loaded.session, wakeupCount: 0, status: "active" },
          agent: loaded.agent,
          reason: `action_card_resolved:${input.card.id}`,
        });
      }
    }
  }

  async function steerFromActionCard(input: {
    ownerUserId: string;
    botId: string;
    sessionId: string;
    prompt: string;
  }): Promise<{ steered: boolean; replyText: string }> {
    const actor: BgAgentActor = { id: input.ownerUserId, role: "user" };
    const result = await steerSession({
      actor,
      sessionId: input.sessionId,
      instruction: input.prompt,
      mode: "steer",
      fromHuman: true,
    });
    return {
      steered: true,
      replyText: `Sent live steer directly to Background Agent session ${result.sessionId}.`,
    };
  }

  async function hasActiveBackgroundAgentsForBot(
    userId: string,
    botId: string,
  ): Promise<{ active: boolean; singleSessionId: string | null }> {
    const rows = await database
      .select({ id: backgroundAgentSessions.id })
      .from(backgroundAgentSessions)
      .where(
        and(
          eq(backgroundAgentSessions.ownerUserId, userId),
          eq(backgroundAgentSessions.botId, botId),
          inArray(backgroundAgentSessions.status, [...OPEN_SESSION_STATUSES]),
        ),
      )
      .limit(2);
    return {
      active: rows.length > 0,
      singleSessionId: rows.length === 1 ? (rows[0]?.id ?? null) : null,
    };
  }

  async function cleanupSessionWorktree(input: {
    actor: BgAgentActor;
    sessionId: string;
    force?: boolean;
  }): Promise<{ cleaned: boolean }> {
    const loaded = await loadSessionAndAgent(input.sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    assertCanAccessSession(input.actor, loaded.session);
    if (
      !loaded.session.workspacePath ||
      !loaded.session.worktreePath ||
      loaded.session.worktreeState === "cleaned"
    ) {
      return { cleaned: false };
    }
    const { removed } = await worktreeManager.cleanupWorktree({
      repoRoot: loaded.session.workspacePath,
      worktreePath: loaded.session.worktreePath,
      branch: loaded.session.worktreeBranch,
      force: input.force ?? true,
    });
    if (removed) {
      await database
        .update(backgroundAgentSessions)
        .set({ worktreeState: "cleaned", updatedAt: now() })
        .where(eq(backgroundAgentSessions.id, loaded.session.id));
    }
    return { cleaned: removed };
  }

  async function decryptWorkToken(encrypted: string): Promise<string> {
    return decryptSecret(encryptionKey, encrypted);
  }

  async function findStalePendingSteers(
    sessionId: string,
  ): Promise<BackgroundAgentMessageRow | null> {
    const [row] = await database
      .select()
      .from(backgroundAgentMessages)
      .where(
        and(
          eq(backgroundAgentMessages.sessionId, sessionId),
          inArray(backgroundAgentMessages.direction, [
            "bot_to_agent",
            "human_to_agent",
          ]),
          eq(backgroundAgentMessages.kind, "steer"),
          sql`coalesce((${backgroundAgentMessages.payload}->>'consumedByHook')::boolean, false) = false`,
        ),
      )
      .orderBy(asc(backgroundAgentMessages.seq))
      .limit(1);
    return row ?? null;
  }

  async function markSteerConsumedByHook(messageId: string): Promise<void> {
    await database
      .update(backgroundAgentMessages)
      .set({
        payload: sql`${backgroundAgentMessages.payload} || '{"consumedByHook":true}'::jsonb`,
      })
      .where(eq(backgroundAgentMessages.id, messageId));
  }

  return {
    database,
    queue,
    driverRegistry,
    worktreeManager,
    permissionPolicy,
    streamBus,
    encryptionKey,
    auditStore,
    callbackBaseUrl: callbackBase,
    resolveDirectThread: deps.resolveDirectThread,
    now,

    // Core session & run lifecycle
    createSession,
    startRun,
    dispatchFromBot,
    replyToSession,
    steerSession,
    cancelSession,
    resolvePermission,
    respondInput,
    listSessions,
    getSessionDetail,
    recordEvent,
    probeAgent,
    cleanupSessionWorktree,

    // Helpers for callbacks, tools, runners, and wiring
    loadAgentById,
    loadSessionAndAgent,
    listReachableAgentsForBot,
    resolveBotName,
    resolveDriverConnectionContext,
    decryptOptionalCredential,
    buildDriverStartInput,
    decryptWorkToken,
    appendMessage,
    scheduleBotWakeupOrTripBreaker,
    upsertBackgroundActionCard,
    enqueueHostCommand,
    leaseNextHostCommand,
    recordHostEvent,
    findSessionForActionCard,
    resolveActionCard,
    steerFromActionCard,
    hasActiveBackgroundAgentsForBot,
    clearGoalWaitBarrierIfDone,
    findStalePendingSteers,
    markSteerConsumedByHook,
    /** Expose `lte` check helper used by reaper. */
    _internal: { lte },
  };
}
