import { createHash, randomUUID } from "node:crypto";
import { ACTIVE_RUN_STATUSES } from "@openbot/shared/background-agents";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  backgroundRunAssertionTtlMs,
  hashCallbackToken,
} from "../../agents/callback-token";
import { recordAuditEvent } from "../../audit";
import { encryptSecret } from "../../credentials";
import {
  backgroundAgentMessages,
  backgroundAgentRuns,
  backgroundAgentSessions,
} from "../../db/schema";
import { BgAgentConflictError } from "../errors";
import type { BudgetAndLimitsOps } from "./budget-and-limits";
import type { DriverContextOps } from "./driver-context";
import {
  type SessionQueries,
  toRunDto,
  toSessionSummaryDto,
} from "./session-queries";
import {
  assertLocalHostSubprocessAllowed,
  BG_AGENT_DISPATCH_KIND,
  type BgRunDto,
  type BgSessionSummaryDto,
  type DispatchWorkPayload,
  MAX_MESSAGE_CONTENT_CHARS,
  MICROS_PER_USD,
  mintEphemeralCallbackToken,
  parseLimits,
  type RuntimeCore,
  type StartRunInput,
} from "./types";

export function createStartRunOp(
  core: RuntimeCore,
  queries: SessionQueries,
  budget: BudgetAndLimitsOps,
  driverCtx: DriverContextOps,
) {
  const {
    database,
    queue,
    encryptionKey,
    auditStore,
    streamBus,
    onThreadWorkChanged,
    now,
    withLocalAgentTxQueue,
    trackConnectionId,
  } = core;

  return async function startRun(input: StartRunInput): Promise<{
    run: BgRunDto;
    session: BgSessionSummaryDto;
    ephemeralToken: string;
    runAssertion: string;
    deduplicated: boolean;
  }> {
    const { session, agent } = await queries.requireSessionForActor(
      input.actor,
      input.sessionId,
    );

    if (
      !agent.enabled ||
      agent.deletedAt !== null ||
      agent.status === "paused"
    ) {
      throw new BgAgentConflictError(
        `Background agent "${agent.name}" is paused or disabled.`,
      );
    }

    assertLocalHostSubprocessAllowed(agent.driver, agent.executionLocality, {
      allowLocalHostSubprocess: core.isLocalHostAllowed(),
      actionLabel: "Local host Background Agent runs",
    });
    trackConnectionId(agent.id);

    const limits = parseLimits(agent.limitsConfig);
    if (session.handoffDepth > limits.maxDepth) {
      throw new BgAgentConflictError(
        `Handoff depth ${session.handoffDepth} exceeds maxDepth ${limits.maxDepth}.`,
      );
    }

    const dailySpend = await budget.rollingDailySpendMicros(
      session.ownerUserId,
    );
    if (dailySpend >= Math.round(limits.maxDailyCostUsd * MICROS_PER_USD)) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.budget_breaker_tripped",
        targetType: "background_agent",
        targetId: agent.id,
        actorUserId: session.ownerUserId,
        payload: {
          sessionId: session.id,
          dailyCostMicros: dailySpend,
          maxDailyCostUsd: limits.maxDailyCostUsd,
          reason: "daily_budget_exceeded_before_dispatch",
        },
      });
      throw new BgAgentConflictError(
        `Daily Background Agent spend limit ($${limits.maxDailyCostUsd}) reached.`,
      );
    }

    const maxRunMicros = Math.round(limits.maxRunCostUsd * MICROS_PER_USD);
    const requestedMicros =
      input.maxBudgetUsd !== undefined
        ? Math.round(input.maxBudgetUsd * MICROS_PER_USD)
        : maxRunMicros;
    const budgetLimitUsdMicros = Math.min(requestedMicros, maxRunMicros);

    const envelope = {
      prompt: input.prompt,
      ...(input.constraints ? { constraints: input.constraints } : {}),
      ...(input.expecting ? { expecting: input.expecting } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.attachments ? { attachments: input.attachments } : {}),
    };

    const idempotencyKey = createHash("sha256")
      .update(
        JSON.stringify([
          input.actor.id,
          input.originRunId ?? session.originRunId ?? "",
          session.id,
          agent.id,
          envelope,
          input.idempotencySalt ?? "",
        ]),
      )
      .digest("hex");

    const ephemeralToken = mintEphemeralCallbackToken();
    const callbackNonceHash = hashCallbackToken(ephemeralToken);
    const encryptedCallbackToken = await encryptSecret(
      encryptionKey,
      ephemeralToken,
    );
    const timeoutMs = limits.defaultTimeoutSec * 1_000;
    const currentNow = now();
    const timeoutAt = new Date(currentNow.getTime() + timeoutMs);
    const callbackExpiresAt = new Date(
      currentNow.getTime() + backgroundRunAssertionTtlMs(timeoutMs),
    );

    const txResult = await withLocalAgentTxQueue(agent.id, () =>
      database.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`bg_agent_conc:${agent.id}`}))`,
        );

        const [existingByKey] = await tx
          .select()
          .from(backgroundAgentRuns)
          .where(
            and(
              eq(backgroundAgentRuns.ownerUserId, session.ownerUserId),
              eq(backgroundAgentRuns.idempotencyKey, idempotencyKey),
            ),
          )
          .limit(1);
        if (existingByKey) return { run: existingByKey, deduplicated: true };

        const [activeCountRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(backgroundAgentRuns)
          .where(
            and(
              eq(backgroundAgentRuns.backgroundAgentId, agent.id),
              inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
            ),
          );
        if ((activeCountRow?.count ?? 0) >= limits.maxConcurrentRuns) {
          throw new BgAgentConflictError(
            `Background agent "${agent.name}" is already at its concurrency limit (${limits.maxConcurrentRuns} active runs).`,
          );
        }

        const [maxRunRow] = await tx
          .select({
            maxNum: sql<number>`coalesce(max(${backgroundAgentRuns.runNumber}), 0)::int`,
          })
          .from(backgroundAgentRuns)
          .where(eq(backgroundAgentRuns.sessionId, session.id));

        const nextRunNumber = (maxRunRow?.maxNum ?? 0) + 1;
        const [insertedRun] = await tx
          .insert(backgroundAgentRuns)
          .values({
            id: `bgr_${randomUUID()}`,
            sessionId: session.id,
            backgroundAgentId: agent.id,
            ownerUserId: session.ownerUserId,
            botId: session.botId,
            runNumber: nextRunNumber,
            idempotencyKey,
            status: "queued",
            inputEnvelope: envelope,
            budgetLimitUsdMicros,
            callbackNonceHash,
            callbackExpiresAt,
            timeoutAt,
          })
          .returning();
        if (!insertedRun) {
          throw new Error("Failed to insert background agent run.");
        }

        await tx.insert(backgroundAgentMessages).values({
          id: `bgm_${randomUUID()}`,
          sessionId: session.id,
          runId: insertedRun.id,
          direction: "bot_to_agent",
          kind: "dispatch",
          contentText: input.prompt.slice(0, MAX_MESSAGE_CONTENT_CHARS),
          payload: {
            runNumber: nextRunNumber,
            ...(input.constraints ? { constraints: input.constraints } : {}),
            ...(input.expecting ? { expecting: input.expecting } : {}),
          },
        });

        await tx
          .update(backgroundAgentSessions)
          .set({ status: "active", closedAt: null, updatedAt: currentNow })
          .where(eq(backgroundAgentSessions.id, session.id));

        return { run: insertedRun, deduplicated: false };
      }),
    );

    await budget.autoBindDefaultBotIfUnset(agent, session.botId);

    if (!txResult.deduplicated) {
      const dispatchKey = input.originRunId
        ? `disp:${input.originRunId}:${txResult.run.id}`
        : `disp:${txResult.run.id}`;
      const offerOutcome = await queue.offer({
        kind: BG_AGENT_DISPATCH_KIND,
        key: dispatchKey,
        payload: {
          sessionId: session.id,
          runId: txResult.run.id,
          encryptedCallbackToken,
          ...(input.forkFromExternalSessionId
            ? { forkFromExternalSessionId: input.forkFromExternalSessionId }
            : {}),
        } satisfies DispatchWorkPayload,
        ...(input.originRunId && input.maxPerOriginRun !== undefined
          ? {
              atMost: {
                keyPrefix: `disp:${input.originRunId}:`,
                max: input.maxPerOriginRun,
              },
            }
          : {}),
      });

      if (offerOutcome === "refused") {
        await database
          .update(backgroundAgentRuns)
          .set({
            status: "cancelled",
            callbackNonceHash: null,
            error: "Per-turn Background Agent fan-out cap reached.",
            finishedAt: now(),
            updatedAt: now(),
          })
          .where(eq(backgroundAgentRuns.id, txResult.run.id));

        await recordAuditEvent(auditStore, {
          eventType: "bg_agent.dispatch_refused",
          targetType: "background_agent",
          targetId: agent.id,
          actorUserId: session.ownerUserId,
          payload: {
            sessionId: session.id,
            botId: session.botId,
            reason: "fan_out_cap",
            maxPerOriginRun: input.maxPerOriginRun,
          },
        });
        throw new BgAgentConflictError(
          `This turn has already dispatched the maximum of ${input.maxPerOriginRun} Background Agents.`,
        );
      }

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.dispatched",
        targetType: "background_agent_run",
        targetId: txResult.run.id,
        actorUserId: session.ownerUserId,
        initiator: session.originInitiator,
        payload: {
          sessionId: session.id,
          backgroundAgentId: agent.id,
          botId: session.botId,
          runNumber: txResult.run.runNumber,
          depth: session.handoffDepth,
        },
      });
    }

    const callbacks = driverCtx.buildCallbacksForRun({
      sessionId: session.id,
      runId: txResult.run.id,
      backgroundAgentId: agent.id,
      botId: session.botId,
      actorId: session.ownerUserId,
      threadId: session.originThreadId,
      depth: session.handoffDepth,
      originInitiator: session.originInitiator,
      ephemeralToken,
      timeoutMs,
    });

    streamBus.publish(session.ownerUserId, {
      type: "run.updated",
      sessionId: session.id,
      runId: txResult.run.id,
      backgroundAgentId: agent.id,
      status: txResult.run.status,
      ts: now().toISOString(),
    });
    void onThreadWorkChanged?.(session.originThreadId).catch(() => {});

    const botName = await queries.resolveBotName(session.botId);
    return {
      run: toRunDto(txResult.run),
      session: toSessionSummaryDto(session, agent, {
        botName,
        latestRun: txResult.run,
      }),
      ephemeralToken,
      runAssertion: callbacks.runAssertion,
      deduplicated: txResult.deduplicated,
    };
  };
}
