import { sanitizeRunError } from "@openbot/shared/run-error";
import { and, eq } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  agentProfiles,
  backgroundAgentSessions,
  pluginGrants,
} from "../../db/schema";
import { currentEdition } from "../../edition";
import { BG_AGENT_PLUGIN_GRANT_KIND } from "../actor-types";
import { BgAgentConflictError, BgAgentForbiddenError } from "../errors";
import type { BudgetAndLimitsOps } from "./budget-and-limits";
import type { createSessionControlOps } from "./lifecycle-control";
import type { createSessionCreationOp } from "./lifecycle-create";
import type { createStartRunOp } from "./lifecycle-runs";
import type { SessionQueries } from "./session-queries";
import {
  type DispatchFromBotInput,
  type DispatchFromBotResult,
  deriveTitle,
  getBotGrantPolicy,
  parseLimits,
  type RuntimeCore,
} from "./types";

export function createBotDispatchOp(
  core: RuntimeCore,
  queries: SessionQueries,
  budget: BudgetAndLimitsOps,
  runOps: {
    createSession: ReturnType<typeof createSessionCreationOp>;
    startRun: ReturnType<typeof createStartRunOp>;
  },
  replyToSession: ReturnType<typeof createSessionControlOps>["replyToSession"],
) {
  const { database, auditStore, worktreeManager, now } = core;

  return async function dispatchFromBot(
    input: DispatchFromBotInput,
  ): Promise<DispatchFromBotResult> {
    const agent = await queries.loadAgentById(input.backgroundAgentId);
    if (!agent || !queries.canAccessAgent(input.actor, agent)) {
      return {
        ok: false,
        reason: "not_found",
        refusal:
          "That Background Agent was not found or is not available to you.",
      };
    }
    if (!agent.enabled || agent.status === "paused") {
      return {
        ok: false,
        reason: "paused",
        refusal: `${agent.name} is currently paused or disabled, so nothing was dispatched.`,
      };
    }

    const [grantRow] = await database
      .select({ ref: pluginGrants.ref })
      .from(pluginGrants)
      .where(
        and(
          eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
          eq(pluginGrants.ref, agent.id),
          eq(pluginGrants.agentId, input.botId),
        ),
      )
      .limit(1);
    if (!grantRow) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.dispatch_refused",
        targetType: "background_agent",
        targetId: agent.id,
        actorUserId: input.actor.id,
        payload: { botId: input.botId, reason: "grant_revoked" },
      });
      return {
        ok: false,
        reason: "grant_revoked",
        refusal: `This Bot is no longer granted access to ${agent.name}.`,
      };
    }

    if (agent.authMode === "consumer_oauth") {
      const [botProfile] = await database
        .select({
          visibility: agentProfiles.visibility,
          ownerUserId: agentProfiles.ownerUserId,
        })
        .from(agentProfiles)
        .where(eq(agentProfiles.agentId, input.botId))
        .limit(1);
      const isPublicBot = botProfile?.visibility === "public";
      const isDifferentOwner =
        currentEdition() !== "personal" &&
        (!botProfile?.ownerUserId ||
          botProfile.ownerUserId !== agent.ownerUserId);
      if (isPublicBot || isDifferentOwner) {
        await recordAuditEvent(auditStore, {
          eventType: "bg_agent.tos_refused",
          targetType: "background_agent",
          targetId: agent.id,
          actorUserId: input.actor.id,
          payload: {
            botId: input.botId,
            authMode: agent.authMode,
            reason: isPublicBot
              ? "consumer_oauth_public_bot_at_dispatch"
              : "consumer_oauth_other_owner_bot_at_dispatch",
          },
        });
        return {
          ok: false,
          reason: "tos_refused",
          refusal:
            "Consumer OAuth Background Agents can only be dispatched from private Bots owned by the same user.",
        };
      }
    }

    const grantPolicy = getBotGrantPolicy(agent.limitsConfig, input.botId);
    if (grantPolicy === "ask" && !input.humanApprovedDispatch) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.dispatch_refused",
        targetType: "background_agent",
        targetId: agent.id,
        actorUserId: input.actor.id,
        payload: {
          botId: input.botId,
          grantPolicy,
          reason: "grant_policy_ask_requires_approval",
        },
      });
      return {
        ok: false,
        reason: "approval_required",
        refusal: `${agent.name} requires explicit human approval ("Ask before dispatch") before this Bot may dispatch runs.`,
      };
    }

    const limits = parseLimits(agent.limitsConfig);
    if (input.handoffDepth > limits.maxDepth) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.dispatch_refused",
        targetType: "background_agent",
        targetId: agent.id,
        actorUserId: input.actor.id,
        payload: {
          botId: input.botId,
          depth: input.handoffDepth,
          maxDepth: limits.maxDepth,
          reason: "depth_cap",
        },
      });
      return {
        ok: false,
        reason: "depth_cap",
        refusal: `Delegation depth ${input.handoffDepth} exceeds the maximum allowed depth (${limits.maxDepth}).`,
      };
    }

    if (input.sessionId) {
      try {
        const existing = await queries.loadSessionAndAgent(input.sessionId);
        if (
          !existing ||
          existing.session.ownerUserId !== input.actor.id ||
          existing.session.botId !== input.botId
        ) {
          return {
            ok: false,
            reason: "session_not_found",
            refusal: `Session "${input.sessionId}" was not found for this Bot.`,
          };
        }

        const outcome = await replyToSession({
          actor: input.actor,
          sessionId: input.sessionId,
          message: input.message,
          inReplyTo: input.inReplyTo,
          mode: input.mode ?? "auto",
          fromHuman: false,
        });

        if (outcome.delivered === "inline") {
          return {
            ok: true,
            action: "delivered_inline",
            sessionId: outcome.sessionId,
            replyId: outcome.replyId,
            agentName: existing.agent.name,
          };
        }
        if (
          outcome.delivered === "steer" ||
          outcome.delivered === "input_reply"
        ) {
          return {
            ok: true,
            action: "steered",
            sessionId: outcome.sessionId,
            runId: outcome.runId,
            messageId: outcome.messageId,
            branch: existing.session.worktreeBranch,
            agentName: existing.agent.name,
          };
        }
        return {
          ok: true,
          action: "dispatched",
          sessionId: outcome.sessionId,
          runId: outcome.runId,
          branch: existing.session.worktreeBranch,
          agentName: existing.agent.name,
        };
      } catch (error) {
        return {
          ok: false,
          reason: "dispatch_error",
          refusal: sanitizeRunError(
            error instanceof Error ? error.message : String(error),
          ),
        };
      }
    }

    let forkExternalSessionId: string | undefined;
    let parentSessionId: string | undefined;
    if (input.forkFromSessionId) {
      const parent = await queries.loadSessionAndAgent(input.forkFromSessionId);
      if (
        !parent ||
        parent.session.ownerUserId !== input.actor.id ||
        parent.session.botId !== input.botId
      ) {
        return {
          ok: false,
          reason: "parent_session_not_found",
          refusal: `Cannot fork: session "${input.forkFromSessionId}" was not found.`,
        };
      }
      parentSessionId = parent.session.id;
      forkExternalSessionId = parent.session.externalSessionId ?? undefined;
    }

    let createdSessionId: string | null = null;
    try {
      const created = await runOps.createSession({
        actor: input.actor,
        backgroundAgentId: agent.id,
        botId: input.botId,
        originThreadId: input.originThreadId,
        originChannelId: input.originChannelId,
        originRunId: input.originRunId,
        originInitiator: input.originInitiator,
        handoffDepth: input.handoffDepth,
        parentSessionId,
        title: deriveTitle(input.message, input.title),
        workspace: input.workspace,
        callbackMode: input.callbackMode ?? "wake_bot",
      });
      createdSessionId = created.id;

      const started = await runOps.startRun({
        actor: input.actor,
        sessionId: created.id,
        prompt: input.message,
        constraints: input.constraints,
        expecting: input.expecting,
        maxBudgetUsd: input.maxBudgetUsd,
        attachments: input.attachments,
        originRunId: input.originRunId,
        maxPerOriginRun: input.maxPerOriginRun,
        forkFromExternalSessionId: forkExternalSessionId,
      });

      return {
        ok: true,
        action: "dispatched",
        sessionId: created.id,
        runId: started.run.id,
        branch: created.worktreeBranch,
        agentName: agent.name,
        ephemeralToken: started.ephemeralToken,
        runAssertion: started.runAssertion,
      };
    } catch (error) {
      if (createdSessionId) {
        await (async () => {
          const orphan = await queries.loadSessionAndAgent(createdSessionId);
          if (!orphan) return;
          let cleaned = false;
          if (
            orphan.session.workspacePath &&
            orphan.session.worktreePath &&
            orphan.session.worktreeState !== "cleaned"
          ) {
            const res = await worktreeManager
              .cleanupWorktree({
                repoRoot: orphan.session.workspacePath,
                worktreePath: orphan.session.worktreePath,
                branch: orphan.session.worktreeBranch,
                force: true,
              })
              .catch(() => ({ removed: false }));
            cleaned = res.removed;
          }
          const ts = now();
          await database
            .update(backgroundAgentSessions)
            .set({
              status: "cancelled",
              ...(cleaned ? { worktreeState: "cleaned" as const } : {}),
              closedAt: ts,
              updatedAt: ts,
            })
            .where(eq(backgroundAgentSessions.id, orphan.session.id));
          await budget.clearGoalWaitBarrierIfDone(orphan.session);
        })().catch(() => {});
      }
      return {
        ok: false,
        reason:
          error instanceof BgAgentConflictError
            ? "conflict"
            : error instanceof BgAgentForbiddenError
              ? "forbidden"
              : "validation",
        refusal: sanitizeRunError(
          error instanceof Error ? error.message : String(error),
        ),
      };
    }
  };
}
