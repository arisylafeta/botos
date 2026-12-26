/**
 * Suspends idle computers via PostgreSQL-leased work items, reading idleness strictly from the
 * audit trail so checking never wakes a sleeping computer.
 */
import { and, inArray, like, sql } from "drizzle-orm";
import {
  type ComputerKey,
  computerKeyText,
  parseComputerKey,
} from "../computer/computer-key";
import type { Database } from "../db/client";
import { auditEvents } from "../db/schema";
import { DEFAULT_MAX_ATTEMPTS, type WorkQueue } from "./queue";

export const CULL_KIND = "computer.suspend";

export type IdleComputerEntry = {
  key: ComputerKey;
  status: string;
  startedAt?: string;
};

export type IdleReaperCallback = {
  list(): Promise<IdleComputerEntry[]>;
  stop(input: { key: ComputerKey }): Promise<unknown>;
};

export type CullerOptions = {
  database: Database;
  queue: WorkQueue;
  provider: IdleReaperCallback;
  /** A computer untouched for this long is idle. */
  idleAfterMs: number;
  /** Replica identity for queue leases. */
  owner: string;
  leaseMs?: number;
  /** Attempts allowed before giving up on an item. */
  maxAttempts?: number;
  now?: () => Date;
};

export type CullReport = {
  considered: number;
  /** Suspended computers, as `person:<id>` or `bot:<id>`. */
  suspended: string[];
  skipped: { computer: string; reason: string }[];
};

/** Last audit activity timestamp per computer (`person:<id>` or legacy `bot:<id>`). */
export async function lastUsedByComputer(
  database: Database,
  computers: string[],
): Promise<Map<string, Date>> {
  if (computers.length === 0) return new Map();
  const computer = sql<string>`coalesce(${auditEvents.payload}->>'computer', 'bot:' || (${auditEvents.payload}->>'bot'))`;
  const rows = await database
    .select({ computer, last: sql<string>`max(${auditEvents.createdAt})` })
    .from(auditEvents)
    .where(
      and(
        like(auditEvents.eventType, "computer.%"),
        inArray(computer, computers),
      ),
    )
    .groupBy(computer);

  return new Map(
    rows
      .filter((row) => row.computer)
      .map((row) => [row.computer, new Date(row.last)] as const),
  );
}

/** Deduplicates running computer seats to one entry per physical computer (earliest start time). */
export function runningComputers(
  computers: IdleComputerEntry[],
): { key: ComputerKey; computer: string; startedAt?: string }[] {
  const seen = new Map<
    string,
    { key: ComputerKey; computer: string; startedAt?: string }
  >();
  for (const entry of computers) {
    if (entry.status !== "running") continue;
    const computer = computerKeyText(entry.key);
    const held = seen.get(computer);
    if (
      !held ||
      (entry.startedAt && (!held.startedAt || entry.startedAt < held.startedAt))
    ) {
      seen.set(computer, {
        key: entry.key,
        computer,
        ...(entry.startedAt ? { startedAt: entry.startedAt } : {}),
      });
    }
  }
  return [...seen.values()];
}

/** Enqueues idle computers for suspension without stopping them directly. */
export async function offerIdleComputers(
  options: CullerOptions,
): Promise<{ offered: string[] }> {
  const now = options.now?.() ?? new Date();
  const running = runningComputers(await options.provider.list());
  const used = await lastUsedByComputer(
    options.database,
    running.map((computer) => computer.computer),
  );

  const offered: string[] = [];
  for (const computer of running) {
    const since =
      used.get(computer.computer) ??
      (computer.startedAt ? new Date(computer.startedAt) : undefined);
    // Never suspend without evidence of last use or start time.
    if (!since) continue;
    if (now.getTime() - since.getTime() < options.idleAfterMs) continue;
    await options.queue.offer({
      kind: CULL_KIND,
      key: computer.computer,
      payload: { computer: computer.computer, idleSince: since.toISOString() },
    });
    offered.push(computer.computer);
  }
  return { offered };
}

/** Claims queued suspensions, re-checks idleness, and stops still-idle computers. */
export async function suspendClaimedComputers(
  options: CullerOptions,
): Promise<CullReport> {
  const leaseMs = options.leaseMs ?? 60_000;
  const claimed = await options.queue.claim({
    kind: CULL_KIND,
    owner: options.owner,
    leaseMs,
    limit: 20,
    ...(options.maxAttempts === undefined
      ? {}
      : { maxAttempts: options.maxAttempts }),
  });

  const report: CullReport = {
    considered: claimed.length,
    suspended: [],
    skipped: [],
  };

  for (const item of claimed) {
    const computer =
      typeof item.payload.computer === "string"
        ? item.payload.computer
        : typeof item.payload.botId === "string"
          ? `bot:${item.payload.botId}`
          : item.key;
    const key = parseComputerKey(computer);
    if (
      !(await options.queue.renew({
        kind: CULL_KIND,
        key: item.key,
        owner: options.owner,
        leaseMs,
      }))
    ) {
      report.skipped.push({
        computer,
        reason: "the lease went to another replica",
      });
      continue;
    }
    try {
      if (!key) throw new Error(`${computer} does not name a computer`);
      const now = options.now?.() ?? new Date();
      const used = await lastUsedByComputer(options.database, [computer]);
      const since = used.get(computer);
      if (since && now.getTime() - since.getTime() < options.idleAfterMs) {
        await options.queue.finish({
          kind: CULL_KIND,
          key: item.key,
          owner: options.owner,
        });
        report.skipped.push({
          computer,
          reason: "used again before it was suspended",
        });
        continue;
      }

      await options.provider.stop({ key });
      await options.queue.finish({
        kind: CULL_KIND,
        key: item.key,
        owner: options.owner,
      });
      report.suspended.push(computer);
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "could not be suspended";
      await options.queue.release({
        kind: CULL_KIND,
        key: item.key,
        owner: options.owner,
        delayMs: 5 * 60_000,
        reason,
      });
      if (item.attempts >= (options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS)) {
        console.warn(
          JSON.stringify({
            type: "computer-cull-gave-up",
            computer,
            attempts: item.attempts,
            reason,
          }),
        );
      }
      report.skipped.push({ computer, reason });
    }
  }

  return report;
}
