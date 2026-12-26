/** Suggestion and audit-read persistence for proactive check-ins. */
import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { auditEvents } from "../db/schema/core";
import { proactiveSuggestions } from "../db/schema/proactive";
import { botTasks } from "../db/schema/tasks";
import { PROACTIVE_INITIATOR_PREFIX } from "./initiator";
import {
  HIDDEN_DAYS,
  ProactiveNotFoundError,
  ProactiveRefusedError,
  type ProactiveSuggestion,
  sameThing,
  titleKey,
} from "./types";

/** Connector read recorded by the audit trail for provenance checks. */
export type ProactiveRead = { ref: string; at: Date };

/** Person's prior open items, active tasks, recently hidden items, and started items for dedupe/context. */
export type PriorItems = {
  open: {
    id: string;
    agentId: string;
    title: string;
    sourceLink: string | null;
  }[];
  tasks: { agentId: string; title: string; sourceLink: string | null }[];
  hidden: {
    agentId: string;
    title: string;
    sourceLink: string | null;
    sourceApp: string | null;
  }[];
  started: { title: string }[];
};

/** New suggestion payload raised by a check-in before id/status assignment. */
export type NewSuggestion = Omit<
  ProactiveSuggestion,
  | "id"
  | "status"
  | "dedupeKey"
  | "pingId"
  | "deliveredAt"
  | "resolvedAt"
  | "createdAt"
>;

type Executor = Pick<Database, "select" | "insert" | "update" | "execute">;

const PRIOR_LIMIT = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** True when `error` (or its wrapped `cause`) is a PostgreSQL unique violation on `constraint`. */
export function violatesConstraint(
  error: unknown,
  constraint: string,
): boolean {
  const candidates: unknown[] = [error];
  if (isRecord(error) && "cause" in error) candidates.push(error.cause);
  return candidates.some(
    (candidate) =>
      isRecord(candidate) &&
      candidate.errno === "23505" &&
      candidate.constraint === constraint,
  );
}

async function lockItems(executor: Executor, owner: string) {
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`proactive-items\u001f${owner}`}, 0))`,
  );
}

async function insertSuggestion(
  executor: Executor,
  input: NewSuggestion,
): Promise<ProactiveSuggestion> {
  try {
    const [row] = await executor
      .insert(proactiveSuggestions)
      .values({
        id: randomUUID(),
        ...input,
        dedupeKey: titleKey(input.title),
      })
      .returning();
    if (!row) throw new Error("Suggestion insert returned no row.");
    return row;
  } catch (error) {
    if (violatesConstraint(error, "proactive_suggestions_open_dedupe_idx"))
      throw new ProactiveRefusedError(
        "This is already raised and still open. Do not raise it again.",
      );
    throw error;
  }
}

async function priorItemsOf(
  executor: Executor,
  owner: string,
  agentId: string,
): Promise<PriorItems> {
  const since = new Date(Date.now() - HIDDEN_DAYS * 86_400_000);
  const theirs = eq(proactiveSuggestions.ownerUserId, owner);
  const columns = {
    id: proactiveSuggestions.id,
    agentId: proactiveSuggestions.agentId,
    title: proactiveSuggestions.title,
    sourceLink: proactiveSuggestions.sourceLink,
    sourceApp: proactiveSuggestions.sourceApp,
  };
  // Executed sequentially because a transaction shares one connection.
  const open = await executor
    .select(columns)
    .from(proactiveSuggestions)
    .where(and(theirs, eq(proactiveSuggestions.status, "open")))
    .orderBy(desc(proactiveSuggestions.createdAt))
    .limit(PRIOR_LIMIT);
  const hidden = await executor
    .select(columns)
    .from(proactiveSuggestions)
    .where(
      and(
        theirs,
        eq(proactiveSuggestions.status, "dismissed"),
        gte(proactiveSuggestions.resolvedAt, since),
      ),
    )
    .orderBy(desc(proactiveSuggestions.resolvedAt))
    .limit(PRIOR_LIMIT);
  const started = await executor
    .select(columns)
    .from(proactiveSuggestions)
    .where(
      and(
        theirs,
        eq(proactiveSuggestions.agentId, agentId),
        eq(proactiveSuggestions.status, "started"),
        gte(proactiveSuggestions.resolvedAt, since),
      ),
    )
    .orderBy(desc(proactiveSuggestions.resolvedAt))
    .limit(20);
  const tasks = await executor
    .select({
      agentId: botTasks.agentId,
      title: botTasks.title,
      sourceLink: botTasks.sourceLink,
    })
    .from(botTasks)
    .where(and(eq(botTasks.ownerUserId, owner), isNull(botTasks.resolvedAt)))
    .orderBy(desc(botTasks.createdAt))
    .limit(PRIOR_LIMIT);
  return {
    open: open.map(({ id, agentId, title, sourceLink }) => ({
      id,
      agentId,
      title,
      sourceLink,
    })),
    tasks,
    hidden: hidden.map(({ agentId, title, sourceLink, sourceApp }) => ({
      agentId,
      title,
      sourceLink,
      sourceApp,
    })),
    started: started.map(({ title }) => ({ title })),
  };
}

export function createProactiveSuggestionsStore(database: Database) {
  return {
    /** Successful connector reads this proactive run made, from the audit trail. */
    async readsFor(runId: string): Promise<ProactiveRead[]> {
      const rows = await database
        .select({ ref: auditEvents.targetId, at: auditEvents.createdAt })
        .from(auditEvents)
        .where(
          and(
            eq(
              auditEvents.initiatorId,
              `${PROACTIVE_INITIATOR_PREFIX}${runId}`,
            ),
            eq(auditEvents.eventType, "mcp.call_succeeded"),
            gte(auditEvents.createdAt, new Date(Date.now() - 86_400_000)),
          ),
        )
        .limit(200);
      return rows.flatMap((row) =>
        row.ref ? [{ ref: row.ref, at: row.at }] : [],
      );
    },
    /** Connector read calls that failed at the app boundary during this run. */
    async failedReadsFor(runId: string): Promise<string[]> {
      const rows = await database
        .selectDistinct({ ref: auditEvents.targetId })
        .from(auditEvents)
        .where(
          and(
            eq(
              auditEvents.initiatorId,
              `${PROACTIVE_INITIATOR_PREFIX}${runId}`,
            ),
            eq(auditEvents.eventType, "mcp.call_failed"),
            gte(auditEvents.createdAt, new Date(Date.now() - 86_400_000)),
          ),
        )
        .limit(200);
      return rows.flatMap((row) => (row.ref ? [row.ref] : []));
    },
    async countSuggestions(runId: string) {
      const [row] = await database
        .select({ count: sql<number>`count(*)::int` })
        .from(proactiveSuggestions)
        .where(eq(proactiveSuggestions.runId, runId));
      return row?.count ?? 0;
    },
    async addSuggestion(input: NewSuggestion): Promise<ProactiveSuggestion> {
      return insertSuggestion(database, input);
    },
    priorItems: (owner: string, agentId: string) =>
      priorItemsOf(database, owner, agentId),
    /** Checks repeats across all the person's Bots and inserts under one per-person advisory lock. */
    async raise(
      input: NewSuggestion,
      refuse: (prior: PriorItems) => string | null,
    ): Promise<ProactiveSuggestion> {
      return database.transaction(async (transaction) => {
        await lockItems(transaction, input.ownerUserId);
        const repeat = refuse(
          await priorItemsOf(transaction, input.ownerUserId, input.agentId),
        );
        if (repeat) throw new ProactiveRefusedError(repeat);
        return insertSuggestion(transaction, input);
      });
    },
    /** Marks an open suggestion for this setting as superseded when no longer needed. */
    async clearSuggestion(
      settingId: string,
      id: string,
    ): Promise<ProactiveSuggestion | null> {
      const [row] = await database
        .update(proactiveSuggestions)
        .set({ status: "superseded", resolvedAt: new Date() })
        .where(
          and(
            eq(proactiveSuggestions.settingId, settingId),
            eq(proactiveSuggestions.id, id),
            eq(proactiveSuggestions.status, "open"),
          ),
        )
        .returning();
      return row ?? null;
    },
    async suggestions(owner: string): Promise<ProactiveSuggestion[]> {
      return database
        .select()
        .from(proactiveSuggestions)
        .where(
          and(
            eq(proactiveSuggestions.ownerUserId, owner),
            eq(proactiveSuggestions.status, "open"),
          ),
        )
        .orderBy(desc(proactiveSuggestions.createdAt))
        .limit(100);
    },
    async suggestion(owner: string, id: string): Promise<ProactiveSuggestion> {
      const [row] = await database
        .select()
        .from(proactiveSuggestions)
        .where(
          and(
            eq(proactiveSuggestions.ownerUserId, owner),
            eq(proactiveSuggestions.id, id),
          ),
        )
        .limit(1);
      if (!row) throw new ProactiveNotFoundError();
      return row;
    },
    /** Transitions an open suggestion once to `dismissed` or `started`. */
    async resolveSuggestion(
      owner: string,
      id: string,
      status: "dismissed" | "started",
    ): Promise<ProactiveSuggestion> {
      const [row] = await database
        .update(proactiveSuggestions)
        .set({ status, resolvedAt: new Date() })
        .where(
          and(
            eq(proactiveSuggestions.ownerUserId, owner),
            eq(proactiveSuggestions.id, id),
            eq(proactiveSuggestions.status, "open"),
          ),
        )
        .returning();
      if (!row)
        throw new ProactiveRefusedError(
          "This suggestion was already started or dismissed.",
        );
      return row;
    },
    /** Reverts a failed Start back to `open` unless another Bot already raised an open duplicate. */
    async reopenSuggestion(owner: string, id: string) {
      try {
        await database.transaction(async (transaction) => {
          await lockItems(transaction, owner);
          const [item] = await transaction
            .select()
            .from(proactiveSuggestions)
            .where(
              and(
                eq(proactiveSuggestions.ownerUserId, owner),
                eq(proactiveSuggestions.id, id),
                eq(proactiveSuggestions.status, "started"),
              ),
            )
            .limit(1);
          if (!item) return;
          const { open } = await priorItemsOf(transaction, owner, item.agentId);
          if (open.some((other) => sameThing(other, item))) return;
          await transaction
            .update(proactiveSuggestions)
            .set({ status: "open", resolvedAt: null })
            .where(eq(proactiveSuggestions.id, item.id));
        });
      } catch (error) {
        if (!violatesConstraint(error, "proactive_suggestions_open_dedupe_idx"))
          throw error;
      }
    },
  };
}
