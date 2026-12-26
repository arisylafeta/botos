/**
 * PostgreSQL-backed durable work queue using `for update skip locked` and database-clock leases
 * so multiple replicas claim and recover work without a coordinator.
 */
import { and, eq, gte, isNull, like, lt, or, sql } from "drizzle-orm";
import postgres from "postgres";
import type { Database } from "../db/client";
import { workItems } from "../db/schema";

/** PostgreSQL LISTEN/NOTIFY channel announced when work is offered (latency optimization only). */
export const WORK_OFFERED_TOPIC = "openbot_work_offered";

const announceOffered = (db: Pick<Database, "execute">, kind: string) =>
  db.execute(sql`select pg_notify(${WORK_OFFERED_TOPIC}, ${kind})`);

export type WorkOfferedListener = { stop: () => Promise<void> };

/** Subscribes on a dedicated connection to `WORK_OFFERED_TOPIC` wake-up notifications. */
export async function startWorkOfferedListener(
  databaseUrl: string,
  onOffered: (kind: string) => void,
): Promise<WorkOfferedListener> {
  const connection = postgres(databaseUrl, { max: 1 });

  await connection.listen(WORK_OFFERED_TOPIC, (payload) => {
    try {
      onOffered(payload);
    } catch {
      // Polling remains authoritative; listener errors do not tear down the subscription.
    }
  });

  return {
    stop: async () => {
      await connection.end();
    },
  };
}

export type WorkItem = {
  kind: string;
  key: string;
  payload: Record<string, unknown>;
  /** Total claims including this one (`1` guarantees no prior attempt ran). */
  attempts: number;
};

/** Default attempt cap after which an item stops being claimed and stays queryable as terminal. */
export const DEFAULT_MAX_ATTEMPTS = 5;

export type WorkQueue = {
  /** Enqueues work idempotently on `(kind, key)`, with optional atomic prefix cap (`atMost`). */
  offer: (item: {
    kind: string;
    key: string;
    payload?: Record<string, unknown>;
    runAt?: Date;
    atMost?: { keyPrefix: string; max: number };
  }) => Promise<"queued" | "already" | "refused">;
  /** Claims up to `limit` due items leased to `owner`. */
  claim: (input: {
    kind: string;
    owner: string;
    leaseMs: number;
    limit?: number;
    maxAttempts?: number;
  }) => Promise<WorkItem[]>;
  /** Extends an active lease; false if another owner already took it. */
  renew: (input: {
    kind: string;
    key: string;
    owner: string;
    leaseMs: number;
  }) => Promise<boolean>;
  /** Marks an item finished (retained for duplicate-key protection until purged). */
  finish: (input: {
    kind: string;
    key: string;
    owner: string;
  }) => Promise<boolean>;
  /** Releases a claimed item for retry after `delayMs`. */
  release: (input: {
    kind: string;
    key: string;
    owner: string;
    delayMs: number;
    reason?: string;
    /** Decrements attempts when the work did not run (e.g. waited on a busy lock). */
    uncounted?: boolean;
    /** JSONB fields merged into the item's payload for subsequent retries. */
    payload?: Record<string, unknown>;
  }) => Promise<boolean>;
  /** Deletes finished and exhausted items older than their retention windows. */
  purge: (input: {
    kind: string;
    olderThanMs: number;
    finishedOlderThanMs?: number;
    maxAttempts?: number;
  }) => Promise<number>;
};

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/** Database-clock timestamp `ms` from now. */
function fromNow(ms: number) {
  return sql`now() + make_interval(secs => ${ms / 1000})`;
}

export function createWorkQueue(database: Database): WorkQueue {
  const ours = (kind: string, key: string, owner: string) =>
    and(
      eq(workItems.kind, kind),
      eq(workItems.key, key),
      eq(workItems.claimedBy, owner),
      isNull(workItems.finishedAt),
    );

  return {
    async offer({ kind, key, payload = {}, runAt, atMost }) {
      const write = async (transaction: Pick<Database, "insert">) =>
        transaction
          .insert(workItems)
          .values({ kind, key, payload, ...(runAt ? { runAt } : {}) })
          .onConflictDoNothing()
          .returning({ key: workItems.key });

      if (!atMost) {
        const [written] = await write(database);
        if (written) await announceOffered(database, kind);
        return written ? "queued" : "already";
      }

      return database.transaction(async (transaction) => {
        await transaction.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`${kind}:${atMost.keyPrefix}`}))`,
        );
        const [row] = await transaction
          .select({ total: sql<number>`count(*)::int` })
          .from(workItems)
          .where(
            and(
              eq(workItems.kind, kind),
              like(workItems.key, `${escapeLike(atMost.keyPrefix)}%`),
            ),
          );
        const already = await transaction
          .select({ key: workItems.key })
          .from(workItems)
          .where(and(eq(workItems.kind, kind), eq(workItems.key, key)))
          .limit(1);
        if (already.length > 0) return "already";
        if ((row?.total ?? 0) >= atMost.max) return "refused";
        const [written] = await write(transaction);
        if (written) await announceOffered(transaction, kind);
        return written ? "queued" : "already";
      });
    },

    async claim({
      kind,
      owner,
      leaseMs,
      limit = 1,
      maxAttempts = DEFAULT_MAX_ATTEMPTS,
    }) {
      return database.transaction(async (transaction) => {
        const due = await transaction.execute(sql`
          select "kind", "key"
          from "work_items"
          where "kind" = ${kind}
            and "finished_at" is null
            and "attempts" < ${maxAttempts}
            and "run_at" <= now()
            and ("lease_until" is null or "lease_until" <= now())
          order by "run_at" asc
          limit ${limit}
          for update skip locked
        `);

        const rows = (
          Array.isArray(due) ? due : ((due as { rows?: unknown[] })?.rows ?? [])
        ) as {
          kind: string;
          key: string;
        }[];
        if (rows.length === 0) return [];

        const claimed: WorkItem[] = [];
        for (const row of rows) {
          const [updated] = await transaction
            .update(workItems)
            .set({
              claimedBy: owner,
              leaseUntil: fromNow(leaseMs),
              attempts: sql`${workItems.attempts} + 1`,
              updatedAt: sql`now()`,
            })
            .where(
              and(eq(workItems.kind, row.kind), eq(workItems.key, row.key)),
            )
            .returning({
              kind: workItems.kind,
              key: workItems.key,
              payload: workItems.payload,
              attempts: workItems.attempts,
            });
          if (updated) {
            claimed.push({
              kind: updated.kind,
              key: updated.key,
              payload: (updated.payload ?? {}) as Record<string, unknown>,
              attempts: updated.attempts,
            });
          }
        }
        return claimed;
      });
    },

    async renew({ kind, key, owner, leaseMs }) {
      const [renewed] = await database
        .update(workItems)
        .set({ leaseUntil: fromNow(leaseMs), updatedAt: sql`now()` })
        .where(ours(kind, key, owner))
        .returning({ key: workItems.key });
      return Boolean(renewed);
    },

    async finish({ kind, key, owner }) {
      const [finished] = await database
        .update(workItems)
        .set({
          finishedAt: sql`now()`,
          claimedBy: null,
          leaseUntil: null,
          updatedAt: sql`now()`,
        })
        .where(ours(kind, key, owner))
        .returning({ key: workItems.key });
      return Boolean(finished);
    },

    async release({ kind, key, owner, delayMs, reason, uncounted, payload }) {
      const [released] = await database
        .update(workItems)
        .set({
          claimedBy: null,
          leaseUntil: null,
          runAt: fromNow(delayMs),
          updatedAt: sql`now()`,
          ...(reason === undefined ? {} : { lastError: reason }),
          ...(uncounted
            ? { attempts: sql`greatest(${workItems.attempts} - 1, 0)` }
            : {}),
          ...(payload === undefined
            ? {}
            : {
                // Bind as text and cast to jsonb so jsonb `||` merges objects instead of creating an array.
                payload: sql`${workItems.payload} || ${JSON.stringify(payload)}::text::jsonb`,
              }),
        })
        .where(ours(kind, key, owner))
        .returning({ key: workItems.key });
      return Boolean(released);
    },

    async purge({
      kind,
      olderThanMs,
      finishedOlderThanMs = olderThanMs,
      maxAttempts = DEFAULT_MAX_ATTEMPTS,
    }) {
      const cutoff = fromNow(-olderThanMs);
      const finishedCutoff = fromNow(-finishedOlderThanMs);
      const gone = await database
        .delete(workItems)
        .where(
          and(
            eq(workItems.kind, kind),
            or(
              lt(workItems.finishedAt, finishedCutoff),
              and(
                gte(workItems.attempts, maxAttempts),
                lt(workItems.updatedAt, cutoff),
              ),
            ),
          ),
        )
        .returning({ key: workItems.key });
      return gone.length;
    },
  };
}
