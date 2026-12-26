import {
  and,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import {
  actorCondition,
  appCondition,
  effectCondition,
  intentCondition,
  ruleCondition,
  toolCondition,
} from "../audit-filters";
import type { Database } from "../db/client";
import { auditEvents } from "../db/schema";
import { parsePageLimit } from "../paging";
import type { AuditEventQuery, AuditReader } from "./events";

type AuditCursor = {
  createdAt: string;
  id: string;
};

function encodeCursor(cursor: AuditCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

export class AuditQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuditQueryError";
  }
}

/** Matches any UUID accepted by PostgreSQL's `uuid` column on `audit_events.id`. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function decodeCursor(cursor: string): AuditCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    ) as Partial<AuditCursor> | null | undefined;

    if (
      typeof parsed?.id !== "string" ||
      !UUID.test(parsed.id) ||
      typeof parsed.createdAt !== "string" ||
      Number.isNaN(Date.parse(parsed.createdAt))
    ) {
      throw new AuditQueryError("cursor must be a valid audit page cursor");
    }
    return { id: parsed.id, createdAt: parsed.createdAt };
  } catch (error) {
    if (error instanceof AuditQueryError) throw error;
    throw new AuditQueryError("cursor must be a valid audit page cursor");
  }
}

function requestedValues(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  return raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function matchesRequested(column: PgColumn, values: string[] | undefined) {
  if (!values) return undefined;
  const [first, ...rest] = values;
  if (first === undefined) return sql`false`;
  if (rest.length === 0) return eq(column, first);
  return inArray(column, [first, ...rest]);
}

function notSucceededCall(tools: string[] | undefined) {
  return tools && tools.length > 0
    ? or(
        ne(auditEvents.eventType, "mcp.call_succeeded"),
        isNull(auditEvents.targetId),
        notInArray(auditEvents.targetId, tools),
      )
    : undefined;
}

function notRequested(column: PgColumn, values: string[] | undefined) {
  return values && values.length > 0 ? notInArray(column, values) : undefined;
}

function botCondition(bots: string[] | undefined) {
  if (!bots) return undefined;
  if (bots.length === 0) return sql`false`;
  const named = (column: SQL<string>) =>
    bots.length === 1 ? eq(column, bots[0] as string) : inArray(column, bots);
  return or(
    named(sql<string>`${auditEvents.payload} ->> 'bot'`),
    and(
      eq(auditEvents.targetType, "agent"),
      named(sql<string>`${auditEvents.targetId}`),
    ),
    and(
      eq(auditEvents.targetType, "host_access"),
      named(sql<string>`${auditEvents.payload} ->> 'botId'`),
    ),
    and(
      eq(auditEvents.targetType, "routine"),
      named(sql<string>`${auditEvents.payload} ->> 'agentId'`),
    ),
  );
}

export function createAuditReader(database: Database): AuditReader {
  return {
    list: async (query) => {
      const conditions = [
        matchesRequested(
          auditEvents.eventType,
          requestedValues(query.eventType),
        ),
        notRequested(
          auditEvents.eventType,
          requestedValues(query.excludeEventType),
        ),
        notSucceededCall(requestedValues(query.excludeCalls)),
        actorCondition(query.actorUserId),
        matchesRequested(
          auditEvents.initiatorKind,
          requestedValues(query.initiatorKind),
        ),
        matchesRequested(
          auditEvents.targetType,
          requestedValues(query.targetType),
        ),
        query.targetId ? eq(auditEvents.targetId, query.targetId) : undefined,
        botCondition(requestedValues(query.bot)),
        appCondition(requestedValues(query.app)),
        toolCondition(requestedValues(query.tool)),
        effectCondition(query.effect?.trim()),
        intentCondition(requestedValues(query.intent)),
        ruleCondition(query.rule),
        query.from
          ? gt(auditEvents.createdAt, new Date(query.from))
          : undefined,
        query.to ? lt(auditEvents.createdAt, new Date(query.to)) : undefined,
      ];
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;

      if (cursor) {
        // Bound as text and cast by PostgreSQL so microsecond precision survives pagination.
        const createdAt = sql`${cursor.createdAt}::timestamptz`;
        conditions.push(
          or(
            lt(auditEvents.createdAt, createdAt),
            and(
              eq(auditEvents.createdAt, createdAt),
              lt(auditEvents.id, cursor.id),
            ),
          ),
        );
      }

      const rows = await database
        .select({
          ...getTableColumns(auditEvents),
          cursorCreatedAt: sql<string>`to_char(${auditEvents.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        })
        .from(auditEvents)
        .where(and(...conditions))
        .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
        .limit(query.limit + 1);
      const hasNextPage = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);

      return {
        events: page.map(({ cursorCreatedAt: _cursorOnly, ...event }) => ({
          ...event,
          createdAt: event.createdAt.toISOString(),
          payload: event.payload as Record<string, unknown>,
        })),
        nextCursor:
          hasNextPage && last
            ? encodeCursor({
                id: last.id,
                createdAt: last.cursorCreatedAt,
              })
            : undefined,
      };
    },
  };
}

export function auditQueryFromUrl(url: URL): AuditEventQuery {
  const parsedLimit = parsePageLimit(url.searchParams.get("limit"), 100);
  if (!parsedLimit.ok) {
    throw new AuditQueryError(parsedLimit.error);
  }
  const limit = parsedLimit.limit ?? 50;
  const optional = (name: string) => url.searchParams.get(name) ?? undefined;

  const from = optional("from");
  if (from !== undefined && Number.isNaN(Date.parse(from))) {
    throw new AuditQueryError('Query parameter "from" must be a valid date.');
  }
  const to = optional("to");
  if (to !== undefined && Number.isNaN(Date.parse(to))) {
    throw new AuditQueryError('Query parameter "to" must be a valid date.');
  }

  const cursor = optional("cursor");
  if (cursor !== undefined) {
    decodeCursor(cursor);
  }

  return {
    cursor,
    limit,
    eventType: optional("eventType"),
    excludeEventType: optional("excludeEventType"),
    excludeCalls: optional("excludeCalls"),
    actorUserId: optional("actorUserId"),
    initiatorKind: optional("initiatorKind"),
    targetType: optional("targetType"),
    targetId: optional("targetId"),
    bot: optional("bot"),
    app: optional("app"),
    tool: optional("tool"),
    effect: optional("effect"),
    intent: optional("intent"),
    rule: optional("rule"),
    from,
    to,
  };
}
