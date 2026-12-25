import {
  getBuiltinBackgroundAgentManifest,
  type MessageDirection,
  type MessageKind,
  OPEN_SESSION_STATUSES,
  type RunStatus,
  type SessionStatus,
} from "@openbot/shared/background-agents";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  agents,
  type BackgroundAgentMessageRow,
  type BackgroundAgentRow,
  type BackgroundAgentRunRow,
  type BackgroundAgentSessionRow,
  backgroundAgentMessages,
  backgroundAgentRuns,
  backgroundAgentSessions,
  backgroundAgents,
  pluginGrants,
} from "../../db/schema";
import { BgAgentNotFoundError } from "../errors";
import { BG_AGENT_PLUGIN_GRANT_KIND, type BgAgentActor } from "../store";
import {
  type BgMessageDto,
  type BgPendingDecisionOption,
  type BgPendingSessionDecision,
  type BgRunDto,
  type BgSessionCallbackEntry,
  type BgSessionDetailDto,
  type BgSessionStepEntry,
  type BgSessionSummaryDto,
  clipText,
  parseLimits,
  type RuntimeCore,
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

function extractRawRows(raw: unknown): Record<string, unknown>[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.rows)
      ? raw.rows
      : [];
  return list.filter(isRecord);
}

function toOptionalDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

export type SessionQueries = ReturnType<typeof createSessionQueries>;

export function createSessionQueries(core: RuntimeCore) {
  const { database } = core;

  async function resolveBotName(botId: string): Promise<string> {
    if (core.resolveBotNameOverride) {
      const custom = await core.resolveBotNameOverride(botId).catch(() => null);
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

  async function listSessions(
    actor: BgAgentActor,
    filters: {
      botId?: string;
      backgroundAgentId?: string;
      status?: SessionStatus;
      threadId?: string;
      openOnly?: boolean;
      /** Force strict `ownerUserId = actor.id` scoping even for admins (prevents cross-tenant Bot tool leakage). */
      ownerOnly?: boolean;
      limit?: number;
    } = {},
  ): Promise<BgSessionSummaryDto[]> {
    const conditions = [isNull(backgroundAgents.deletedAt)];
    if (filters.ownerOnly || actor.role !== "admin") {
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

    // Bounded lightweight hydration:
    // 1. Latest run per session ONLY via DISTINCT ON (omits heavy input_envelope / result_payload JSONB).
    // 2. Latest <=12 messages per session (+ any active pending permission/question message) with
    //    truncated content preview & minimal payload projection.
    const [latestRunsRaw, rankedMsgResult, pendingPermResult] =
      await Promise.all([
        database.execute(sql`
          select distinct on (session_id)
            session_id as "sessionId",
            status,
            started_at as "startedAt",
            left(coalesce(result_summary, ''), 200) as "resultSummary"
          from background_agent_runs
          where session_id in (${sessionIdValues})
          order by session_id, run_number desc
        `),
        database.execute(sql`
          select id
          from (
            select
              id,
              row_number() over (partition by session_id order by seq desc) as rn
            from background_agent_messages
            where session_id in (${sessionIdValues})
          ) ranked
          where rn <= 12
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

    const extractIds = (raw: unknown): string[] =>
      extractRawRows(raw)
        .map((row) => (typeof row.id === "string" ? row.id : ""))
        .filter(Boolean);

    const messageIdSet = new Set<string>([
      ...extractIds(rankedMsgResult),
      ...extractIds(pendingPermResult),
      ...pendingQuestionIds,
    ]);

    const lightMessages: LightweightMessageProjection[] =
      messageIdSet.size > 0
        ? await database
            .select({
              id: backgroundAgentMessages.id,
              sessionId: backgroundAgentMessages.sessionId,
              seq: backgroundAgentMessages.seq,
              direction: backgroundAgentMessages.direction,
              kind: backgroundAgentMessages.kind,
              inlineWaitExpiresAt: backgroundAgentMessages.inlineWaitExpiresAt,
              contentText: sql<string>`left(${backgroundAgentMessages.contentText}, 400)`,
              payload: sql<unknown>`case when ${backgroundAgentMessages.kind} in ('permission_request', 'question') then ${backgroundAgentMessages.payload} else jsonb_build_object('channel', ${backgroundAgentMessages.payload}->'channel') end`,
              createdAt: backgroundAgentMessages.createdAt,
            })
            .from(backgroundAgentMessages)
            .where(inArray(backgroundAgentMessages.id, [...messageIdSet]))
            .orderBy(desc(backgroundAgentMessages.seq))
        : [];

    const latestRunBySession = new Map<string, LatestRunProjection>();
    for (const raw of extractRawRows(latestRunsRaw)) {
      const sessionId = typeof raw.sessionId === "string" ? raw.sessionId : "";
      const status =
        typeof raw.status === "string" ? (raw.status as RunStatus) : null;
      if (!sessionId || !status) continue;
      latestRunBySession.set(sessionId, {
        sessionId,
        status,
        startedAt: toOptionalDate(raw.startedAt),
        resultSummary:
          typeof raw.resultSummary === "string" && raw.resultSummary.length > 0
            ? raw.resultSummary
            : null,
      });
    }

    const messagesBySession = new Map<string, LightweightMessageProjection[]>();
    for (const msg of lightMessages) {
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

  return {
    resolveBotName,
    loadAgentById,
    loadSessionAndAgent,
    assertCanAccessSession,
    canAccessAgent,
    listSessions,
    getSessionDetail,
    listReachableAgentsForBot,
    hasActiveBackgroundAgentsForBot,
  };
}
