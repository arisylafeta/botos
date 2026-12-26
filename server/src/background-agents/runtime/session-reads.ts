import {
  getBuiltinBackgroundAgentManifest,
  type MessageDirection,
  type MessageKind,
  type RunStatus,
} from "@openbot/shared/background-agents";
import type {
  BackgroundAgentMessageRow,
  BackgroundAgentRow,
  BackgroundAgentRunRow,
  BackgroundAgentSessionRow,
} from "../../db/schema";
import {
  type BgMessageDto,
  type BgPendingDecisionOption,
  type BgPendingSessionDecision,
  type BgRunDto,
  type BgSessionCallbackEntry,
  type BgSessionStepEntry,
  type BgSessionSummaryDto,
  clipText,
  parseLimits,
} from "./types";

export type LatestRunProjection = {
  sessionId: string;
  status: RunStatus;
  startedAt: Date | null;
  resultSummary: string | null;
};

export type LightweightMessageProjection = {
  id: string;
  sessionId: string;
  seq: number;
  direction: MessageDirection;
  kind: MessageKind;
  inlineWaitExpiresAt: Date | null;
  contentText: string;
  payload: unknown;
  createdAt: Date;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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

export function extractRawRows(raw: unknown): Record<string, unknown>[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.rows)
      ? raw.rows
      : [];
  return list.filter(isRecord);
}

export function toOptionalDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

export function hydrateSessionEnrichment(input: {
  session: BackgroundAgentSessionRow;
  agent: Pick<
    BackgroundAgentRow,
    "name" | "slug" | "driver" | "executionLocality"
  > & {
    manifestId?: string | null;
    limitsConfig?: BackgroundAgentRow["limitsConfig"] | null;
  };
  latestRun?: LatestRunProjection;
  messages?: readonly LightweightMessageProjection[];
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
    const permMsg = [...ordered].reverse().find((m) => {
      if (m.kind !== "permission_request") return false;
      const payload = isRecord(m.payload) ? m.payload : null;
      return payload?.requestId === session.pendingPermissionId;
    });
    const payload = isRecord(permMsg?.payload) ? permMsg.payload : {};
    const rawOptions = Array.isArray(payload.options) ? payload.options : [];
    const options: BgPendingDecisionOption[] = [];
    for (const entry of rawOptions) {
      if (!isRecord(entry)) continue;
      const id = typeof entry.id === "string" ? entry.id : "";
      const label = typeof entry.label === "string" ? entry.label : id;
      const kind =
        entry.kind === "allow_once" ||
        entry.kind === "allow_session" ||
        entry.kind === "allow_always" ||
        entry.kind === "deny"
          ? entry.kind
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
    const payload = isRecord(qMsg?.payload) ? qMsg.payload : {};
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
        isRecord(m.payload) ? m.payload : {},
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

export function toSessionSummaryDto(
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
    latestRun?: LatestRunProjection;
    messages?: readonly LightweightMessageProjection[];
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
    metadata: isRecord(session.metadata) ? session.metadata : {},
    startedAt: enrichment.startedAt,
    closedAt: session.closedAt?.toISOString() ?? null,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
  };
}

export function toRunDto(run: BackgroundAgentRunRow): BgRunDto {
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

export function toMessageDto(msg: BackgroundAgentMessageRow): BgMessageDto {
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
    payload: isRecord(msg.payload) ? msg.payload : {},
    botConsumedAt: msg.botConsumedAt?.toISOString() ?? null,
    createdAt: msg.createdAt.toISOString(),
  };
}
