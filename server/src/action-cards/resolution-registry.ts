import {
  type ActionCard,
  type ResolveActionCardInput,
  resolveCardArchetype,
} from "@openbot/shared/action-card";
import { sanitizeRunError } from "@openbot/shared/run-error";
import {
  ApprovalAlreadyAnsweredError,
  type ApprovalDecision,
  ApprovalNotFoundError,
  type ApprovalRecord,
  ApprovalRefusedError,
} from "../approvals/types";
import type { ActionCardEventHub } from "./events";
import {
  buildAnswerDecisionNote,
  buildApprovalDecisionNote,
  buildChoiceDecisionNote,
  buildMediaApprovedNote,
  buildMergeApprovedNote,
  buildMergeRejectedNote,
  buildRejectionDecisionNote,
} from "./resolution-notes";
import type { ActionCardResolveHookResult } from "./routes";
import {
  ActionCardConflictError,
  ActionCardNotFoundError,
  ActionCardRefusedError,
  type ActionCardStore,
} from "./store";

export { formatResolutionAnswers } from "./resolution-notes";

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

export type ComputerControlBridge = {
  cancelHelpRequest: (input: {
    ownerUserId: string;
    botId: string;
    requestId: string;
  }) => Promise<void>;
};

export type ActionCardWiringLogEvent =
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
    };

export type ResolutionHandlerContext = {
  ownerUserId: string;
  card: ActionCard;
  resolution: ResolveActionCardInput;
  formattedAnswers: string | null;
  store: ActionCardStore;
  events: ActionCardEventHub;
  resolveCardIdempotent: (
    ownerUserId: string,
    cardId: string,
    outcome: "approved" | "rejected",
    options?: { actionDigest?: string; trustedServerSync?: boolean },
  ) => Promise<ActionCard>;
  wakeBotWithNote: (
    ownerUserId: string,
    card: ActionCard,
    note: string,
    options: { reopenOnFailure: boolean },
  ) => void;
  reopenCardAfterForwardFailure: (
    ownerUserId: string,
    cardId: string,
    error: unknown,
  ) => Promise<void>;
};

export type ResolutionHandlerResult =
  | { handled: false }
  | { handled: true; card?: ActionCard };

export type ResolutionHandler = {
  readonly id: string;
  /** Lower values run earlier (default 100). */
  readonly priority?: number;
  readonly matches?: (ctx: ResolutionHandlerContext) => boolean;
  readonly handle: (
    ctx: ResolutionHandlerContext,
  ) => Promise<ResolutionHandlerResult>;
};

export type ResolutionHandlerRegistry = {
  register(handler: ResolutionHandler): () => void;
  list(): readonly ResolutionHandler[];
  dispatch(
    ctx: ResolutionHandlerContext,
  ): Promise<ActionCardResolveHookResult | undefined>;
};

export function createResolutionHandlerRegistry(
  initial: readonly ResolutionHandler[] = [],
): ResolutionHandlerRegistry {
  const entries: Array<{ handler: ResolutionHandler; order: number }> = [];
  let seq = 0;

  const insert = (handler: ResolutionHandler): (() => void) => {
    const existingIdx = entries.findIndex((e) => e.handler.id === handler.id);
    if (existingIdx >= 0) entries.splice(existingIdx, 1);
    const entry = { handler, order: seq++ };
    entries.push(entry);
    entries.sort((a, b) => {
      const pa = a.handler.priority ?? 100;
      const pb = b.handler.priority ?? 100;
      return pa !== pb ? pa - pb : a.order - b.order;
    });
    return () => {
      const idx = entries.indexOf(entry);
      if (idx >= 0) entries.splice(idx, 1);
    };
  };

  for (const handler of initial) insert(handler);

  return {
    register: insert,
    list: () => entries.map((e) => e.handler),
    async dispatch(ctx) {
      for (const { handler } of [...entries]) {
        if (handler.matches && !handler.matches(ctx)) continue;
        const result = await handler.handle(ctx);
        if (result.handled) {
          return result.card ? { card: result.card } : undefined;
        }
      }
      return undefined;
    },
  };
}

export function registerResolutionHandler(
  registry: ResolutionHandlerRegistry,
  handler: ResolutionHandler,
): () => void {
  return registry.register(handler);
}

export function outcomeFromApprovalStatus(
  status: ApprovalRecord["status"],
): "approved" | "rejected" | null {
  if (status === "approved" || status === "consumed" || status === "completed")
    return "approved";
  if (status === "denied") return "rejected";
  return null;
}

export function createBackgroundAgentResolutionHandler(
  backgroundAgents: BackgroundAgentActionCardBridge,
): ResolutionHandler {
  return {
    id: "background-agent",
    priority: 10,
    matches: ({ card }) =>
      card.sourceKind === "background_agent" || card.sourceKind === "tool",
    async handle(ctx) {
      const { ownerUserId, card, resolution, formattedAnswers } = ctx;
      const matched = await backgroundAgents.findSessionForCard({
        ownerUserId,
        botId: card.botId,
        cardId: card.id,
        sourceKind: card.sourceKind,
        sourceRef: card.sourceRef ?? null,
      });
      if (!matched) return { handled: false };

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
          ? await ctx.store.resolveCard(ownerUserId, card.id, resolution)
          : null;
        await backgroundAgents.resolveCardAction({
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
          const decisionNote = buildAnswerDecisionNote(card, formattedAnswers);
          await backgroundAgents
            .steerRunningSession({
              ownerUserId,
              botId: card.botId,
              sessionId: matched.sessionId,
              prompt: decisionNote,
            })
            .catch((error: unknown) =>
              ctx.reopenCardAfterForwardFailure(ownerUserId, card.id, error),
            );
          return { handled: true, card: resolvedCard };
        }
      }
      return { handled: true };
    },
  };
}

export function createApprovalResolutionHandler(
  approvals: ApprovalBridge,
): ResolutionHandler {
  const reconcileCardFromApproval = async (
    ctx: ResolutionHandlerContext,
    approval: ApprovalRecord | null,
  ): Promise<ActionCard | null> => {
    if (!approval) return null;
    const outcome = outcomeFromApprovalStatus(approval.status);
    if (!outcome) return null;
    if (
      ctx.card.status === "done" &&
      ctx.card.resolution?.outcome === outcome
    ) {
      return ctx.card;
    }
    return ctx.resolveCardIdempotent(ctx.ownerUserId, ctx.card.id, outcome, {
      trustedServerSync: true,
    });
  };

  return {
    id: "approval",
    priority: 20,
    matches: ({ card }) => card.sourceKind === "approval",
    async handle(ctx) {
      const { ownerUserId, card, resolution } = ctx;
      if (resolution.outcome === "undo") {
        throw new ActionCardConflictError(
          "Approval decisions cannot be undone from the Action Board.",
        );
      }
      const approvalId = card.sourceRef;
      if (!approvalId) return { handled: true };

      const currentApproval = await approvals.get(ownerUserId, approvalId);
      if (!currentApproval) throw new ActionCardNotFoundError(card.id);

      const alreadySettled = await reconcileCardFromApproval(
        ctx,
        currentApproval,
      );
      if (alreadySettled) return { handled: true, card: alreadySettled };

      const isHandOff = currentApproval.action.policy?.behaviour === "hand_off";
      const decision: ApprovalDecision =
        resolution.outcome === "approved"
          ? isHandOff
            ? "handled"
            : "allow_once"
          : "deny";

      try {
        await approvals.decide(ownerUserId, approvalId, decision);
        const settled = await ctx.resolveCardIdempotent(
          ownerUserId,
          card.id,
          resolution.outcome,
          {
            ...(resolution.actionDigest
              ? { actionDigest: resolution.actionDigest }
              : {}),
            trustedServerSync: true,
          },
        );
        return { handled: true, card: settled };
      } catch (error) {
        if (error instanceof ApprovalNotFoundError) {
          throw new ActionCardNotFoundError(card.id);
        }
        if (
          error instanceof ApprovalAlreadyAnsweredError ||
          error instanceof ApprovalRefusedError
        ) {
          const latest = await approvals
            .get(ownerUserId, approvalId)
            .catch(() => null);
          const reconciled = await reconcileCardFromApproval(ctx, latest);
          if (reconciled) return { handled: true, card: reconciled };
          if (error instanceof ApprovalAlreadyAnsweredError) {
            throw new ActionCardConflictError(sanitizeRunError(error.message));
          }
          throw new ActionCardRefusedError(sanitizeRunError(error.message));
        }
        throw error;
      }
    },
  };
}

export function createComputerControlResolutionHandler(
  computerControl: ComputerControlBridge,
  logError: (event: ActionCardWiringLogEvent) => void,
): ResolutionHandler {
  return {
    id: "computer-control",
    priority: 30,
    matches: ({ card }) =>
      card.sourceKind === "trigger" &&
      Boolean(card.sourceRef?.startsWith("computer-control:")),
    async handle(ctx) {
      const { ownerUserId, card, resolution } = ctx;
      if (resolution.outcome !== "rejected") return { handled: true };
      const requestId =
        card.sourceRef?.slice("computer-control:".length).trim() ||
        (card.preview?.type === "browser_control"
          ? card.preview.requestId
          : undefined);
      const resolvedCard = await ctx.store.resolveCard(
        ownerUserId,
        card.id,
        resolution,
      );
      if (requestId) {
        try {
          await computerControl.cancelHelpRequest({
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
      return { handled: true, card: resolvedCard };
    },
  };
}

export function createInteractiveToolResolutionHandler(): ResolutionHandler {
  return {
    id: "interactive-tool",
    priority: 40,
    matches: ({ card }) =>
      card.sourceKind === "tool" ||
      (card.sourceKind === "background_agent" &&
        Boolean(card.sourceRef?.startsWith("bg-proactive:"))),
    async handle(ctx) {
      const { ownerUserId, card, resolution, formattedAnswers } = ctx;
      if (resolution.outcome === "undo") return { handled: true };

      const archetype = resolveCardArchetype(card);
      if (resolution.outcome === "approved") {
        let decisionNote: string | null = null;
        if (formattedAnswers) {
          decisionNote = buildAnswerDecisionNote(card, formattedAnswers);
        } else if (archetype === "decision") {
          decisionNote = buildChoiceDecisionNote(card, resolution.choiceId);
        } else if (archetype === "approval") {
          decisionNote = buildApprovalDecisionNote(card);
        } else if (archetype === "merge") {
          decisionNote = buildMergeApprovedNote(card);
        } else if (archetype === "media" && card.status === "needs_you") {
          decisionNote = buildMediaApprovedNote(card);
        }

        if (!decisionNote) return { handled: true };
        const resolvedCard = await ctx.store.resolveCard(
          ownerUserId,
          card.id,
          resolution,
        );
        ctx.wakeBotWithNote(ownerUserId, card, decisionNote, {
          reopenOnFailure: true,
        });
        return { handled: true, card: resolvedCard };
      }

      if (archetype === "briefing" || archetype === "media") {
        return { handled: true };
      }
      const resolvedCard = await ctx.store.resolveCard(
        ownerUserId,
        card.id,
        resolution,
      );
      const rejectionNote =
        archetype === "merge"
          ? buildMergeRejectedNote(card)
          : buildRejectionDecisionNote(card);
      ctx.wakeBotWithNote(ownerUserId, card, rejectionNote, {
        reopenOnFailure: false,
      });
      return { handled: true, card: resolvedCard };
    },
  };
}
