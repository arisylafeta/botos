import { randomUUID } from "node:crypto";
import {
  type ActionCardResolution,
  ProposeActionCardInputSchema,
  ResolveActionCardInputSchema,
  UpdateActionCardInputSchema,
} from "@openbot/shared/action-card";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { actionCards } from "../db/schema/action-cards";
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
  buildActionCardInsertRow,
  buildActionCardUpdatePatch,
  buildActionCardUpsertSet,
  computeAwaySummary,
  DEFAULT_ACTION_CARD_LIST_LIMIT,
  formatAutoRef,
  MAX_ACTION_CARD_LIST_LIMIT,
  parseOrThrow,
  reopenedStateFor,
  resolutionVerb,
  rowToActionCard,
  sanitizePreview,
  type UpdateActionCardScope,
  type UpsertActionCardInput,
} from "./store-helpers";

export { createInMemoryActionCardStore } from "../../tests/helpers/in-memory-action-cards";
export * from "./store-helpers";

export function createActionCardStore(
  database: Database,
  options: ActionCardStoreOptions = {},
): ActionCardStore {
  const now = options.now ?? (() => new Date());
  const generateId = options.generateId ?? (() => `card_${randomUUID()}`);
  const requireDigestDefault = options.requireApprovalDigest ?? false;

  async function nextOwnerRef(
    ownerUserId: string,
    sourceKind: UpsertActionCardInput["sourceKind"],
  ): Promise<string> {
    const [countRow] = await database
      .select({ count: sql<number>`count(*)::int` })
      .from(actionCards)
      .where(eq(actionCards.ownerUserId, ownerUserId));
    return formatAutoRef(sourceKind, (countRow?.count ?? 0) + 1);
  }

  const scopedWhere = (
    id: string,
    owner: string,
    scope?: UpdateActionCardScope,
  ) => {
    const conds = [eq(actionCards.id, id), eq(actionCards.ownerUserId, owner)];
    if (scope) {
      conds.push(
        eq(actionCards.botId, assertNonEmptyId(scope.botId, "botId")),
        eq(actionCards.sourceKind, scope.sourceKind),
      );
    }
    return and(...conds);
  };

  return {
    requireApprovalDigest: requireDigestDefault,
    async getForOwner(ownerUserId, cardId) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const id = assertNonEmptyId(cardId, "cardId");
      const [row] = await database
        .select()
        .from(actionCards)
        .where(and(eq(actionCards.id, id), eq(actionCards.ownerUserId, owner)))
        .limit(1);
      return row ? attachActionDigest(rowToActionCard(row)) : null;
    },

    async findBySource(ownerUserId, sourceKind, sourceRef) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const ref = assertNonEmptyId(sourceRef, "sourceRef");
      const [row] = await database
        .select()
        .from(actionCards)
        .where(
          and(
            eq(actionCards.ownerUserId, owner),
            eq(actionCards.sourceKind, sourceKind),
            eq(actionCards.sourceRef, ref),
          ),
        )
        .limit(1);
      return row ? attachActionDigest(rowToActionCard(row)) : null;
    },

    async listForOwner(ownerUserId, filters = {}) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const limit = Math.min(
        Math.max(1, filters.limit ?? DEFAULT_ACTION_CARD_LIST_LIMIT),
        MAX_ACTION_CARD_LIST_LIMIT,
      );

      const conditions = [eq(actionCards.ownerUserId, owner)];
      if (filters.status)
        conditions.push(eq(actionCards.status, filters.status));
      else if (!filters.includeResolved)
        conditions.push(ne(actionCards.status, "done"));
      if (filters.stopReason)
        conditions.push(eq(actionCards.stopReason, filters.stopReason));
      if (filters.botId) conditions.push(eq(actionCards.botId, filters.botId));

      const summaryConditions = [eq(actionCards.ownerUserId, owner)];
      if (filters.scopeSummaryToBot && filters.botId) {
        summaryConditions.push(eq(actionCards.botId, filters.botId));
      }

      const [filteredRows, summaryRows] = await Promise.all([
        database
          .select()
          .from(actionCards)
          .where(and(...conditions))
          .orderBy(desc(actionCards.updatedAt))
          .limit(limit),
        database
          .select({
            status: actionCards.status,
            resolvedAt: actionCards.resolvedAt,
            updatedAt: actionCards.updatedAt,
          })
          .from(actionCards)
          .where(and(...summaryConditions)),
      ]);

      const cards = await Promise.all(
        filteredRows.map((row) => attachActionDigest(rowToActionCard(row))),
      );
      return {
        cards,
        summary: computeAwaySummary(
          summaryRows.map((row) => ({
            status: row.status,
            resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
            updatedAt: row.updatedAt.toISOString(),
          })),
          now(),
        ),
      };
    },

    async upsertCard(rawInput) {
      const ownerUserId = assertNonEmptyId(rawInput.ownerUserId, "ownerUserId");
      const botId = assertNonEmptyId(rawInput.botId, "botId");
      const validated = parseOrThrow(
        ProposeActionCardInputSchema.safeParse(rawInput),
      );
      const timestamp = now();
      const sourceRef = validated.sourceRef ?? null;
      const sanitizedPreview = sanitizePreview(validated.preview) ?? null;

      let existing: { id: string; ref: string } | undefined;
      if (sourceRef) {
        [existing] = await database
          .select({ id: actionCards.id, ref: actionCards.ref })
          .from(actionCards)
          .where(
            and(
              eq(actionCards.ownerUserId, ownerUserId),
              eq(actionCards.sourceKind, rawInput.sourceKind),
              eq(actionCards.sourceRef, sourceRef),
            ),
          )
          .limit(1);
      }

      const resolvedRef =
        validated.ref ??
        existing?.ref ??
        (await nextOwnerRef(ownerUserId, rawInput.sourceKind));
      const values = buildActionCardInsertRow({
        id: generateId(),
        ownerUserId,
        botId,
        rawInput,
        validated,
        sourceRef,
        ref: resolvedRef,
        sanitizedPreview,
        timestamp,
      });

      if (sourceRef) {
        const [upserted] = await database
          .insert(actionCards)
          .values(values)
          .onConflictDoUpdate({
            target: [
              actionCards.ownerUserId,
              actionCards.sourceKind,
              actionCards.sourceRef,
            ],
            targetWhere: sql`${actionCards.sourceRef} IS NOT NULL`,
            set: buildActionCardUpsertSet(values, validated.status, timestamp),
          })
          .returning();
        if (!upserted) throw new Error("Failed to upsert action card.");
        return {
          card: await attachActionDigest(rowToActionCard(upserted)),
          created: !existing,
        };
      }

      const [inserted] = await database
        .insert(actionCards)
        .values(values)
        .returning();
      if (!inserted) throw new Error("Failed to insert action card.");
      return {
        card: await attachActionDigest(rowToActionCard(inserted)),
        created: true,
      };
    },

    async updateCard(ownerUserId, rawInput, scope) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const validated = parseOrThrow(
        UpdateActionCardInputSchema.safeParse(rawInput),
      );
      const existing = await this.getForOwner(owner, validated.cardId);
      if (
        !existing ||
        (scope &&
          (existing.botId !== scope.botId ||
            existing.sourceKind !== scope.sourceKind))
      ) {
        throw new ActionCardNotFoundError(validated.cardId);
      }

      const mergedPreview =
        validated.preview === undefined
          ? existing.preview
          : validated.preview === null
            ? undefined
            : validated.preview;
      assertKindPreviewInvariant(
        validated.kind ?? existing.kind,
        mergedPreview,
      );

      const [updated] = await database
        .update(actionCards)
        .set(buildActionCardUpdatePatch(validated, now()))
        .where(scopedWhere(validated.cardId, owner, scope))
        .returning();
      if (!updated) throw new ActionCardNotFoundError(validated.cardId);
      return attachActionDigest(rowToActionCard(updated));
    },

    async resolveCard(ownerUserId, cardId, rawInput, resolveOptions) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const id = assertNonEmptyId(cardId, "cardId");
      const validated = parseOrThrow(
        ResolveActionCardInputSchema.safeParse(rawInput),
      );
      const existing = await this.getForOwner(owner, id);
      if (!existing) throw new ActionCardNotFoundError(id);

      const timestamp = now();
      if (validated.outcome === "undo") {
        const reopened = reopenedStateFor(existing);
        const [updated] = await database
          .update(actionCards)
          .set({
            status: reopened.status,
            stopReason: reopened.stopReason,
            resolution: null,
            resolvedAt: null,
            updatedAt: timestamp,
          })
          .where(
            and(eq(actionCards.id, id), eq(actionCards.ownerUserId, owner)),
          )
          .returning();
        if (!updated) throw new ActionCardNotFoundError(id);
        return attachActionDigest(rowToActionCard(updated));
      }

      if (existing.status === "done") {
        throw new ActionCardConflictError(
          `Action card ${id} is already resolved.`,
        );
      }

      await assertValidActionDigest(
        existing,
        validated.outcome,
        validated.actionDigest,
        resolveOptions?.requireApprovalDigest ?? requireDigestDefault,
      );
      assertValidChoiceSelection(
        existing,
        validated.outcome,
        validated.choiceId,
      );
      assertValidAnswers(existing, validated.outcome, validated.answers);

      const hasAnswers =
        validated.answers && Object.keys(validated.answers).length > 0;
      const resolution: ActionCardResolution = {
        outcome: validated.outcome,
        verb: resolutionVerb(validated.outcome, existing.ctaLabel),
        ...(validated.choiceId ? { choiceId: validated.choiceId } : {}),
        ...(hasAnswers ? { answers: validated.answers } : {}),
      };

      const [updated] = await database
        .update(actionCards)
        .set({
          status: "done",
          stopReason: "done",
          resolution,
          resolvedAt: timestamp,
          updatedAt: timestamp,
        })
        .where(
          and(
            eq(actionCards.id, id),
            eq(actionCards.ownerUserId, owner),
            ne(actionCards.status, "done"),
          ),
        )
        .returning();

      if (!updated) {
        const current = await this.getForOwner(owner, id);
        if (current?.status === "done") {
          throw new ActionCardConflictError(
            `Action card ${id} is already resolved.`,
          );
        }
        throw new ActionCardNotFoundError(id);
      }
      return attachActionDigest(rowToActionCard(updated));
    },

    async deleteCard(ownerUserId, cardId, scope) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const id = assertNonEmptyId(cardId, "cardId");
      const [deleted] = await database
        .delete(actionCards)
        .where(scopedWhere(id, owner, scope))
        .returning();
      if (!deleted) throw new ActionCardNotFoundError(id);
      return {
        deleted: true,
        card: await attachActionDigest(rowToActionCard(deleted)),
      };
    },
  };
}
