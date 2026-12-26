import { randomUUID } from "node:crypto";
import type {
  ActionCard,
  ResolveActionCardInput,
} from "@openbot/shared/action-card";
import {
  ACTIVE_RUN_STATUSES,
  type SessionStatus,
} from "@openbot/shared/background-agents";
import { and, eq, inArray } from "drizzle-orm";
import { PERSON_INITIATOR, recordAuditEvent } from "../../audit";
import {
  backgroundAgentRuns,
  backgroundAgentSessions,
  backgroundAgents,
} from "../../db/schema";
import type { BgAgentActor } from "../actor-types";
import type { PermissionReply } from "../drivers/types";
import { BgAgentForbiddenError } from "../errors";
import type { BudgetAndLimitsOps } from "./budget-and-limits";
import type { SessionLifecycleOps } from "./session-lifecycle";
import type { SessionQueries } from "./session-queries";
import {
  MICROS_PER_USD,
  mergeLimitsPreservingGrantPolicies,
  parseLimits,
  type RuntimeCore,
} from "./types";

const MAX_DAILY_COST_USD_CEILING = 10_000;
const BUDGET_RAISE_MIN_INCREMENT_USD = 25;

export function createActionCardHandlers(
  core: RuntimeCore,
  queries: SessionQueries,
  budget: BudgetAndLimitsOps,
  lifecycle: SessionLifecycleOps,
) {
  const { database, auditStore, now } = core;

  /**
   * Dual-ownership lookup for `action-cards/wiring.ts`:
   * - `bg-perm:<sessionId>:<requestId>` matches exclusively when `sourceKind === "background_agent"`
   *   (never `"tool"`, blocking prompt-injected Bot spoofing of Tier-2 approvals).
   * - `bg-session:<sessionId>` matches `sourceKind IN ("background_agent", "tool")` scoped to `(ownerUserId, botId)`.
   * - `action_card_id = card.id` fallback applies only to `sourceKind === "background_agent"`.
   */
  async function findSessionForActionCard(input: {
    ownerUserId: string;
    botId: string;
    cardId: string;
    sourceKind: ActionCard["sourceKind"];
    sourceRef: string | null;
  }): Promise<{
    sessionId: string;
    status: SessionStatus;
    kind: "permission" | "session";
    permissionRequestId?: string;
  } | null> {
    if (
      input.sourceKind !== "background_agent" &&
      input.sourceKind !== "tool"
    ) {
      return null;
    }

    let parsedSessionId: string | null = null;
    let kind: "permission" | "session" = "session";
    let permissionRequestId: string | undefined;

    if (
      input.sourceKind === "background_agent" &&
      input.sourceRef?.startsWith("bg-perm:")
    ) {
      const rest = input.sourceRef.slice("bg-perm:".length);
      const colonIdx = rest.indexOf(":");
      if (colonIdx > 0 && colonIdx < rest.length - 1) {
        parsedSessionId = rest.slice(0, colonIdx);
        permissionRequestId = rest.slice(colonIdx + 1);
        kind = "permission";
      }
    } else if (input.sourceRef?.startsWith("bg-session:")) {
      parsedSessionId =
        input.sourceRef.slice("bg-session:".length).trim() || null;
      kind = "session";
    }

    if (parsedSessionId) {
      const [row] = await database
        .select()
        .from(backgroundAgentSessions)
        .where(
          and(
            eq(backgroundAgentSessions.id, parsedSessionId),
            eq(backgroundAgentSessions.ownerUserId, input.ownerUserId),
            eq(backgroundAgentSessions.botId, input.botId),
          ),
        )
        .limit(1);
      if (row) {
        return {
          sessionId: row.id,
          status: row.status,
          kind,
          ...(permissionRequestId ? { permissionRequestId } : {}),
        };
      }
    }

    if (input.sourceKind !== "background_agent") {
      return null;
    }

    const [byCardId] = await database
      .select()
      .from(backgroundAgentSessions)
      .where(
        and(
          eq(backgroundAgentSessions.actionCardId, input.cardId),
          eq(backgroundAgentSessions.ownerUserId, input.ownerUserId),
          eq(backgroundAgentSessions.botId, input.botId),
        ),
      )
      .limit(1);

    if (!byCardId) return null;
    return {
      sessionId: byCardId.id,
      status: byCardId.status,
      kind: "session",
    };
  }

  async function resolveActionCard(input: {
    ownerUserId: string;
    botId: string;
    sessionId: string;
    card: ActionCard;
    resolution: ResolveActionCardInput;
    permissionRequestId?: string;
  }): Promise<void> {
    const actor: BgAgentActor = { id: input.ownerUserId, role: "user" };

    if (input.permissionRequestId) {
      if (input.card.sourceKind !== "background_agent") {
        throw new BgAgentForbiddenError(
          "Tier-2 Background Agent permissions can only be resolved from server-authored background_agent Action Cards.",
        );
      }
      const decision: PermissionReply["decision"] =
        input.resolution.outcome === "approved" ? "allow_once" : "deny";
      await lifecycle.resolvePermission({
        actor,
        sessionId: input.sessionId,
        requestId: input.permissionRequestId,
        reply: { decision },
        fromHuman: true,
        skipActionCardReconcile: true,
      });
      return;
    }

    // Always reset wakeup_count = 0 on human Action Card decision.
    await database
      .update(backgroundAgentSessions)
      .set({ wakeupCount: 0, updatedAt: now() })
      .where(
        and(
          eq(backgroundAgentSessions.id, input.sessionId),
          eq(backgroundAgentSessions.ownerUserId, input.ownerUserId),
        ),
      );

    if (input.resolution.outcome === "rejected") {
      await lifecycle
        .cancelSession({
          actor,
          sessionId: input.sessionId,
          reason: "Dismissed from Action Board.",
          fromHuman: true,
        })
        .catch(() => {});
      return;
    }

    const loaded = await queries.loadSessionAndAgent(input.sessionId);
    if (!loaded) return;

    const choiceId = input.resolution.choiceId;
    if (choiceId === "keep_partial_close") {
      await database
        .update(backgroundAgentSessions)
        .set({
          status: "completed",
          closedAt: now(),
          updatedAt: now(),
        })
        .where(eq(backgroundAgentSessions.id, input.sessionId));
      await budget.clearGoalWaitBarrierIfDone(loaded.session);
      return;
    }

    if (choiceId === "raise_budget_resume") {
      const limits = parseLimits(loaded.agent.limitsConfig);
      const currentDailySpendUsd =
        (await budget.rollingDailySpendMicros(loaded.session.ownerUserId)) /
        MICROS_PER_USD;
      const raisedDailyCapUsd = Math.min(
        MAX_DAILY_COST_USD_CEILING,
        Math.max(
          limits.maxDailyCostUsd * 2,
          limits.maxDailyCostUsd + BUDGET_RAISE_MIN_INCREMENT_USD,
          Math.ceil(currentDailySpendUsd) +
            Math.max(1, Math.ceil(limits.maxRunCostUsd)),
        ),
      );

      if (raisedDailyCapUsd > limits.maxDailyCostUsd) {
        const nextLimits = mergeLimitsPreservingGrantPolicies(
          loaded.agent.limitsConfig,
          { maxDailyCostUsd: raisedDailyCapUsd },
        );
        await database
          .update(backgroundAgents)
          .set({
            limitsConfig: nextLimits,
            updatedAt: now(),
          })
          .where(eq(backgroundAgents.id, loaded.agent.id));

        await recordAuditEvent(auditStore, {
          eventType: "bg_agent.updated",
          targetType: "background_agent",
          targetId: loaded.agent.id,
          actorUserId: input.ownerUserId,
          initiator: PERSON_INITIATOR,
          payload: {
            reason: "action_card_raise_budget_resume",
            cardId: input.card.id,
            previousMaxDailyCostUsd: limits.maxDailyCostUsd,
            nextMaxDailyCostUsd: raisedDailyCapUsd,
          },
        });
      }

      await lifecycle.startRun({
        actor,
        sessionId: input.sessionId,
        prompt:
          "Human approved raising budget and resuming this session. Continue from current progress.",
        maxBudgetUsd: limits.maxRunCostUsd,
        idempotencySalt: `budget-resume-${input.card.id}-${randomUUID().slice(0, 8)}`,
      });
      return;
    }

    const decisionNote = choiceId
      ? `Human selected option "${choiceId}" on Action Card ${input.card.ref}.`
      : `Human approved Action Card ${input.card.ref}.`;

    await budget.appendMessage({
      sessionId: input.sessionId,
      direction: "human_to_agent",
      kind: "reply",
      contentText: decisionNote,
      payload: { cardId: input.card.id, resolution: input.resolution },
      ownerUserId: input.ownerUserId,
    });

    if (loaded.session.status === "waiting_human") {
      await database
        .update(backgroundAgentSessions)
        .set({ status: "active", updatedAt: now() })
        .where(eq(backgroundAgentSessions.id, input.sessionId));

      const [activeRun] = await database
        .select()
        .from(backgroundAgentRuns)
        .where(
          and(
            eq(backgroundAgentRuns.sessionId, input.sessionId),
            inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
          ),
        )
        .limit(1);

      if (activeRun) {
        await lifecycle.steerSession({
          actor,
          sessionId: input.sessionId,
          instruction: decisionNote,
          mode: "steer",
          fromHuman: true,
        });
      } else {
        await budget.scheduleBotWakeupOrTripBreaker({
          session: { ...loaded.session, wakeupCount: 0, status: "active" },
          agent: loaded.agent,
          reason: `action_card_resolved:${input.card.id}`,
        });
      }
    }
  }

  async function steerFromActionCard(input: {
    ownerUserId: string;
    botId: string;
    sessionId: string;
    prompt: string;
  }): Promise<{ steered: boolean; replyText: string }> {
    const actor: BgAgentActor = { id: input.ownerUserId, role: "user" };
    const result = await lifecycle.steerSession({
      actor,
      sessionId: input.sessionId,
      instruction: input.prompt,
      mode: "steer",
      fromHuman: true,
    });
    return {
      steered: true,
      replyText: `Sent live steer directly to Background Agent session ${result.sessionId}.`,
    };
  }

  return {
    findSessionForActionCard,
    resolveActionCard,
    steerFromActionCard,
  };
}
