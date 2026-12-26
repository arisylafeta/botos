/**
 * Opens and runs started proactive tasks in dedicated conversations via the shared work queue.
 */
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { AgentActor } from "../../agents/profile-types";
import type { ChannelCreatePort } from "../../automation/channel-port";
import type { Database } from "../../db/client";
import { proactiveSuggestions } from "../../db/schema";
import type { WorkQueue } from "../../work/queue";
import type { TaskService } from "../contracts";
import { PROACTIVE_TASK_KIND, TASK_RUNS } from "./state";
import {
  itemAsk,
  TaskRefusedError,
  type TaskStore,
  type TaskTransaction,
  whyOf,
} from "./store";
import type { TaskScope, TaskTurn } from "./turn";

const TASK_LEASE_MS = 3 * 60_000;
const TASK_RETRY_MS = 10_000;

/** Check-in item started by the person. */
export type StartedItem = Parameters<TaskService["startFromItem"]>[0]["item"];

/** Deterministic execution id for one run attempt of a task turn. */
export function taskExecutionId(input: {
  taskId: string;
  workKey: string;
  attempt: number;
  again?: boolean | undefined;
}): string {
  const { taskId, workKey, attempt, again } = input;
  return again || attempt > 1
    ? `task-${taskId}-${createHash("sha256").update(`${workKey}:${attempt}`).digest("hex").slice(0, 16)}`
    : `task-${taskId}`;
}

const turnSchema = z.object({
  ownerUserId: z.string().min(1),
  taskId: z.string().min(1).optional(),
  suggestionId: z.string().min(1).optional(),
  text: z.string().min(1).optional(),
  again: z.boolean().optional(),
  runs: z.number().int().positive().optional(),
});

class ItemAlreadyOpened extends Error {
  constructor() {
    super("This item already opened a task.");
    this.name = "ItemAlreadyOpened";
  }
}

export type TaskRunner = ReturnType<typeof createTaskRunner>;

export function createTaskRunner(deps: {
  database: Pick<Database, "transaction" | "select">;
  store: TaskStore;
  channels: ChannelCreatePort<TaskTransaction>;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  queue: WorkQueue;
  owner: string;
  scopeFor(
    ownerUserId: string,
    channelId: string,
    agentId: string,
  ): Promise<TaskScope | null>;
  runTask: TaskTurn;
  retryMs?: number;
}) {
  const retryMs = deps.retryMs ?? TASK_RETRY_MS;

  async function open(
    ownerUserId: string,
    item: StartedItem,
  ): Promise<{ id: string; channelId: string }> {
    const found = await deps.store.byItem(ownerUserId, item.id);
    if (found) return found;
    const actor = await deps.actorFor(ownerUserId);
    try {
      return await deps.database.transaction(async (transaction) => {
        const channel = await deps.channels.create(
          actor,
          [item.agentId],
          transaction,
        );
        const task = await deps.store.create(
          {
            ownerUserId,
            agentId: item.agentId,
            channelId: channel.id,
            title: item.title,
            why: whyOf(item.detail),
            origin: "check_in",
            suggestionId: item.id,
            sourceApp: item.sourceApp,
            sourceLink: item.sourceLink,
          },
          transaction,
        );
        if (!task) throw new ItemAlreadyOpened();
        return task;
      });
    } catch (error) {
      if (!(error instanceof ItemAlreadyOpened)) throw error;
      const winner = await deps.store.byItem(ownerUserId, item.id);
      if (!winner) throw error;
      return winner;
    }
  }

  async function queueTurn(
    ownerUserId: string,
    taskId: string,
    key: string,
    text: string,
    again?: true,
  ) {
    const queued = await deps.queue.offer({
      kind: PROACTIVE_TASK_KIND,
      key,
      payload: {
        ownerUserId,
        taskId,
        text,
        ...(again ? { again } : {}),
        runs: TASK_RUNS,
      },
    });
    startSoon();
    return queued;
  }

  async function startFromItem({
    ownerUserId,
    item,
  }: Parameters<TaskService["startFromItem"]>[0]) {
    const task = await open(ownerUserId, item);
    await queueTurn(ownerUserId, task.id, item.id, itemAsk(item));
    return task;
  }

  async function runTurn(
    payload: Record<string, unknown>,
    signal: AbortSignal,
    attempt: number,
    workKey: string,
  ) {
    const work = turnSchema.parse(payload);
    if (attempt > 1 && work.runs === undefined)
      throw new TaskRefusedError(
        "This turn failed before it could be tried again.",
      );
    if (!work.taskId) {
      const [item] = work.suggestionId
        ? await deps.database
            .select()
            .from(proactiveSuggestions)
            .where(
              and(
                eq(proactiveSuggestions.ownerUserId, work.ownerUserId),
                eq(proactiveSuggestions.id, work.suggestionId),
              ),
            )
            .limit(1)
        : [];
      if (!item) throw new TaskRefusedError("This task has nothing to start.");
      const task = await open(work.ownerUserId, item);
      await queueTurn(
        work.ownerUserId,
        task.id,
        `task:${task.id}`,
        itemAsk(item),
      );
      return;
    }
    const task = await deps.store.locate(work.ownerUserId, work.taskId);
    const scope = task
      ? await deps.scopeFor(work.ownerUserId, task.channelId, task.agentId)
      : null;
    if (!task || !scope)
      throw new TaskRefusedError(
        "This Bot or its conversation is no longer available to you.",
      );
    await deps.runTask(scope, {
      runId: taskExecutionId({
        taskId: task.id,
        workKey,
        attempt,
        again: work.again,
      }),
      askId: taskExecutionId({
        taskId: task.id,
        workKey,
        attempt: 1,
        again: work.again,
      }),
      text:
        work.text ??
        itemAsk({
          title: task.title,
          detail: task.why ?? "",
          sourceLink: task.sourceLink,
        }),
      signal,
      final: attempt >= TASK_RUNS,
      attempt,
    });
  }

  async function drainTask(): Promise<boolean> {
    const owner = `${deps.owner}:${randomUUID()}`;
    const [item] = await deps.queue.claim({
      kind: PROACTIVE_TASK_KIND,
      owner,
      leaseMs: TASK_LEASE_MS,
      limit: 1,
      maxAttempts: TASK_RUNS,
    });
    if (!item) return false;
    const held = { kind: PROACTIVE_TASK_KIND, key: item.key, owner };
    const controller = new AbortController();
    const renew = setInterval(() => {
      void deps.queue.renew({ ...held, leaseMs: TASK_LEASE_MS }).then(
        (kept) => {
          if (!kept) controller.abort();
        },
        () => controller.abort(),
      );
    }, TASK_LEASE_MS / 3);
    renew.unref?.();
    try {
      await runTurn(item.payload, controller.signal, item.attempts, item.key);
      await deps.queue.finish(held);
    } catch (error) {
      const released = await deps.queue.release({
        ...held,
        delayMs: retryMs,
        reason: error instanceof Error ? error.message : String(error),
      });
      if (released && item.attempts < TASK_RUNS)
        track(sleep(retryMs).then(startSoon));
      throw error;
    } finally {
      clearInterval(renew);
    }
    return true;
  }

  const kicked = new Set<Promise<unknown>>();
  function track(work: Promise<unknown>) {
    const tracked = work.finally(() => kicked.delete(tracked));
    kicked.add(tracked);
  }
  function startSoon() {
    track(
      drainTask()
        .then((ran) => {
          if (ran) startSoon();
        })
        .catch((error: unknown) => {
          console.error(
            JSON.stringify({
              type: "task-turn-error",
              error: error instanceof Error ? error.name : "UnknownError",
              timestamp: new Date().toISOString(),
            }),
          );
        }),
    );
  }

  const service: TaskService = {
    startFromItem,
    counts: (ownerUserId) => deps.store.counts(ownerUserId),
  };

  return {
    ...service,
    async again(ownerUserId: string, taskId: string): Promise<void> {
      const { ask, turns } = await deps.store.failedTurn(ownerUserId, taskId);
      const queued = await queueTurn(
        ownerUserId,
        taskId,
        `task:${taskId}:again:${turns}`,
        ask,
        true,
      );
      if (queued !== "queued")
        throw new TaskRefusedError("This task is already being tried again.");
    },
    async idle() {
      while (kicked.size > 0) await Promise.allSettled([...kicked]);
    },
    async sweep() {
      if (await drainTask()) startSoon();
    },
  };
}
