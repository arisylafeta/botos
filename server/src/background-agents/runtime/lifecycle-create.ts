import { randomUUID } from "node:crypto";
import type {
  CallbackMode,
  PermissionMode,
} from "@openbot/shared/background-agents";
import { PERSON_INITIATOR } from "../../audit";
import {
  type BackgroundAgentSessionRow,
  backgroundAgentSessions,
} from "../../db/schema";
import {
  BgAgentConflictError,
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentValidationError,
} from "../errors";
import type { BudgetAndLimitsOps } from "./budget-and-limits";
import { type SessionQueries, toSessionSummaryDto } from "./session-queries";
import {
  assertLocalHostSubprocessAllowed,
  type BgSessionSummaryDto,
  type CreateSessionInput,
  deriveTitle,
  parseLimits,
  type RuntimeCore,
} from "./types";

export function createSessionCreationOp(
  core: RuntimeCore,
  queries: SessionQueries,
  budget: BudgetAndLimitsOps,
) {
  const { database, worktreeManager, onThreadWorkChanged } = core;

  return async function createSession(
    input: CreateSessionInput,
  ): Promise<BgSessionSummaryDto> {
    const agent = await queries.loadAgentById(input.backgroundAgentId);
    if (!agent || !queries.canAccessAgent(input.actor, agent)) {
      throw new BgAgentNotFoundError("Background agent not found.");
    }
    if (!agent.enabled || agent.status === "paused") {
      throw new BgAgentConflictError(
        `Background agent "${agent.name}" is currently paused or disabled.`,
      );
    }

    assertLocalHostSubprocessAllowed(agent.driver, agent.executionLocality, {
      allowLocalHostSubprocess: core.isLocalHostAllowed(),
      actionLabel: "Local host Background Agent sessions",
    });

    const limits = parseLimits(agent.limitsConfig);
    const depth = input.handoffDepth ?? 1;
    if (depth > limits.maxDepth) {
      throw new BgAgentConflictError(
        `Handoff depth ${depth} exceeds maxDepth ${limits.maxDepth} for "${agent.name}".`,
      );
    }

    if (
      input.permissionMode === "full_auto_sandbox" &&
      agent.executionLocality !== "sandbox"
    ) {
      throw new BgAgentForbiddenError(
        'permissionMode "full_auto_sandbox" is only permitted for sandbox executionLocality.',
      );
    }

    const configuredPermissionMode =
      agent.remoteConfig?.permissionMode === "full_auto_sandbox" &&
      agent.executionLocality !== "sandbox"
        ? undefined
        : agent.remoteConfig?.permissionMode;

    const sessionId = `bgs_${randomUUID()}`;
    const permissionMode: PermissionMode =
      input.permissionMode ??
      configuredPermissionMode ??
      (agent.executionLocality === "sandbox"
        ? "full_auto_sandbox"
        : "worktree_auto");
    const callbackMode: CallbackMode = input.callbackMode ?? "wake_bot";

    let workspacePath: string | null = null;
    let worktreePath: string | null = null;
    let worktreeBranch: string | null = null;
    let worktreeBaseCommit: string | null = null;
    let worktreeState: BackgroundAgentSessionRow["worktreeState"] = "none";

    if (agent.executionLocality === "local_host") {
      workspacePath = worktreeManager.resolveConfinedWorkspace(
        input.workspace,
        agent.commandConfig,
      );
    } else if (input.workspace !== undefined) {
      const trimmed = input.workspace.trim();
      if (trimmed.includes("\0")) {
        throw new BgAgentValidationError(
          "Workspace path contains an illegal NUL byte.",
        );
      }
      workspacePath = trimmed || null;
    }

    const wantsWorktree =
      agent.executionLocality === "local_host" &&
      workspacePath !== null &&
      agent.commandConfig?.worktreeEnabled !== false &&
      agent.capabilities?.gitWorktree !== false;

    if (wantsWorktree && workspacePath) {
      if (await worktreeManager.isGitRepo(workspacePath)) {
        const provisioned = await worktreeManager.createWorktree({
          repoDir: workspacePath,
          agentSlug: agent.slug,
          sessionId,
          allowedWorkspaces: agent.commandConfig?.allowedWorkspaces,
        });
        workspacePath = provisioned.repoRoot;
        worktreePath = provisioned.worktreePath;
        worktreeBranch = provisioned.branch;
        worktreeBaseCommit = provisioned.baseCommit;
        worktreeState = "active";
      }
    }

    const botGoalId =
      input.botGoalId ??
      (await budget.getActiveGoalId(input.actor.id, input.botId));

    const [created] = await database
      .insert(backgroundAgentSessions)
      .values({
        id: sessionId,
        backgroundAgentId: agent.id,
        ownerUserId: input.actor.id,
        botId: input.botId,
        originChannelId: input.originChannelId ?? null,
        originThreadId: input.originThreadId,
        originRunId: input.originRunId ?? null,
        originInitiator: input.originInitiator ?? PERSON_INITIATOR,
        handoffDepth: depth,
        parentSessionId: input.parentSessionId ?? null,
        workspacePath,
        worktreePath,
        worktreeBranch,
        worktreeBaseCommit,
        worktreeState,
        title: deriveTitle(input.title),
        status: "active",
        callbackMode,
        permissionMode,
        botGoalId,
        ...(input.metadata ? { metadata: input.metadata } : {}),
      })
      .returning();

    if (!created) {
      throw new Error("Failed to create background agent session.");
    }

    await budget.autoBindDefaultBotIfUnset(agent, input.botId);

    if (botGoalId) {
      await budget.syncGoalWaitBarrierOnSessionOpen({
        ownerUserId: input.actor.id,
        botId: input.botId,
        sessionId: created.id,
        agentName: agent.name,
      });
    }

    budget.publishSessionUpdated(created, agent.id, {
      wakeupCount: created.wakeupCount,
    });
    void onThreadWorkChanged?.(created.originThreadId).catch(() => {});

    const botName = await queries.resolveBotName(created.botId);
    return toSessionSummaryDto(created, agent, { botName });
  };
}
