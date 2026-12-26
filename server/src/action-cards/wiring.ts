import { randomUUID } from "node:crypto";
import {
  type ActionCard,
  type ResolveActionCardInput,
  resolveCardArchetype,
} from "@openbot/shared/action-card";
import { sanitizeRunError } from "@openbot/shared/run-error";
import type { TurnRunner } from "@openbot/toolkit/turn-types";
import {
  ApprovalAlreadyAnsweredError,
  type ApprovalDecision,
  ApprovalNotFoundError,
  type ApprovalRecord,
  ApprovalRefusedError,
} from "../approvals/types";
import { PERSON_INITIATOR } from "../audit";
import type { ActionCardEventHub } from "./events";
import type {
  ActionCardResolveHook,
  ActionCardSteerDispatcher,
} from "./routes";
import {
  ActionCardConflictError,
  ActionCardNotFoundError,
  ActionCardRefusedError,
  type ActionCardStore,
} from "./store";

export type ApprovalBridge = {
  get(ownerUserId: string, approvalId: string): Promise<ApprovalRecord | null>;
  decide(
    ownerUserId: string,
    approvalId: string,
    decision: ApprovalDecision,
  ): Promise<ApprovalRecord>;
};

export type BackgroundAgentActionCardBridge = {
  findSessionForCard: (input: {
    ownerUserId: string;
    botId: string;
    cardId: string;
    sourceKind: ActionCard["sourceKind"];
    sourceRef: string | null;
  }) => Promise<{
    sessionId: string;
    status: string;
    kind: "permission" | "session";
    permissionRequestId?: string;
  } | null>;
  resolveCardAction: (input: {
    ownerUserId: string;
    botId: string;
    sessionId: string;
    card: ActionCard;
    resolution: ResolveActionCardInput;
    permissionRequestId?: string;
  }) => Promise<void>;
  steerRunningSession: (input: {
    ownerUserId: string;
    botId: string;
    sessionId: string;
    prompt: string;
  }) => Promise<{ steered: boolean; replyText: string }>;
};

export type ActionCardWiringDeps = {
  store: ActionCardStore;
  events: ActionCardEventHub;
  approvals: ApprovalBridge;
  /** Optional bridge syncing Background Agent permissions, loop resets, and live steers. */
  backgroundAgents?: BackgroundAgentActionCardBridge;
  /** Optional hook cancelling a live browser control help request when its card is dismissed. */
  computerControl?: {
    cancelHelpRequest: (input: {
      ownerUserId: string;
      botId: string;
      requestId: string;
    }) => Promise<void>;
  };
  /** Resolve the threadId to steer on for an owner + card. */
  resolveSteerThread: (
    ownerUserId: string,
    card: ActionCard,
  ) => Promise<string>;
  /** Executes a headless turn with `update_action_card` tool access and live `onText` streaming. */
  runSteerTurn: (
    input: Parameters<TurnRunner>[0],
    card: ActionCard,
  ) => Promise<{ replyText: string }>;
  generateId?: () => string;
  logError?: (
    event:
      | {
          type: "action-card-approval-sync-failed";
          approvalId: string;
          error: string;
        }
      | {
          type: "action-card-answer-forward-failed";
          cardId: string;
          error: string;
        }
      | {
          type: "action-card-computer-control-cancel-failed";
          cardId: string;
          requestId: string;
          error: string;
        },
  ) => void;
};

function outcomeFromApprovalStatus(
  status: ApprovalRecord["status"],
): "approved" | "rejected" | null {
  if (status === "approved" || status === "consumed" || status === "completed")
    return "approved";
  if (status === "denied") return "rejected";
  return null;
}

function formatResolutionAnswers(
  card: ActionCard,
  answers: Record<string, string>,
): string {
  const promptById = new Map<string, string>();
  if (card.preview?.type === "questions") {
    for (const item of card.preview.items) {
      promptById.set(item.id, item.prompt);
    }
  }
  return Object.entries(answers)
    .map(([id, value]) => {
      const label = promptById.get(id) ?? id;
      return `- ${label}: ${value}`;
    })
    .join("\n");
}

function buildAnswerDecisionNote(
  card: ActionCard,
  formattedAnswers: string,
): string {
  return [
    `Human answered Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}").`,
    "Submitted answers:",
    formattedAnswers,
    "Continue with these answers and call `update_action_card` if further updates are needed.",
  ].join("\n");
}

function buildChoiceDecisionNote(
  card: ActionCard,
  choiceId: string | undefined,
): string {
  const matchedOption =
    choiceId && card.preview?.type === "choices"
      ? card.preview.options.find((opt) => opt.id === choiceId)
      : undefined;
  const selectionLine = matchedOption
    ? `Selected option: ${matchedOption.title} (choiceId: ${matchedOption.id}${matchedOption.meta ? ` — ${matchedOption.meta}` : ""}).`
    : choiceId
      ? `Selected choiceId: ${choiceId}.`
      : "Owner confirmed the decision.";
  return [
    `Human made a decision on Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}").`,
    selectionLine,
    "Act on this choice and call `update_action_card` if further updates are needed.",
  ].join("\n");
}

function buildApprovalDecisionNote(card: ActionCard): string {
  const lines = [
    `Human approved Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}", action: "${card.ctaLabel}").`,
  ];
  if (card.preview?.type === "draft") {
    lines.push(
      `Approved ${card.preview.channel} draft to ${card.preview.to}${card.preview.subject ? ` (subject: "${card.preview.subject}")` : ""}.`,
    );
  } else if (card.preview?.type === "command") {
    lines.push(
      `Approved command: \`${card.preview.command}\`${card.preview.target ? ` on ${card.preview.target}` : ""} (impact: ${card.preview.impact}).`,
    );
  }
  lines.push(
    "Proceed with the approved action and call `update_action_card` if further updates are needed.",
  );
  return lines.join("\n");
}

function buildRejectionDecisionNote(card: ActionCard): string {
  return `Human rejected/dismissed Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}"). Do not perform the proposed action or re-propose the same card unless asked.`;
}

function buildMergeApprovedNote(card: ActionCard): string {
  const lines = [
    `Human approved merging Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}", action: "${card.ctaLabel}").`,
  ];
  if (card.preview?.type === "diff") {
    const branchPart = card.preview.baseBranch
      ? `${card.preview.branch} -> ${card.preview.baseBranch}`
      : card.preview.branch;
    const prPart = card.preview.prUrl
      ? ` (PR${card.preview.prNumber ? ` #${card.preview.prNumber}` : ""}: ${card.preview.prUrl})`
      : card.preview.prNumber
        ? ` (PR #${card.preview.prNumber})`
        : "";
    lines.push(
      `Approved branch: ${branchPart}${prPart} (${card.preview.filesChanged} file(s), +${card.preview.insertions}/-${card.preview.deletions}).`,
    );
  }
  lines.push(
    "Proceed with merging these changes and call `update_action_card` if further updates are needed.",
  );
  return lines.join("\n");
}

function buildMergeRejectedNote(card: ActionCard): string {
  const branchInfo =
    card.preview?.type === "diff"
      ? ` for branch "${card.preview.branch}"${card.preview.prUrl ? ` (${card.preview.prUrl})` : ""}`
      : "";
  return `Human rejected/requested changes on merge Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}")${branchInfo}. Do not merge yet; wait for feedback or address requested changes before re-proposing.`;
}

function buildMediaApprovedNote(card: ActionCard): string {
  const count = card.preview?.type === "media" ? card.preview.items.length : 0;
  const mediaLine =
    count > 0
      ? `Approved ${count} media item${count === 1 ? "" : "s"}.`
      : "Approved media deliverable.";
  return [
    `Human approved Action Card ${card.ref} (cardId: ${card.id}, headline: "${card.headline}", action: "${card.ctaLabel}").`,
    mediaLine,
    "Proceed with the approved media and call `update_action_card` if further updates are needed.",
  ].join("\n");
}

export function createActionCardWiring(deps: ActionCardWiringDeps) {
  const generateId = deps.generateId ?? randomUUID;
  const logError =
    deps.logError ??
    ((event) => {
      console.error(JSON.stringify(event));
    });

  async function resolveCardIdempotent(
    ownerUserId: string,
    cardId: string,
    outcome: "approved" | "rejected",
  ): Promise<ActionCard> {
    try {
      return await deps.store.resolveCard(ownerUserId, cardId, { outcome });
    } catch (error) {
      if (error instanceof ActionCardConflictError) {
        const latest = await deps.store.getForOwner(ownerUserId, cardId);
        if (
          latest &&
          latest.status === "done" &&
          latest.resolution?.outcome === outcome
        ) {
          return latest;
        }
      }
      throw error;
    }
  }

  async function reopenCardAfterForwardFailure(
    ownerUserId: string,
    cardId: string,
    error: unknown,
  ): Promise<void> {
    logError({
      type: "action-card-answer-forward-failed",
      cardId,
      error: sanitizeRunError(
        error instanceof Error ? error.message : String(error),
      ),
    });
    try {
      const reopened = await deps.store.resolveCard(ownerUserId, cardId, {
        outcome: "undo",
      });
      deps.events.publish(ownerUserId, {
        type: "card.updated",
        card: reopened,
      });
    } catch (reopenErr) {
      logError({
        type: "action-card-answer-forward-failed",
        cardId,
        error: `reopen failed: ${sanitizeRunError(
          reopenErr instanceof Error ? reopenErr.message : String(reopenErr),
        )}`,
      });
    }
  }

  function wakeBotWithNote(
    ownerUserId: string,
    card: ActionCard,
    note: string,
    options: { reopenOnFailure: boolean },
  ): void {
    void (async () => {
      const threadId = await deps.resolveSteerThread(ownerUserId, card);
      await deps.runSteerTurn(
        {
          ownerUserId,
          routineId: `action-card:${card.id}`,
          agentId: card.botId,
          threadId,
          instruction: note,
          initiator: PERSON_INITIATOR,
          userMessage: {
            id: generateId(),
            role: "user",
            content: note,
          },
          telemetry: {
            trigger: "human",
            surface: "web",
          },
        },
        card,
      );
    })().catch((error: unknown) => {
      if (options.reopenOnFailure) {
        return reopenCardAfterForwardFailure(ownerUserId, card.id, error);
      }
      logError({
        type: "action-card-answer-forward-failed",
        cardId: card.id,
        error: sanitizeRunError(
          error instanceof Error ? error.message : String(error),
        ),
      });
    });
  }

  async function reconcileCardFromApproval(
    ownerUserId: string,
    card: ActionCard,
    approval: ApprovalRecord | null,
  ): Promise<ActionCard | null> {
    if (!approval) return null;
    const outcome = outcomeFromApprovalStatus(approval.status);
    if (!outcome) return null;
    if (card.status === "done" && card.resolution?.outcome === outcome) {
      return card;
    }
    return resolveCardIdempotent(ownerUserId, card.id, outcome);
  }

  const onResolve: ActionCardResolveHook = async ({
    ownerUserId,
    card,
    resolution,
  }) => {
    if (resolution.outcome !== "undo" && card.status === "done") {
      throw new ActionCardConflictError(
        `Action card ${card.id} is already resolved.`,
      );
    }

    const formattedAnswers =
      resolution.outcome === "approved" &&
      resolution.answers &&
      Object.keys(resolution.answers).length > 0
        ? formatResolutionAnswers(card, resolution.answers)
        : null;

    if (
      deps.backgroundAgents &&
      (card.sourceKind === "background_agent" || card.sourceKind === "tool")
    ) {
      const matched = await deps.backgroundAgents.findSessionForCard({
        ownerUserId,
        botId: card.botId,
        cardId: card.id,
        sourceKind: card.sourceKind,
        sourceRef: card.sourceRef ?? null,
      });
      if (matched) {
        const isAuthoritativePermission =
          card.sourceKind === "background_agent" &&
          matched.kind === "permission" &&
          Boolean(matched.permissionRequestId);
        if (resolution.outcome === "undo" && isAuthoritativePermission) {
          throw new ActionCardConflictError(
            "Background Agent permission decisions cannot be undone once dispatched.",
          );
        }
        if (resolution.outcome !== "undo") {
          const resolvedCard = formattedAnswers
            ? await deps.store.resolveCard(ownerUserId, card.id, resolution)
            : null;
          await deps.backgroundAgents.resolveCardAction({
            ownerUserId,
            botId: card.botId,
            sessionId: matched.sessionId,
            card,
            resolution,
            ...(isAuthoritativePermission && matched.permissionRequestId
              ? { permissionRequestId: matched.permissionRequestId }
              : {}),
          });
          if (formattedAnswers && resolvedCard) {
            const decisionNote = buildAnswerDecisionNote(
              card,
              formattedAnswers,
            );
            await deps.backgroundAgents
              .steerRunningSession({
                ownerUserId,
                botId: card.botId,
                sessionId: matched.sessionId,
                prompt: decisionNote,
              })
              .catch((error: unknown) =>
                reopenCardAfterForwardFailure(ownerUserId, card.id, error),
              );
            return { card: resolvedCard };
          }
        }
        return;
      }
    }

    if (card.sourceKind !== "approval") {
      if (
        card.sourceKind === "trigger" &&
        card.sourceRef?.startsWith("computer-control:")
      ) {
        if (resolution.outcome === "rejected" && deps.computerControl) {
          const requestId =
            card.sourceRef.slice("computer-control:".length).trim() ||
            (card.preview?.type === "browser_control"
              ? card.preview.requestId
              : undefined);
          const resolvedCard = await deps.store.resolveCard(
            ownerUserId,
            card.id,
            resolution,
          );
          if (requestId) {
            try {
              await deps.computerControl.cancelHelpRequest({
                ownerUserId,
                botId: card.botId,
                requestId,
              });
            } catch (error) {
              logError({
                type: "action-card-computer-control-cancel-failed",
                cardId: card.id,
                requestId,
                error: sanitizeRunError(
                  error instanceof Error ? error.message : String(error),
                ),
              });
            }
          }
          return { card: resolvedCard };
        }
        return;
      }

      const isProactiveBgCard =
        card.sourceKind === "background_agent" &&
        Boolean(card.sourceRef?.startsWith("bg-proactive:"));
      if (card.sourceKind !== "tool" && !isProactiveBgCard) {
        return;
      }
      if (resolution.outcome === "undo") {
        return;
      }

      const archetype = resolveCardArchetype(card);

      if (resolution.outcome === "approved") {
        if (formattedAnswers) {
          const resolvedCard = await deps.store.resolveCard(
            ownerUserId,
            card.id,
            resolution,
          );
          const decisionNote = buildAnswerDecisionNote(card, formattedAnswers);
          wakeBotWithNote(ownerUserId, card, decisionNote, {
            reopenOnFailure: true,
          });
          return { card: resolvedCard };
        }
        if (archetype === "decision") {
          const resolvedCard = await deps.store.resolveCard(
            ownerUserId,
            card.id,
            resolution,
          );
          const decisionNote = buildChoiceDecisionNote(
            card,
            resolution.choiceId,
          );
          wakeBotWithNote(ownerUserId, card, decisionNote, {
            reopenOnFailure: true,
          });
          return { card: resolvedCard };
        }
        if (archetype === "approval") {
          const resolvedCard = await deps.store.resolveCard(
            ownerUserId,
            card.id,
            resolution,
          );
          const decisionNote = buildApprovalDecisionNote(card);
          wakeBotWithNote(ownerUserId, card, decisionNote, {
            reopenOnFailure: true,
          });
          return { card: resolvedCard };
        }
        if (archetype === "merge") {
          const resolvedCard = await deps.store.resolveCard(
            ownerUserId,
            card.id,
            resolution,
          );
          const decisionNote = buildMergeApprovedNote(card);
          wakeBotWithNote(ownerUserId, card, decisionNote, {
            reopenOnFailure: true,
          });
          return { card: resolvedCard };
        }
        if (archetype === "media") {
          if (card.status !== "needs_you") {
            return;
          }
          const resolvedCard = await deps.store.resolveCard(
            ownerUserId,
            card.id,
            resolution,
          );
          const decisionNote = buildMediaApprovedNote(card);
          wakeBotWithNote(ownerUserId, card, decisionNote, {
            reopenOnFailure: true,
          });
          return { card: resolvedCard };
        }
        return;
      }

      if (resolution.outcome === "rejected") {
        if (archetype === "briefing" || archetype === "media") {
          return;
        }
        const resolvedCard = await deps.store.resolveCard(
          ownerUserId,
          card.id,
          resolution,
        );
        const rejectionNote =
          archetype === "merge"
            ? buildMergeRejectedNote(card)
            : buildRejectionDecisionNote(card);
        wakeBotWithNote(ownerUserId, card, rejectionNote, {
          reopenOnFailure: false,
        });
        return { card: resolvedCard };
      }

      return;
    }

    if (resolution.outcome === "undo") {
      throw new ActionCardConflictError(
        "Approval decisions cannot be undone from the Action Board.",
      );
    }

    const approvalId = card.sourceRef;
    if (!approvalId) return;

    const currentApproval = await deps.approvals.get(ownerUserId, approvalId);
    if (!currentApproval) {
      throw new ActionCardNotFoundError(card.id);
    }

    const alreadySettled = await reconcileCardFromApproval(
      ownerUserId,
      card,
      currentApproval,
    );
    if (alreadySettled) {
      return { card: alreadySettled };
    }

    const isHandOff = currentApproval.action.policy?.behaviour === "hand_off";
    const decision: ApprovalDecision =
      resolution.outcome === "approved"
        ? isHandOff
          ? "handled"
          : "allow_once"
        : "deny";

    try {
      await deps.approvals.decide(ownerUserId, approvalId, decision);
      const settled = await resolveCardIdempotent(
        ownerUserId,
        card.id,
        resolution.outcome,
      );
      return { card: settled };
    } catch (error) {
      if (error instanceof ApprovalNotFoundError) {
        throw new ActionCardNotFoundError(card.id);
      }
      if (
        error instanceof ApprovalAlreadyAnsweredError ||
        error instanceof ApprovalRefusedError
      ) {
        const latest = await deps.approvals
          .get(ownerUserId, approvalId)
          .catch(() => null);
        const reconciled = await reconcileCardFromApproval(
          ownerUserId,
          card,
          latest,
        );
        if (reconciled) {
          return { card: reconciled };
        }
        if (error instanceof ApprovalAlreadyAnsweredError) {
          throw new ActionCardConflictError(sanitizeRunError(error.message));
        }
        throw new ActionCardRefusedError(sanitizeRunError(error.message));
      }
      throw error;
    }
  };

  const dispatchSteer: ActionCardSteerDispatcher = async ({
    ownerUserId,
    card,
    prompt,
    emitDelta,
  }) => {
    if (deps.backgroundAgents && card.sourceKind === "background_agent") {
      const matched = await deps.backgroundAgents.findSessionForCard({
        ownerUserId,
        botId: card.botId,
        cardId: card.id,
        sourceKind: card.sourceKind,
        sourceRef: card.sourceRef ?? null,
      });
      if (
        matched &&
        (matched.status === "running" || matched.status === "active")
      ) {
        const steered = await deps.backgroundAgents.steerRunningSession({
          ownerUserId,
          botId: card.botId,
          sessionId: matched.sessionId,
          prompt,
        });
        if (steered.steered) {
          emitDelta(steered.replyText);
          return { text: steered.replyText };
        }
      }
    }

    const threadId = await deps.resolveSteerThread(ownerUserId, card);
    const isQuestionsCard = resolveCardArchetype(card) === "questions";
    const steerInstruction = [
      `Action Card ${card.ref} (cardId: ${card.id}, kind: ${card.kind}, headline: "${card.headline}").`,
      ...(card.summary ? [`Current summary: ${card.summary}`] : []),
      ...(card.preview?.type === "questions"
        ? [
            "Open questions on this card:",
            ...card.preview.items.map(
              (item, index) => `${index + 1}. ${item.prompt}`,
            ),
          ]
        : []),
      `Owner instruction: ${prompt}`,
      isQuestionsCard
        ? 'Respond concisely in 1-2 short lines. If the owner answered the questions, act on their answers and either call `update_action_card` with `status: "done"` and `stopReason: "done"` or call `delete_action_card` so the answered card clears from `/board`.'
        : "Respond concisely in 1-2 short lines and call `update_action_card` with cardId if the card should be updated in place (or `delete_action_card` if obsolete).",
    ].join("\n");

    let emittedLength = 0;
    const { replyText } = await deps.runSteerTurn(
      {
        ownerUserId,
        routineId: `action-card:${card.id}`,
        agentId: card.botId,
        threadId,
        instruction: steerInstruction,
        initiator: PERSON_INITIATOR,
        userMessage: {
          id: generateId(),
          role: "user",
          content: steerInstruction,
        },
        telemetry: {
          trigger: "human",
          surface: "web",
        },
        onText: (cumulativeText) => {
          if (cumulativeText.length > emittedLength) {
            emitDelta(cumulativeText.slice(emittedLength));
            emittedLength = cumulativeText.length;
          }
        },
      },
      card,
    );

    if (replyText && replyText.length > emittedLength) {
      emitDelta(replyText.slice(emittedLength));
    }
    return { text: replyText };
  };

  /**
   * Non-blocking sync called when an approval is decided or withdrawn outside `/board`
   * so its Action Card immediately transitions to `done` and broadcasts `card.resolved`.
   */
  const syncApprovalSettled = (input: {
    ownerUserId: string;
    approvalId: string;
    status: ApprovalRecord["status"];
  }): void => {
    const outcome = outcomeFromApprovalStatus(input.status);
    if (!outcome) return;

    void (async () => {
      const card = await deps.store.findBySource(
        input.ownerUserId,
        "approval",
        input.approvalId,
      );
      if (!card) return;
      if (card.status === "done" && card.resolution?.outcome === outcome) {
        return;
      }
      const resolved = await resolveCardIdempotent(
        input.ownerUserId,
        card.id,
        outcome,
      );
      deps.events.publish(input.ownerUserId, {
        type: "card.resolved",
        card: resolved,
      });
    })().catch((error: unknown) => {
      logError({
        type: "action-card-approval-sync-failed",
        approvalId: input.approvalId,
        error: sanitizeRunError(
          error instanceof Error ? error.message : String(error),
        ),
      });
    });
  };

  return {
    onResolve,
    dispatchSteer,
    syncApprovalSettled,
  };
}
