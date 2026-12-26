import { randomUUID } from "node:crypto";
import {
  type ActionCard,
  resolveCardArchetype,
} from "@openbot/shared/action-card";
import { sanitizeRunError } from "@openbot/shared/run-error";
import type { TurnRunner } from "@openbot/toolkit/turn-types";
import type { ApprovalRecord } from "../approvals/types";
import { PERSON_INITIATOR } from "../audit";
import type { ActionCardEventHub } from "./events";
import {
  type ActionCardWiringLogEvent,
  type ApprovalBridge,
  type BackgroundAgentActionCardBridge,
  type ComputerControlBridge,
  createApprovalResolutionHandler,
  createBackgroundAgentResolutionHandler,
  createComputerControlResolutionHandler,
  createInteractiveToolResolutionHandler,
  createResolutionHandlerRegistry,
  formatResolutionAnswers,
  outcomeFromApprovalStatus,
  type ResolutionHandler,
  type ResolutionHandlerRegistry,
  registerResolutionHandler,
} from "./resolution-registry";
import type {
  ActionCardResolveHook,
  ActionCardSteerDispatcher,
} from "./routes";
import {
  ActionCardConflictError,
  type ActionCardStore,
  assertValidActionDigest,
} from "./store";

export type {
  ActionCardWiringLogEvent,
  ApprovalBridge,
  BackgroundAgentActionCardBridge,
  ComputerControlBridge,
  ResolutionHandler,
  ResolutionHandlerContext,
  ResolutionHandlerRegistry,
  ResolutionHandlerResult,
} from "./resolution-registry";
export {
  createResolutionHandlerRegistry,
  registerResolutionHandler,
} from "./resolution-registry";

export type ActionCardWiringDeps = {
  store: ActionCardStore;
  events: ActionCardEventHub;
  approvals: ApprovalBridge;
  /** Optional bridge syncing Background Agent permissions, loop resets, and live steers. */
  backgroundAgents?: BackgroundAgentActionCardBridge;
  /** Optional hook cancelling a live browser control help request when its card is dismissed. */
  computerControl?: ComputerControlBridge;
  /** Optional additional custom resolution handlers registered on the dispatch registry. */
  resolutionHandlers?: readonly ResolutionHandler[];
  /** Optional externally owned registry to share across extensions. */
  registry?: ResolutionHandlerRegistry;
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
  logError?: (event: ActionCardWiringLogEvent) => void;
};

export function createActionCardWiring(deps: ActionCardWiringDeps) {
  const generateId = deps.generateId ?? randomUUID;
  const logError =
    deps.logError ??
    ((event) => {
      console.error(JSON.stringify(event));
    });

  const registry = deps.registry ?? createResolutionHandlerRegistry();
  if (deps.backgroundAgents) {
    registerResolutionHandler(
      registry,
      createBackgroundAgentResolutionHandler(deps.backgroundAgents),
    );
  }
  registerResolutionHandler(
    registry,
    createApprovalResolutionHandler(deps.approvals),
  );
  if (deps.computerControl) {
    registerResolutionHandler(
      registry,
      createComputerControlResolutionHandler(deps.computerControl, logError),
    );
  }
  registerResolutionHandler(registry, createInteractiveToolResolutionHandler());
  for (const custom of deps.resolutionHandlers ?? []) {
    registerResolutionHandler(registry, custom);
  }

  async function resolveCardIdempotent(
    ownerUserId: string,
    cardId: string,
    outcome: "approved" | "rejected",
    options?: { actionDigest?: string; trustedServerSync?: boolean },
  ): Promise<ActionCard> {
    try {
      return await deps.store.resolveCard(
        ownerUserId,
        cardId,
        {
          outcome,
          ...(options?.actionDigest
            ? { actionDigest: options.actionDigest }
            : {}),
        },
        options?.trustedServerSync
          ? { requireApprovalDigest: false }
          : undefined,
      );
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
    if (resolution.outcome !== "undo") {
      await assertValidActionDigest(
        card,
        resolution.outcome,
        resolution.actionDigest,
        Boolean(deps.store.requireApprovalDigest),
      );
    }

    const formattedAnswers =
      resolution.outcome === "approved" &&
      resolution.answers &&
      Object.keys(resolution.answers).length > 0
        ? formatResolutionAnswers(card, resolution.answers)
        : null;

    return registry.dispatch({
      ownerUserId,
      card,
      resolution,
      formattedAnswers,
      store: deps.store,
      events: deps.events,
      resolveCardIdempotent,
      wakeBotWithNote,
      reopenCardAfterForwardFailure,
    });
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
        { trustedServerSync: true },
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
    registerResolutionHandler: (handler: ResolutionHandler) =>
      registerResolutionHandler(registry, handler),
  };
}
