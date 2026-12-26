/** Owner-scoped persistence and live-state projection for started proactive tasks. */
import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { botTasks, channels, workItems } from "../../db/schema";
import type { BotTaskOrigin } from "../../db/schema/tasks";
import type { BotTaskCounts, TaskPayload } from "../contracts";
import {
  PROACTIVE_TASK_KIND,
  readTaskStates,
  type TaskRow,
  type TaskState,
  taskStatus,
} from "./state";

export class TaskNotFoundError extends Error {
  constructor() {
    super("Couldn't find that task.");
    this.name = "TaskNotFoundError";
  }
}

/** Refusal caused by the task's current state, safe to show directly to the person. */
export class TaskRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskRefusedError";
  }
}

/** Retention window for resolved tasks on the task list. */
export const RESOLVED_FOR_DAYS = 7;
const LIST_LIMIT = 200;

export type NewTask = {
  ownerUserId: string;
  agentId: string;
  channelId: string;
  title: string;
  why: string | null;
  origin: BotTaskOrigin;
  suggestionId: string | null;
  sourceApp: string | null;
  sourceLink: string | null;
};

/** Transaction handle shared when creating a task alongside its conversation. */
export type TaskTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];

/** First paragraph of an item's detail: why it matters. */
export function whyOf(detail: string): string | null {
  return detail.split(/\n\s*\n/)[0]?.trim() || null;
}

/** Formats a started check-in item as the person's ask for the Bot. */
export function itemAsk(item: {
  title: string;
  detail: string;
  sourceLink: string | null;
}): string {
  return `${item.title}\n\n${item.detail}${item.sourceLink ? `\n\nSource: ${item.sourceLink}` : ""}`;
}

const askIn = (input: Record<string, unknown> | null) =>
  typeof input?.text === "string" && input.text.trim() ? input.text : null;

/** SQL predicate matching tasks visible on the list (open, recently resolved, or reopened). */
export const listedTask = sql`(
    ${botTasks.resolvedAt} is null
    or ${botTasks.resolvedAt} > now() - make_interval(days => ${RESOLVED_FOR_DAYS})
    or exists (
      select 1 from ${workItems}
      where ${workItems.kind} = ${PROACTIVE_TASK_KIND}
        and ${workItems.payload}->>'taskId' = ${botTasks.id}
        and ${workItems.createdAt} > ${botTasks.resolvedAt}
    )
    or exists (
      select 1 from ${channels}
      where ${channels.id} = ${botTasks.channelId}
        and ${channels.lastMessageSourceId} is null
        and ${channels.lastMessageAt} > ${botTasks.resolvedAt}
    )
  )`;

export type TaskStore = ReturnType<typeof createTaskStore>;

export function createTaskStore(
  database: Database,
  options: { now?: () => Date } = {},
) {
  const now = options.now ?? (() => new Date());
  const owned = (owner: string, id: string) =>
    and(eq(botTasks.ownerUserId, owner), eq(botTasks.id, id));

  function recordOf(row: TaskRow, state: TaskState | undefined): TaskPayload {
    const resolvedAt = state ? state.resolvedAt : row.resolvedAt;
    const status = taskStatus({
      resolved: resolvedAt !== null,
      needsInput: state?.needsInput ?? false,
      working: state?.working ?? false,
      failed: (state?.failure ?? null) !== null,
    });
    const failedOrDone = status === "failed" || status === "resolved";
    return {
      id: row.id,
      agentId: row.agentId,
      channelId: row.channelId,
      threadId: state?.threadId ?? null,
      title: row.title,
      why: row.why,
      origin: row.origin,
      suggestionId: row.suggestionId,
      sourceApp: row.sourceApp,
      sourceLink: row.sourceLink,
      status,
      failure: failedOrDone ? (state?.failure ?? null) : null,
      failedAt: failedOrDone ? (state?.failedAt?.toISOString() ?? null) : null,
      next: state?.next ?? null,
      resolvedAt: resolvedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async function withState(owner: string, rows: TaskRow[]) {
    const state = await readTaskStates(database, owner, rows, now());
    return rows.map((row) => recordOf(row, state.get(row.id)));
  }

  async function oneWithState(owner: string, id: string) {
    const [row] = await database
      .select()
      .from(botTasks)
      .where(owned(owner, id))
      .limit(1);
    if (!row) throw new TaskNotFoundError();
    const state = (await readTaskStates(database, owner, [row], now())).get(id);
    if (!state) throw new TaskNotFoundError();
    return { row, record: recordOf(row, state), state };
  }

  async function one(owner: string, id: string): Promise<TaskPayload> {
    return (await oneWithState(owner, id)).record;
  }

  async function setResolved(owner: string, id: string, resolved: boolean) {
    const [row] = await database
      .update(botTasks)
      .set({
        resolvedAt: resolved
          ? sql`greatest(now(), (select ${channels.lastMessageAt} from ${channels} where ${channels.id} = ${botTasks.channelId}))`
          : null,
        updatedAt: sql`now()`,
      })
      .where(owned(owner, id))
      .returning({ id: botTasks.id });
    if (!row) throw new TaskNotFoundError();
    if (resolved)
      await database
        .update(workItems)
        .set({ finishedAt: sql`now()`, updatedAt: sql`now()` })
        .where(
          and(
            eq(workItems.kind, "person.question"),
            isNull(workItems.finishedAt),
            sql`${workItems.payload}->>'actorId' = ${owner}`,
            sql`${workItems.payload}->>'channelId' = (select ${botTasks.channelId} from ${botTasks} where ${botTasks.id} = ${id})`,
          ),
        );
    return one(owner, id);
  }

  async function list(owner: string): Promise<TaskPayload[]> {
    const rows = await database
      .select()
      .from(botTasks)
      .where(and(eq(botTasks.ownerUserId, owner), listedTask))
      .orderBy(desc(botTasks.createdAt), desc(botTasks.id))
      .limit(LIST_LIMIT);
    return withState(owner, rows);
  }

  return {
    /** Inserts a task row on the caller's transaction; returns null if the item already opened one. */
    async create(
      input: NewTask,
      transaction: TaskTransaction,
    ): Promise<{ id: string; channelId: string } | null> {
      const at = now();
      const [row] = await transaction
        .insert(botTasks)
        .values({ id: randomUUID(), ...input, createdAt: at, updatedAt: at })
        .onConflictDoNothing({ target: botTasks.suggestionId })
        .returning({ id: botTasks.id, channelId: botTasks.channelId });
      return row ?? null;
    },
    async byItem(
      owner: string,
      itemId: string,
    ): Promise<{ id: string; channelId: string } | null> {
      const [row] = await database
        .select({ id: botTasks.id, channelId: botTasks.channelId })
        .from(botTasks)
        .where(
          and(
            eq(botTasks.ownerUserId, owner),
            eq(botTasks.suggestionId, itemId),
          ),
        )
        .limit(1);
      return row ?? null;
    },
    list,
    get: one,
    async locate(owner: string, id: string): Promise<TaskRow | null> {
      const [row] = await database
        .select()
        .from(botTasks)
        .where(owned(owner, id))
        .limit(1);
      return row ?? null;
    },
    /** Returns the ask and turn count for retrying a failed task, or throws `TaskRefusedError`. */
    async failedTurn(
      owner: string,
      id: string,
    ): Promise<{ ask: string; turns: number }> {
      const { row, record, state } = await oneWithState(owner, id);
      const failed =
        record.status === "failed" ||
        (record.status === "resolved" && record.failure !== null);
      if (!failed)
        throw new TaskRefusedError(
          "Only a task that couldn't finish can be tried again.",
        );
      return {
        ask:
          askIn(state.turnInput) ??
          itemAsk({
            title: row.title,
            detail: row.why ?? "",
            sourceLink: row.sourceLink,
          }),
        turns: state.turns,
      };
    },
    resolve: (owner: string, id: string) => setResolved(owner, id, true),
    reopen: (owner: string, id: string) => setResolved(owner, id, false),
    /** Per-Bot counts of tasks needing input, ready for review, or failed. */
    async counts(owner: string): Promise<BotTaskCounts[]> {
      const byBot = new Map<string, BotTaskCounts>();
      for (const task of await list(owner)) {
        const field =
          task.status === "needs_input"
            ? "needsInput"
            : task.status === "ready_for_review"
              ? "ready"
              : task.status === "failed"
                ? "failed"
                : null;
        if (!field) continue;
        const counts = byBot.get(task.agentId) ?? {
          agentId: task.agentId,
          needsInput: 0,
          ready: 0,
          failed: 0,
        };
        counts[field] += 1;
        byBot.set(task.agentId, counts);
      }
      return [...byBot.values()];
    },
  };
}
