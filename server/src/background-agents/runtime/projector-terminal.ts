import {
  ACTION_CARD_LIMITS,
  type ActionCardPreview,
  type ActionCardPreviewDiffFile,
  SafeHttpUrlSchema,
} from "@openbot/shared/action-card";
import {
  ACTIVE_RUN_STATUSES,
  type MessageKind,
} from "@openbot/shared/background-agents";
import { redactSecrets, sanitizeRunError } from "@openbot/shared/run-error";
import { and, eq, inArray } from "drizzle-orm";
import {
  type BackgroundAgentDiffSummary,
  type BackgroundAgentRow,
  type BackgroundAgentRunRow,
  type BackgroundAgentSessionRow,
  backgroundAgentRuns,
  backgroundAgentSessions,
} from "../../db/schema";
import type { BgAgentEvent } from "../drivers/types";
import type { BudgetAndLimitsOps } from "./budget-and-limits";
import {
  clipText,
  formatUsd,
  MAX_MESSAGE_CONTENT_CHARS,
  type RecordEventInput,
  type RecordEventResult,
  type RuntimeCore,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deriveDiffPreviewFiles(
  diffSummary: BackgroundAgentDiffSummary,
): ActionCardPreviewDiffFile[] {
  if (diffSummary.files && diffSummary.files.length > 0) {
    return diffSummary.files.slice(0, 12).map((file) => ({
      path: clipText(file.path, 260) || "file",
      status: file.status,
      additions: Math.min(1_000_000, Math.max(0, Math.trunc(file.additions))),
      deletions: Math.min(1_000_000, Math.max(0, Math.trunc(file.deletions))),
    }));
  }

  const patch = diffSummary.patchPreview?.trim();
  if (!patch) return [];

  const parsed: ActionCardPreviewDiffFile[] = [];
  const seen = new Set<string>();
  let current: ActionCardPreviewDiffFile | null = null;
  let inUntracked = false;

  const flushCurrent = () => {
    if (!current || parsed.length >= 12) {
      current = null;
      return;
    }
    if (!seen.has(current.path)) {
      seen.add(current.path);
      parsed.push(current);
    }
    current = null;
  };

  for (const line of patch.split(/\r?\n/)) {
    if (line === "Untracked files:") {
      flushCurrent();
      inUntracked = true;
      continue;
    }
    if (inUntracked) {
      if (line.startsWith("+ ") && parsed.length < 12) {
        const filePath = clipText(line.slice(2), 260);
        if (filePath && !seen.has(filePath)) {
          seen.add(filePath);
          parsed.push({
            path: filePath,
            status: "added",
            additions: 0,
            deletions: 0,
          });
        }
      }
      continue;
    }
    const diffMatch = /^diff --git a\/.+ b\/(.+)$/.exec(line);
    if (diffMatch?.[1]) {
      flushCurrent();
      const filePath = clipText(diffMatch[1], 260);
      if (filePath) {
        current = {
          path: filePath,
          status: "modified",
          additions: 0,
          deletions: 0,
        };
      }
      continue;
    }
    if (!current) continue;
    if (line.startsWith("new file mode ")) current.status = "added";
    else if (line.startsWith("deleted file mode ")) current.status = "deleted";
    else if (line.startsWith("rename from ") || line.startsWith("rename to ")) {
      current.status = "renamed";
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      current.additions = Math.min(1_000_000, current.additions + 1);
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      current.deletions = Math.min(1_000_000, current.deletions + 1);
    }
  }
  flushCurrent();
  return parsed;
}

function buildMergePreview(
  session: BackgroundAgentSessionRow,
  diffSummary: BackgroundAgentDiffSummary,
): Extract<ActionCardPreview, { type: "diff" }> {
  const safePrUrl = diffSummary.prUrl
    ? SafeHttpUrlSchema.max(500).safeParse(diffSummary.prUrl)
    : null;
  const prUrl = safePrUrl?.success ? safePrUrl.data : undefined;
  const prNumMatch = prUrl?.match(/\/(?:pull|merge_requests)\/(\d+)\b/);
  const parsedPrNumber = prNumMatch?.[1]
    ? Number.parseInt(prNumMatch[1], 10)
    : undefined;
  const prNumber =
    parsedPrNumber && Number.isSafeInteger(parsedPrNumber) && parsedPrNumber > 0
      ? parsedPrNumber
      : undefined;
  const redactedPatch = diffSummary.patchPreview?.trim()
    ? clipText(redactSecrets(diffSummary.patchPreview), 4000)
    : undefined;

  return {
    type: "diff",
    branch: clipText(session.worktreeBranch?.trim() || "HEAD", 120) || "HEAD",
    ...(prUrl ? { prUrl } : {}),
    ...(prNumber ? { prNumber } : {}),
    commitCount: Math.min(10_000, Math.max(0, diffSummary.commits.length)),
    filesChanged: Math.min(10_000, Math.max(0, diffSummary.filesChanged)),
    insertions: Math.min(10_000_000, Math.max(0, diffSummary.insertions)),
    deletions: Math.min(10_000_000, Math.max(0, diffSummary.deletions)),
    files: deriveDiffPreviewFiles(diffSummary),
    ...(redactedPatch ? { patchPreview: redactedPatch } : {}),
  };
}

export function createTerminalEventHandler(
  core: RuntimeCore,
  budget: BudgetAndLimitsOps,
) {
  const { database, worktreeManager, streamBus, onThreadWorkChanged } = core;

  return async function handleTerminal(
    session: BackgroundAgentSessionRow,
    agent: BackgroundAgentRow,
    run: BackgroundAgentRunRow,
    event: Extract<BgAgentEvent, { type: "run.terminal" }>,
    input: RecordEventInput,
    timestamp: Date,
  ): Promise<RecordEventResult> {
    const sanitizedError = event.error ? sanitizeRunError(event.error) : null;
    const sanitizedSummary = event.summary
      ? redactSecrets(event.summary).slice(0, MAX_MESSAGE_CONTENT_CHARS)
      : null;

    // Atomic terminal latch guarantees simultaneous completion signals wake the Bot once.
    const [latched] = await database
      .update(backgroundAgentRuns)
      .set({
        status: event.outcome,
        resultSummary: sanitizedSummary,
        ...(event.structuredOutput !== undefined
          ? {
              resultPayload: isRecord(event.structuredOutput)
                ? event.structuredOutput
                : { value: event.structuredOutput },
            }
          : {}),
        error: sanitizedError,
        callbackNonceHash: null,
        finishedAt: timestamp,
        updatedAt: timestamp,
      })
      .where(
        and(
          eq(backgroundAgentRuns.id, run.id),
          inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      )
      .returning();

    if (!latched) return { handled: true, latched: false };

    let diffSummary = session.diffSummary ?? null;
    let nextWorktreeState = session.worktreeState;
    if (
      agent.executionLocality === "local_host" &&
      session.worktreePath &&
      session.worktreeState === "active"
    ) {
      diffSummary = await worktreeManager
        .snapshotDiff({
          worktreePath: session.worktreePath,
          baseCommit: session.worktreeBaseCommit,
          prUrl: session.diffSummary?.prUrl,
        })
        .catch(() => diffSummary);
      if (
        diffSummary &&
        (diffSummary.dirty ||
          diffSummary.filesChanged > 0 ||
          diffSummary.commits.length > 0)
      ) {
        nextWorktreeState = "retained_for_review";
      }
    }

    const msgKind: MessageKind =
      event.outcome === "completed"
        ? "completed"
        : event.outcome === "cancelled"
          ? "cancelled"
          : "failed";
    const bodyText =
      sanitizedSummary ||
      sanitizedError ||
      `Run #${run.runNumber} ${event.outcome}.`;

    await budget.appendMessage({
      sessionId: session.id,
      runId: run.id,
      direction: "agent_to_bot",
      kind: msgKind,
      externalEventId:
        input.externalEventId ?? `terminal:${run.id}:${event.outcome}`,
      contentText: bodyText,
      payload: {
        outcome: event.outcome,
        ...(event.exitCode !== undefined ? { exitCode: event.exitCode } : {}),
        ...(diffSummary ? { diffSummary } : {}),
        ...(event.structuredOutput !== undefined
          ? { structuredOutput: event.structuredOutput }
          : {}),
      },
      ownerUserId: session.ownerUserId,
    });

    const [updatedSession] = await database
      .update(backgroundAgentSessions)
      .set({
        status: event.outcome,
        pendingPermissionId: null,
        pendingQuestionId: null,
        diffSummary,
        worktreeState: nextWorktreeState,
        lastCallbackAt: timestamp,
        closedAt: timestamp,
        updatedAt: timestamp,
      })
      .where(eq(backgroundAgentSessions.id, session.id))
      .returning();

    await budget.clearGoalWaitBarrierIfDone(updatedSession ?? session);

    const recommendActionCard = Boolean(
      isRecord(event.structuredOutput) &&
        event.structuredOutput.recommendActionCard === true,
    );

    let actionCardId: string | null = null;
    if (session.callbackMode === "action_card_only" || recommendActionCard) {
      const isMergeDeliverable =
        event.outcome === "completed" &&
        Boolean(diffSummary && diffSummary.filesChanged > 0);
      const diffLine = diffSummary
        ? `Ground-truth git diff: ${diffSummary.filesChanged} file(s), +${diffSummary.insertions}/-${diffSummary.deletions}, ${diffSummary.commits.length} commit(s)`
        : "No local git diff";
      const mergePreview =
        isMergeDeliverable && diffSummary
          ? buildMergePreview(session, diffSummary)
          : undefined;

      const card = await budget.upsertBackgroundActionCard({
        session: updatedSession ?? session,
        agent,
        sourceRef: `bg-session:${session.id}`,
        kind:
          event.outcome === "failed"
            ? "error"
            : isMergeDeliverable
              ? "merge"
              : "artifact",
        status: event.outcome === "failed" ? "failed" : "ready",
        stopReason: event.outcome === "failed" ? "failed" : "review",
        headline: `${agent.name}: ${session.title}`,
        summary: bodyText,
        ctaLabel:
          event.outcome === "failed"
            ? "Acknowledge"
            : isMergeDeliverable
              ? "Merge changes"
              : "Approve & Finish",
        icons: [
          event.outcome === "failed"
            ? "error"
            : isMergeDeliverable
              ? "pr"
              : "code",
          "bot",
        ],
        ...(mergePreview ? { preview: mergePreview } : {}),
        rows: [
          {
            key: "Ground Truth",
            lead: clipText(diffLine, ACTION_CARD_LIMITS.rowLeadMax),
            tone: event.outcome === "failed" ? "danger" : "good",
            details: [
              { k: "Status", v: event.outcome },
              {
                k: "Spend",
                v: formatUsd(
                  updatedSession?.totalCostUsdMicros ??
                    session.totalCostUsdMicros,
                ),
              },
              ...(session.worktreeBranch?.trim()
                ? [
                    {
                      k: "Branch",
                      v: clipText(
                        session.worktreeBranch,
                        ACTION_CARD_LIMITS.rowDetailValueMax,
                      ),
                    },
                  ]
                : []),
            ],
            ...(diffSummary?.patchPreview?.trim()
              ? {
                  body: clipText(
                    redactSecrets(diffSummary.patchPreview),
                    ACTION_CARD_LIMITS.rowBodyMax,
                  ),
                }
              : {}),
          },
        ],
      });
      actionCardId = card?.id ?? null;
    }

    if (session.callbackMode === "wake_bot") {
      await budget.scheduleBotWakeupOrTripBreaker({
        session: updatedSession ?? session,
        agent,
        reason: `run.terminal:${event.outcome}`,
      });
    }

    streamBus.publish(session.ownerUserId, {
      type: "run.updated",
      sessionId: session.id,
      runId: run.id,
      backgroundAgentId: agent.id,
      status: event.outcome,
      costUsdMicros: latched.costUsdMicros,
      ts: timestamp.toISOString(),
    });
    budget.publishSessionUpdated(
      updatedSession ?? session,
      agent.id,
      { status: event.outcome },
      timestamp,
    );
    void onThreadWorkChanged?.(session.originThreadId).catch(() => {});

    return { handled: true, latched: true, actionCardId };
  };
}
