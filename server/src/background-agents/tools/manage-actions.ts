import {
  ApprovalRefusedError,
  currentApprovalContext,
} from "../../approvals/types";
import type { BackgroundAgentDiffSummary } from "../../db/schema";
import { markUntrusted } from "../../untrusted-content";
import { MICROS_PER_USD } from "../runtime/constants";
import { isExternalSessionTitle } from "./prompt";
import {
  CANCEL_BACKGROUND_AGENT_TOOL,
  CancelBackgroundAgentSchema,
  CheckBackgroundAgentSchema,
  type CreateBackgroundAgentToolsOptions,
} from "./schemas";

export type ManageActionsContext = Pick<
  CreateBackgroundAgentToolsOptions,
  "runtime" | "actor" | "botId" | "approvalGate"
>;

const failJson = (error: string) => JSON.stringify({ ok: false, error });
const microsToUsd = (micros: number) =>
  Number((micros / MICROS_PER_USD).toFixed(6));

function formatUntrustedDiffSummary(
  diff: BackgroundAgentDiffSummary,
  sourceLabel: string,
  includePatchPreview: boolean,
) {
  return {
    filesChanged: diff.filesChanged,
    insertions: diff.insertions,
    deletions: diff.deletions,
    dirty: diff.dirty,
    commits: diff.commits.map((c) => markUntrusted(c, sourceLabel)),
    ...(includePatchPreview && diff.patchPreview
      ? { patchPreview: markUntrusted(diff.patchPreview, sourceLabel) }
      : {}),
    ...(diff.prUrl ? { prUrl: diff.prUrl } : {}),
  };
}

export async function executeCheckAction(
  ctx: ManageActionsContext,
  rawArgs: unknown,
): Promise<string> {
  const { runtime, actor, botId } = ctx;
  const parsed = CheckBackgroundAgentSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return failJson(
      parsed.error.issues[0]?.message ??
        "Invalid check_background_agent arguments.",
    );
  }
  const { session_id, tail_messages, include_diff_stats } = parsed.data;

  if (!session_id) {
    const sessions = await runtime.listSessions(actor, {
      botId,
      ownerOnly: true,
      limit: 20,
    });
    return JSON.stringify({
      ok: true,
      sessions: sessions.map((s) => {
        const sourceLabel = `background agent ${s.agentName}`;
        return {
          sessionId: s.id,
          agent: s.agentName,
          title: isExternalSessionTitle(s)
            ? markUntrusted(s.title, sourceLabel)
            : s.title,
          status: s.status,
          branch: s.worktreeBranch,
          spendUsd: microsToUsd(s.totalCostUsdMicros),
          wakeupCount: s.wakeupCount,
          pendingQuestionId: s.pendingQuestionId,
          pendingPermissionId: s.pendingPermissionId,
          ...(include_diff_stats && s.diffSummary
            ? {
                diffSummary: formatUntrustedDiffSummary(
                  s.diffSummary,
                  sourceLabel,
                  false,
                ),
              }
            : {}),
          updatedAt: s.updatedAt,
        };
      }),
    });
  }

  try {
    const detail = await runtime.getSessionDetail(actor, session_id, {
      tailMessages: tail_messages,
    });
    if (
      detail.session.botId !== botId ||
      detail.session.ownerUserId !== actor.id
    ) {
      return failJson(`Session "${session_id}" does not belong to this Bot.`);
    }

    const sourceLabel = `background agent ${detail.session.agentName}`;
    const diffSummary =
      include_diff_stats && detail.session.diffSummary
        ? formatUntrustedDiffSummary(
            detail.session.diffSummary,
            sourceLabel,
            true,
          )
        : null;

    return JSON.stringify({
      ok: true,
      session: {
        sessionId: detail.session.id,
        agent: detail.session.agentName,
        title: isExternalSessionTitle(detail.session)
          ? markUntrusted(detail.session.title, sourceLabel)
          : detail.session.title,
        status: detail.session.status,
        branch: detail.session.worktreeBranch,
        spendUsd: microsToUsd(detail.session.totalCostUsdMicros),
        wakeupCount: detail.session.wakeupCount,
        pendingQuestionId: detail.session.pendingQuestionId,
        pendingPermissionId: detail.session.pendingPermissionId,
        ...(include_diff_stats ? { diffSummary } : {}),
      },
      runs: detail.runs.map((r) => ({
        runId: r.id,
        runNumber: r.runNumber,
        status: r.status,
        costUsd: microsToUsd(r.costUsdMicros),
        resultSummary: r.resultSummary
          ? markUntrusted(r.resultSummary, sourceLabel)
          : null,
        error: r.error ? markUntrusted(r.error, sourceLabel) : null,
      })),
      messages: detail.messages.map((m) => ({
        id: m.id,
        seq: m.seq,
        direction: m.direction,
        kind: m.kind,
        content:
          m.direction !== "bot_to_agent" && m.direction !== "human_to_agent"
            ? markUntrusted(m.contentText, sourceLabel)
            : m.contentText,
        createdAt: m.createdAt,
      })),
    });
  } catch (error) {
    return failJson(
      error instanceof Error
        ? error.message
        : "Failed to read Background Agent session.",
    );
  }
}

export async function executeCancelAction(
  ctx: ManageActionsContext,
  rawArgs: unknown,
): Promise<string> {
  const { runtime, actor, botId, approvalGate } = ctx;
  const parsed = CancelBackgroundAgentSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return failJson(
      parsed.error.issues[0]?.message ??
        "Invalid cancel_background_agent arguments.",
    );
  }
  const args = parsed.data;

  if (approvalGate) {
    try {
      const approval = await approvalGate({
        actorId: actor.id,
        botId,
        toolRef: `bg_agent/${CANCEL_BACKGROUND_AGENT_TOOL}`,
        effect: "write",
        scope: args.session_id,
        args,
        target: { sessionId: args.session_id },
        continuation: currentApprovalContext(),
      });
      if (approval && "replay" in approval) {
        return typeof approval.replay === "string"
          ? approval.replay
          : JSON.stringify(approval.replay);
      }
    } catch (error) {
      if (error instanceof ApprovalRefusedError) {
        return failJson(`Cancel refused by approval policy: ${error.message}`);
      }
      throw error;
    }
  }

  try {
    const detail = await runtime.getSessionDetail(actor, args.session_id, {
      tailMessages: 1,
    });
    if (
      detail.session.botId !== botId ||
      detail.session.ownerUserId !== actor.id
    ) {
      return failJson(
        `Session "${args.session_id}" does not belong to this Bot.`,
      );
    }

    const cancelled = await runtime.cancelSession({
      actor,
      sessionId: args.session_id,
      reason: args.reason,
      cleanupWorktree: args.cleanup_worktree,
      fromHuman: false,
    });
    return JSON.stringify({ ok: true, ...cancelled });
  } catch (error) {
    return failJson(
      error instanceof Error
        ? error.message
        : "Failed to cancel Background Agent session.",
    );
  }
}
