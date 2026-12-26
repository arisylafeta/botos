/** Settings persistence and due-schedule claiming for proactive check-ins. */
import { randomUUID } from "node:crypto";
import { and, desc, eq, lte, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { users } from "../db/schema/core";
import { botLifecycle } from "../db/schema/lifecycle";
import { proactiveSettings } from "../db/schema/proactive";
import { lockDefaults, recordOptOut } from "../memory/defaults";
import {
  ProactiveConflictError,
  ProactiveNotFoundError,
  ProactiveRefusedError,
  type ProactiveRunStatus,
  type ProactiveSetting,
  parseWith,
  proactiveSettingInputSchema,
  proactiveSettingPatchSchema,
  SAME_CHECK_IN,
} from "./types";

const claimable = and(
  eq(proactiveSettings.enabled, true),
  sql`not exists (select 1 from ${users} where ${users.id} = ${proactiveSettings.ownerUserId} and ${users.preferences}->>'proactive' = 'off')`,
  sql`not exists (select 1 from ${botLifecycle} where ${botLifecycle.ownerUserId} = ${proactiveSettings.ownerUserId} and ${botLifecycle.agentId} = ${proactiveSettings.agentId} and ${botLifecycle.pausedAt} is not null)`,
);

function fromServerClock(at: Date = new Date()) {
  return sql`${at.toISOString()}::timestamptz`;
}

export function createProactiveSettingsStore(database: Database) {
  const owned = (owner: string, id: string) =>
    and(eq(proactiveSettings.ownerUserId, owner), eq(proactiveSettings.id, id));

  async function get(owner: string, id: string): Promise<ProactiveSetting> {
    const [row] = await database
      .select()
      .from(proactiveSettings)
      .where(owned(owner, id))
      .limit(1);
    if (!row) throw new ProactiveNotFoundError();
    return row;
  }

  async function update(
    owner: string,
    id: string,
    input: unknown,
    executor: Pick<Database, "update"> = database,
  ) {
    const patch = parseWith(proactiveSettingPatchSchema, input);
    const minutes =
      patch.intervalMinutes ?? sql`${proactiveSettings.intervalMinutes}`;
    const oneIntervalOut = sql`${fromServerClock()} + make_interval(mins => ${minutes}::int)`;
    const kept =
      patch.intervalMinutes === undefined
        ? sql`${proactiveSettings.nextRunAt}`
        : sql`least(${proactiveSettings.nextRunAt}, ${oneIntervalOut})`;
    const [row] = await executor
      .update(proactiveSettings)
      .set({
        ...patch,
        nextRunAt:
          patch.enabled === true
            ? sql`case when ${proactiveSettings.enabled} then ${kept} else ${oneIntervalOut} end`
            : kept,
        updatedAt: new Date(),
      })
      .where(owned(owner, id))
      .returning();
    if (!row) throw new ProactiveNotFoundError();
    return row;
  }

  return {
    get,
    async forBot(
      owner: string,
      agentId: string,
    ): Promise<ProactiveSetting | null> {
      const [row] = await database
        .select()
        .from(proactiveSettings)
        .where(
          and(
            eq(proactiveSettings.ownerUserId, owner),
            eq(proactiveSettings.agentId, agentId),
          ),
        )
        .limit(1);
      return row ?? null;
    },
    async byId(id: string): Promise<ProactiveSetting | null> {
      const [row] = await database
        .select()
        .from(proactiveSettings)
        .where(eq(proactiveSettings.id, id))
        .limit(1);
      return row ?? null;
    },
    async list(owner: string): Promise<ProactiveSetting[]> {
      return database
        .select()
        .from(proactiveSettings)
        .where(eq(proactiveSettings.ownerUserId, owner))
        .orderBy(desc(proactiveSettings.createdAt));
    },
    async create(
      owner: string,
      input: unknown,
      threadId: string,
      options: { refuseExisting?: boolean } = {},
    ): Promise<ProactiveSetting> {
      const parsed = parseWith(proactiveSettingInputSchema, input);
      const sourceLink = parsed.sourceLink ?? null;
      return database.transaction(async (transaction) => {
        await lockDefaults(transaction, owner, parsed.agentId);
        const same = (
          await transaction
            .select()
            .from(proactiveSettings)
            .where(
              and(
                eq(proactiveSettings.ownerUserId, owner),
                eq(proactiveSettings.agentId, parsed.agentId),
              ),
            )
        ).find((row) =>
          sourceLink
            ? row.sourceLink === sourceLink
            : !row.sourceLink &&
              row.subject.toLowerCase() === parsed.subject.toLowerCase(),
        );
        if (same && options.refuseExisting)
          throw new ProactiveConflictError(SAME_CHECK_IN);
        if (same)
          return update(
            owner,
            same.id,
            {
              enabled: true,
              intervalMinutes: parsed.intervalMinutes,
              ...(parsed.focus ? { focus: parsed.focus } : {}),
            },
            transaction,
          );
        const [row] = await transaction
          .insert(proactiveSettings)
          .values({
            id: randomUUID(),
            ownerUserId: owner,
            threadId,
            ...parsed,
            sourceLink,
            nextRunAt: new Date(Date.now() + parsed.intervalMinutes * 60_000),
          })
          .returning();
        if (!row)
          throw new ProactiveRefusedError("Couldn't set up that check-in.");
        return row;
      });
    },
    update,
    async remove(owner: string, id: string) {
      const { agentId } = await get(owner, id);
      await database.transaction(async (transaction) => {
        await lockDefaults(transaction, owner, agentId);
        const rows = await transaction
          .delete(proactiveSettings)
          .where(owned(owner, id))
          .returning({ id: proactiveSettings.id });
        if (!rows.length) throw new ProactiveNotFoundError();
        await recordOptOut(transaction, {
          ownerUserId: owner,
          agentId,
          feature: "proactive_research",
        });
      });
    },
    /** Claims due settings and atomically advances each `nextRunAt` by one interval. */
    async claimDue(limit = 5): Promise<ProactiveSetting[]> {
      const due = await database
        .select({ id: proactiveSettings.id })
        .from(proactiveSettings)
        .where(and(claimable, lte(proactiveSettings.nextRunAt, new Date())))
        .limit(Math.min(limit, 10));
      const claimed: ProactiveSetting[] = [];
      for (const { id } of due) {
        const at = new Date();
        const [row] = await database
          .update(proactiveSettings)
          .set({
            nextRunAt: sql`${fromServerClock(at)} + make_interval(mins => ${proactiveSettings.intervalMinutes})`,
            updatedAt: at,
          })
          .where(
            and(
              eq(proactiveSettings.id, id),
              eq(proactiveSettings.enabled, true),
              lte(proactiveSettings.nextRunAt, at),
            ),
          )
          .returning();
        if (row) claimed.push(row);
      }
      return claimed;
    },
    async recordRun(
      id: string,
      status: ProactiveRunStatus,
      error: string | null = null,
    ) {
      await database
        .update(proactiveSettings)
        .set({
          lastStatus: status,
          lastError: error?.slice(0, 500) ?? null,
          ...(status === "running" ? { lastRunAt: new Date() } : {}),
          updatedAt: new Date(),
        })
        .where(eq(proactiveSettings.id, id));
    },
    async personOff(owner: string): Promise<boolean> {
      const [row] = await database
        .select({
          off: sql<boolean>`${users.preferences}->>'proactive' = 'off'`,
        })
        .from(users)
        .where(eq(users.id, owner))
        .limit(1);
      return row?.off === true;
    },
    async paused(owner: string, agentId: string): Promise<boolean> {
      const [row] = await database
        .select({ pausedAt: botLifecycle.pausedAt })
        .from(botLifecycle)
        .where(
          and(
            eq(botLifecycle.ownerUserId, owner),
            eq(botLifecycle.agentId, agentId),
          ),
        )
        .limit(1);
      return Boolean(row?.pausedAt);
    },
  };
}
