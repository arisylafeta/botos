import { randomUUID } from "node:crypto";
import {
  type ActionCard,
  type ActionCardSourceKind,
  ProposeActionCardInputSchema,
  ResolveActionCardInputSchema,
  UpdateActionCardInputSchema,
} from "@openbot/shared/action-card";
import {
  ActionCardConflictError,
  ActionCardNotFoundError,
  type ActionCardStore,
  type ActionCardStoreOptions,
  assertKindPreviewInvariant,
  assertNonEmptyId,
  assertValidActionDigest,
  assertValidAnswers,
  assertValidChoiceSelection,
  attachActionDigest,
  computeAwaySummary,
  DEFAULT_ACTION_CARD_LIST_LIMIT,
  formatAutoRef,
  MAX_ACTION_CARD_LIST_LIMIT,
  parseOrThrow,
  reopenedStateFor,
  resolutionVerb,
  sanitizePreview,
} from "../../src/action-cards/store-helpers";

/**
 * In-memory owner-scoped store with identical semantics to Postgres `createActionCardStore`,
 * for fast isolated unit tests without a database dependency.
 */
export function createInMemoryActionCardStore(
  options: ActionCardStoreOptions = {},
): ActionCardStore {
  const now = options.now ?? (() => new Date());
  const generateId = options.generateId ?? (() => `card_${randomUUID()}`);
  const requireApprovalDigestDefault = options.requireApprovalDigest ?? false;
  const cards = new Map<string, { ownerUserId: string; card: ActionCard }>();
  const sourceIndex = new Map<string, string>();
  const ownerCounters = new Map<string, number>();

  const nextAutoRef = (
    ownerUserId: string,
    sourceKind: ActionCardSourceKind,
  ): string => {
    const next = (ownerCounters.get(ownerUserId) ?? 0) + 1;
    ownerCounters.set(ownerUserId, next);
    return formatAutoRef(sourceKind, next);
  };

  const sourceKey = (
    ownerUserId: string,
    sourceKind: ActionCardSourceKind,
    sourceRef: string,
  ) => `${ownerUserId}\0${sourceKind}\0${sourceRef}`;

  return {
    requireApprovalDigest: requireApprovalDigestDefault,
    async getForOwner(ownerUserId, cardId) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const id = assertNonEmptyId(cardId, "cardId");
      const entry = cards.get(id);
      if (!entry || entry.ownerUserId !== owner) return null;
      return attachActionDigest(structuredClone(entry.card));
    },

    async findBySource(ownerUserId, sourceKind, sourceRef) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const ref = assertNonEmptyId(sourceRef, "sourceRef");
      const existingId = sourceIndex.get(sourceKey(owner, sourceKind, ref));
      if (!existingId) return null;
      const entry = cards.get(existingId);
      if (!entry || entry.ownerUserId !== owner) return null;
      return attachActionDigest(structuredClone(entry.card));
    },

    async listForOwner(ownerUserId, filters = {}) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const limit = Math.min(
        Math.max(1, filters.limit ?? DEFAULT_ACTION_CARD_LIST_LIMIT),
        MAX_ACTION_CARD_LIST_LIMIT,
      );

      const owned = [...cards.values()]
        .filter((entry) => entry.ownerUserId === owner)
        .map((entry) => entry.card);

      const summarySource =
        filters.scopeSummaryToBot && filters.botId
          ? owned.filter((card) => card.botId === filters.botId)
          : owned;
      const summary = computeAwaySummary(summarySource, now());

      const filtered = owned
        .filter((card) => {
          if (filters.status) {
            if (card.status !== filters.status) return false;
          } else if (!filters.includeResolved && card.status === "done") {
            return false;
          }
          if (filters.stopReason && card.stopReason !== filters.stopReason) {
            return false;
          }
          if (filters.botId && card.botId !== filters.botId) {
            return false;
          }
          return true;
        })
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .slice(0, limit);

      const hydrated = await Promise.all(
        filtered.map((card) => attachActionDigest(structuredClone(card))),
      );

      return { cards: hydrated, summary };
    },

    async upsertCard(rawInput) {
      const ownerUserId = assertNonEmptyId(rawInput.ownerUserId, "ownerUserId");
      const botId = assertNonEmptyId(rawInput.botId, "botId");
      const validated = parseOrThrow(
        ProposeActionCardInputSchema.safeParse(rawInput),
      );
      const iso = now().toISOString();
      const sourceRef = validated.sourceRef ?? null;
      const sanitizedPreview = sanitizePreview(validated.preview);

      const commonFields = {
        botId,
        channelId: rawInput.channelId ?? null,
        sourceKind: rawInput.sourceKind,
        sourceRef,
        ...(validated.topic ? { topic: validated.topic } : {}),
        ...(validated.stage ? { stage: validated.stage } : {}),
        status: validated.status,
        stopReason: validated.stopReason,
        kind: validated.kind,
        ...(validated.icons && validated.icons.length > 0
          ? { icons: validated.icons }
          : {}),
        headline: validated.headline,
        summary: validated.summary,
        ...(validated.recommendation
          ? { recommendation: validated.recommendation }
          : {}),
        ...(validated.verification
          ? { verification: validated.verification }
          : {}),
        rows: validated.rows,
        ...(sanitizedPreview ? { preview: sanitizedPreview } : {}),
        ctaLabel: validated.ctaLabel,
        ...(validated.safetyFloor
          ? { safetyFloor: validated.safetyFloor }
          : {}),
        ...(validated.recipientLabel
          ? { recipientLabel: validated.recipientLabel }
          : {}),
      };

      if (sourceRef) {
        const key = sourceKey(ownerUserId, rawInput.sourceKind, sourceRef);
        const existingId = sourceIndex.get(key);
        const existing = existingId ? cards.get(existingId) : undefined;
        if (existing) {
          const updated: ActionCard = {
            ...commonFields,
            id: existing.card.id,
            ref: validated.ref ?? existing.card.ref,
            createdAt: existing.card.createdAt,
            updatedAt: iso,
            resolvedAt:
              validated.status !== "done"
                ? null
                : (existing.card.resolvedAt ?? null),
            resolution:
              validated.status !== "done"
                ? null
                : (existing.card.resolution ?? null),
          };
          cards.set(updated.id, { ownerUserId, card: updated });
          return {
            card: await attachActionDigest(structuredClone(updated)),
            created: false,
          };
        }
      }

      const id = generateId();
      const createdCard: ActionCard = {
        ...commonFields,
        id,
        ref: validated.ref ?? nextAutoRef(ownerUserId, rawInput.sourceKind),
        createdAt: iso,
        updatedAt: iso,
        resolvedAt: null,
        resolution: null,
      };
      cards.set(id, { ownerUserId, card: createdCard });
      if (sourceRef) {
        sourceIndex.set(
          sourceKey(ownerUserId, rawInput.sourceKind, sourceRef),
          id,
        );
      }
      return {
        card: await attachActionDigest(structuredClone(createdCard)),
        created: true,
      };
    },

    async updateCard(ownerUserId, rawInput, scope) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const validated = parseOrThrow(
        UpdateActionCardInputSchema.safeParse(rawInput),
      );
      const entry = cards.get(validated.cardId);
      if (
        !entry ||
        entry.ownerUserId !== owner ||
        (scope &&
          (entry.card.botId !== scope.botId ||
            entry.card.sourceKind !== scope.sourceKind))
      ) {
        throw new ActionCardNotFoundError(validated.cardId);
      }

      const mergedKind = validated.kind ?? entry.card.kind;
      const mergedPreview =
        validated.preview === undefined
          ? entry.card.preview
          : validated.preview === null
            ? undefined
            : validated.preview;
      assertKindPreviewInvariant(mergedKind, mergedPreview);

      const next: ActionCard = {
        ...entry.card,
        ...(validated.status !== undefined ? { status: validated.status } : {}),
        ...(validated.status !== undefined && validated.status !== "done"
          ? { resolution: null, resolvedAt: null }
          : {}),
        ...(validated.stopReason !== undefined
          ? { stopReason: validated.stopReason }
          : {}),
        ...(validated.kind !== undefined ? { kind: validated.kind } : {}),
        ...(validated.headline !== undefined
          ? { headline: validated.headline }
          : {}),
        ...(validated.summary !== undefined
          ? { summary: validated.summary }
          : {}),
        ...(validated.rows !== undefined ? { rows: validated.rows } : {}),
        ...(validated.ctaLabel !== undefined
          ? { ctaLabel: validated.ctaLabel }
          : {}),
        updatedAt: now().toISOString(),
      };
      delete next.actionDigest;

      if (validated.topic === null) delete next.topic;
      else if (validated.topic !== undefined) next.topic = validated.topic;

      if (validated.stage === null) delete next.stage;
      else if (validated.stage !== undefined) next.stage = validated.stage;

      if (validated.icons === null) delete next.icons;
      else if (validated.icons !== undefined) next.icons = validated.icons;

      if (validated.recommendation === null) delete next.recommendation;
      else if (validated.recommendation !== undefined)
        next.recommendation = validated.recommendation;

      if (validated.verification === null) delete next.verification;
      else if (validated.verification !== undefined)
        next.verification = validated.verification;

      if (validated.preview === null) delete next.preview;
      else if (validated.preview !== undefined) {
        const sanitized = sanitizePreview(validated.preview);
        if (sanitized) next.preview = sanitized;
      }

      if (validated.safetyFloor === null) delete next.safetyFloor;
      else if (validated.safetyFloor !== undefined)
        next.safetyFloor = validated.safetyFloor;

      if (validated.recipientLabel === null) delete next.recipientLabel;
      else if (validated.recipientLabel !== undefined)
        next.recipientLabel = validated.recipientLabel;

      cards.set(next.id, { ownerUserId: owner, card: next });
      return attachActionDigest(structuredClone(next));
    },

    async resolveCard(ownerUserId, cardId, rawInput, resolveOptions) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const id = assertNonEmptyId(cardId, "cardId");
      const validated = parseOrThrow(
        ResolveActionCardInputSchema.safeParse(rawInput),
      );
      const entry = cards.get(id);
      if (!entry || entry.ownerUserId !== owner) {
        throw new ActionCardNotFoundError(id);
      }

      const iso = now().toISOString();
      if (validated.outcome === "undo") {
        const reopened = reopenedStateFor(entry.card);
        const next: ActionCard = {
          ...entry.card,
          status: reopened.status,
          stopReason: reopened.stopReason,
          resolution: null,
          resolvedAt: null,
          updatedAt: iso,
        };
        cards.set(id, { ownerUserId: owner, card: next });
        return attachActionDigest(structuredClone(next));
      }

      if (entry.card.status === "done") {
        throw new ActionCardConflictError(
          `Action card ${id} is already resolved.`,
        );
      }

      await assertValidActionDigest(
        entry.card,
        validated.outcome,
        validated.actionDigest,
        resolveOptions?.requireApprovalDigest ?? requireApprovalDigestDefault,
      );
      assertValidChoiceSelection(
        entry.card,
        validated.outcome,
        validated.choiceId,
      );
      assertValidAnswers(entry.card, validated.outcome, validated.answers);

      const hasAnswers =
        validated.answers && Object.keys(validated.answers).length > 0;
      const next: ActionCard = {
        ...entry.card,
        status: "done",
        stopReason: "done",
        resolution: {
          outcome: validated.outcome,
          verb: resolutionVerb(validated.outcome, entry.card.ctaLabel),
          ...(validated.choiceId ? { choiceId: validated.choiceId } : {}),
          ...(hasAnswers ? { answers: validated.answers } : {}),
        },
        resolvedAt: iso,
        updatedAt: iso,
      };
      cards.set(id, { ownerUserId: owner, card: next });
      return attachActionDigest(structuredClone(next));
    },

    async deleteCard(ownerUserId, cardId, scope) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const id = assertNonEmptyId(cardId, "cardId");
      const scopedBotId = scope
        ? assertNonEmptyId(scope.botId, "botId")
        : undefined;
      const entry = cards.get(id);
      if (
        !entry ||
        entry.ownerUserId !== owner ||
        (scope &&
          (entry.card.botId !== scopedBotId ||
            entry.card.sourceKind !== scope.sourceKind))
      ) {
        throw new ActionCardNotFoundError(id);
      }
      cards.delete(id);
      if (entry.card.sourceRef) {
        const key = sourceKey(
          owner,
          entry.card.sourceKind,
          entry.card.sourceRef,
        );
        if (sourceIndex.get(key) === id) {
          sourceIndex.delete(key);
        }
      }
      return {
        deleted: true,
        card: await attachActionDigest(structuredClone(entry.card)),
      };
    },
  };
}
