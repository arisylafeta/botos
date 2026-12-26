import {
  ACTIVE_RUN_STATUSES,
  driverRunsHostSubprocess,
} from "@openbot/shared/background-agents";
import { sanitizeRunError } from "@openbot/shared/run-error";
import type { TurnRunner } from "@openbot/toolkit/turn-types";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { ThreadBusyError } from "../../agents/handoff-delivery";
import { RunAlreadyActiveError } from "../../chat/store";
import {
  type BackgroundAgentRow,
  type BackgroundAgentRunRow,
  backgroundAgentRuns,
} from "../../db/schema";
import type { WorkItem, WorkQueue } from "../../work/queue";
import type { BackgroundAgentRuntime } from "../runtime";

const nonEmptyId = z.string().min(1);
const baseRunFields = { sessionId: nonEmptyId, runId: nonEmptyId };

export const PermissionReplySchema = z.object({
  decision: z.enum([
    "allow_once",
    "allow_session",
    "allow_always",
    "deny",
    "cancel",
  ]),
  optionId: z.string().optional(),
  note: z.string().optional(),
});

export const ControlWorkPayloadSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("steer"),
    ...baseRunFields,
    instruction: z.string(),
    mode: z.enum(["auto", "steer", "follow_up"]),
  }),
  z.object({
    op: z.literal("permission_reply"),
    ...baseRunFields,
    requestId: nonEmptyId,
    reply: PermissionReplySchema,
  }),
  z.object({
    op: z.literal("input_reply"),
    ...baseRunFields,
    requestId: nonEmptyId,
    answer: z.string(),
  }),
  z.object({
    op: z.literal("cancel"),
    ...baseRunFields,
    reason: z.string().optional(),
  }),
]);

export const CallbackWorkPayloadSchema = z.object({
  sessionId: nonEmptyId,
  busyRetries: z.number().int().min(0).optional(),
});

export const DispatchWorkPayloadSchema = z.object({
  ...baseRunFields,
  encryptedCallbackToken: nonEmptyId,
  forkFromExternalSessionId: z.string().optional(),
});

export const WatchWorkPayloadSchema = z.object({
  ...baseRunFields,
  externalSessionId: nonEmptyId,
  externalRunId: nonEmptyId,
});

export const CONTROL_MAX_ATTEMPTS = 5;
export const CALLBACK_MAX_ATTEMPTS = 3;
export const DISPATCH_MAX_ATTEMPTS = 3;
export const WATCH_MAX_ATTEMPTS = 20;

const MAX_CONCURRENT_DB_OPS = 4;
const ACTIVE_RUN_STATUS_SET: ReadonlySet<string> = new Set(ACTIVE_RUN_STATUSES);

export type RunnerConfig = {
  controlLeaseMs: number;
  controlConcurrency: number;
  callbackLeaseMs: number;
  callbackConcurrency: number;
  callbackBusyFirstMs: number;
  callbackBusyMaxMs: number;
  dispatchLeaseMs: number;
  dispatchConcurrency: number;
  watchLeaseMs: number;
  watchRenewMs: number;
  watchCursorCheckpointMs: number;
  watchConcurrency: number;
  desktopStaleHeartbeatMs: number;
  worktreeGcTtlMs: number;
};

export type BackgroundAgentRunnersDeps = {
  runtime: BackgroundAgentRuntime;
  queue: WorkQueue;
  owner: string;
  /** Runs the woken Bot turn (wired to `createChatTurnRunner` in `server/src/index.ts`). */
  runBotCallbackTurn: TurnRunner;
  /** Optional config overrides for fast deterministic testing. */
  options?: Partial<RunnerConfig>;
};

export type WatchEntry = { controller: AbortController; crashed: boolean };
export type RunnerState = { stopped: boolean; crashed: boolean };

export type RunnerContext = {
  runtime: BackgroundAgentRuntime;
  queue: WorkQueue;
  owner: string;
  runBotCallbackTurn: TurnRunner;
  config: RunnerConfig;
  activeWatches: Map<string, WatchEntry>;
  state: RunnerState;
  withDbSlot: <T>(fn: () => Promise<T>) => Promise<T>;
};

export function resolveRunnerConfig(
  opts: Partial<RunnerConfig> = {},
): RunnerConfig {
  return {
    controlLeaseMs: opts.controlLeaseMs ?? 30_000,
    controlConcurrency: opts.controlConcurrency ?? 32,
    callbackLeaseMs: opts.callbackLeaseMs ?? 120_000,
    callbackConcurrency: opts.callbackConcurrency ?? 16,
    callbackBusyFirstMs: opts.callbackBusyFirstMs ?? 5_000,
    callbackBusyMaxMs: opts.callbackBusyMaxMs ?? 60_000,
    dispatchLeaseMs: opts.dispatchLeaseMs ?? 60_000,
    dispatchConcurrency: opts.dispatchConcurrency ?? 16,
    watchLeaseMs: opts.watchLeaseMs ?? 45_000,
    watchRenewMs: opts.watchRenewMs ?? 15_000,
    watchCursorCheckpointMs: opts.watchCursorCheckpointMs ?? 5_000,
    watchConcurrency: opts.watchConcurrency ?? 100,
    desktopStaleHeartbeatMs: opts.desktopStaleHeartbeatMs ?? 3 * 60_000,
    worktreeGcTtlMs: opts.worktreeGcTtlMs ?? 7 * 24 * 60 * 60_000,
  };
}

/** Bounds concurrent DB housekeeping queries across active runners and watch streams. */
export function createDbSlotLimiter(): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiters: Array<() => void> = [];
  return async function withDbSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= MAX_CONCURRENT_DB_OPS) {
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
    }
    active += 1;
    try {
      return await fn();
    } finally {
      active -= 1;
      waiters.shift()?.();
    }
  };
}

export function isActiveRunStatus(status: string): boolean {
  return ACTIVE_RUN_STATUS_SET.has(status);
}

export function isHostSubprocessBlocked(
  runtime: BackgroundAgentRuntime,
  agent: Pick<BackgroundAgentRow, "driver" | "executionLocality">,
): boolean {
  return (
    !runtime.isLocalHostSubprocessAllowed() &&
    driverRunsHostSubprocess(agent.driver, agent.executionLocality)
  );
}

export function isBusyThreadError(error: unknown): boolean {
  return (
    error instanceof RunAlreadyActiveError ||
    error instanceof ThreadBusyError ||
    (error instanceof Error &&
      (error.name === "RunAlreadyActiveError" ||
        error.name === "ThreadBusyError"))
  );
}

export function safeErrorReason(error: unknown): string {
  return sanitizeRunError(
    error instanceof Error ? error.message : String(error),
  );
}

export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const max = Math.max(1, Math.min(limit, items.length));
  let nextIdx = 0;
  await Promise.all(
    Array.from({ length: max }, async () => {
      while (nextIdx < items.length) {
        const item = items[nextIdx++];
        if (item !== undefined) await worker(item);
      }
    }),
  );
}

export async function loadRunById(
  runtime: BackgroundAgentRuntime,
  runId: string,
): Promise<BackgroundAgentRunRow | undefined> {
  const [run] = await runtime.database
    .select()
    .from(backgroundAgentRuns)
    .where(eq(backgroundAgentRuns.id, runId))
    .limit(1);
  return run;
}

export function loadSessionAgentAndRun(
  ctx: RunnerContext,
  sessionId: string,
  runId: string,
) {
  return ctx.withDbSlot(async () => ({
    loaded: await ctx.runtime.loadSessionAndAgent(sessionId),
    run: await loadRunById(ctx.runtime, runId),
  }));
}

export function finishSlotted(
  ctx: RunnerContext,
  kind: string,
  key: string,
): Promise<boolean> {
  return ctx.withDbSlot(() =>
    ctx.queue.finish({ kind, key, owner: ctx.owner }),
  );
}

export function releaseSlotted(
  ctx: RunnerContext,
  kind: string,
  key: string,
  opts: {
    delayMs: number;
    reason: string;
    uncounted?: boolean;
    payload?: Record<string, unknown>;
  },
): Promise<boolean> {
  return ctx.withDbSlot(() =>
    ctx.queue.release({ kind, key, owner: ctx.owner, ...opts }),
  );
}

export function startLeaseHeartbeat(
  ctx: RunnerContext,
  kind: string,
  key: string,
  leaseMs: number,
): ReturnType<typeof setInterval> {
  return setInterval(
    () => {
      void ctx
        .withDbSlot(() =>
          ctx.queue.renew({ kind, key, owner: ctx.owner, leaseMs }),
        )
        .catch(() => {});
    },
    Math.max(1_000, Math.floor(leaseMs / 3)),
  );
}

export async function sweepQueueKind(
  ctx: RunnerContext,
  params: {
    kind: string;
    leaseMs: number;
    concurrency: number;
    maxAttempts: number;
    limit?: number;
  },
  handler: (ctx: RunnerContext, item: WorkItem) => Promise<void>,
): Promise<number> {
  const claimed = await ctx.queue.claim({
    kind: params.kind,
    owner: ctx.owner,
    leaseMs: params.leaseMs,
    limit: params.limit ?? params.concurrency,
    maxAttempts: params.maxAttempts,
  });
  await runWithConcurrency(claimed, params.concurrency, (item) =>
    handler(ctx, item),
  );
  return claimed.length;
}
