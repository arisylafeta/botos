import {
  ACTIVE_RUN_STATUSES,
  OPEN_SESSION_STATUSES,
  type RunStatus,
  type SessionStatus,
} from "@openbot/shared/background-agents";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  agents,
  type BackgroundAgentRow,
  type BackgroundAgentSessionRow,
  backgroundAgentMessages,
  backgroundAgentRuns,
  backgroundAgentSessions,
  backgroundAgents,
  pluginGrants,
} from "../../db/schema";
import { BG_AGENT_PLUGIN_GRANT_KIND, type BgAgentActor } from "../actor-types";
import { BgAgentNotFoundError } from "../errors";
import {
  extractRawRows,
  hydrateSessionEnrichment,
  type LatestRunProjection,
  type LightweightMessageProjection,
  toMessageDto,
  toOptionalDate,
  toRunDto,
  toSessionSummaryDto,
} from "./session-reads";
import type {
  BgSessionDetailDto,
  BgSessionSummaryDto,
  RuntimeCore,
} from "./types";

export {
  hydrateSessionEnrichment,
  type LatestRunProjection,
  type LightweightMessageProjection,
  toMessageDto,
  toRunDto,
  toSessionSummaryDto,
};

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

  async function requireSessionForActor(
    actor: BgAgentActor,
    sessionId: string,
  ): Promise<{
    session: BackgroundAgentSessionRow;
    agent: BackgroundAgentRow;
  }> {
    const loaded = await loadSessionAndAgent(sessionId);
    if (!loaded) {
      throw new BgAgentNotFoundError("Background agent session not found.");
    }
    assertCanAccessSession(actor, loaded.session);
    return loaded;
  }

  async function findLatestActiveRun(sessionId: string) {
    const [activeRun] = await database
      .select()
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.sessionId, sessionId),
          inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      )
      .orderBy(desc(backgroundAgentRuns.runNumber))
      .limit(1);
    return activeRun ?? null;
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
    const loaded = await requireSessionForActor(actor, sessionId);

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
    requireSessionForActor,
    findLatestActiveRun,
    assertCanAccessSession,
    canAccessAgent,
    listSessions,
    getSessionDetail,
    listReachableAgentsForBot,
    hasActiveBackgroundAgentsForBot,
  };
}
