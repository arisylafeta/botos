import { randomUUID } from "node:crypto";
import {
  type ActionCard,
  type ActionCardResolution,
  type ActionCardSourceKind,
  type ActionCardStatus,
  type ActionCardStopReason,
  type AwaySummaryCounts,
  type ProposeActionCardInput,
  ProposeActionCardInputSchema,
  type ResolveActionCardInput,
  ResolveActionCardInputSchema,
  type UpdateActionCardInput,
  UpdateActionCardInputSchema,
} from "@openbot/shared/action-card";
import { redactSecrets } from "@openbot/shared/run-error";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { type ActionCardRow, actionCards } from "../db/schema/action-cards";

export const DEFAULT_ACTION_CARD_LIST_LIMIT = 100;
export const MAX_ACTION_CARD_LIST_LIMIT = 200;

export class ActionCardNotFoundError extends Error {
  constructor(cardId: string) {
    super(`Action card ${cardId} was not found.`);
    this.name = "ActionCardNotFoundError";
  }
}

export class ActionCardValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionCardValidationError";
  }
}

export class ActionCardConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionCardConflictError";
  }
}

export class ActionCardRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionCardRefusedError";
  }
}

export type UpdateActionCardScope = {
  botId: string;
  sourceKind: ActionCardSourceKind;
};

export type ActionCardListFilters = {
  status?: ActionCardStatus;
  stopReason?: ActionCardStopReason;
  botId?: string;
  scopeSummaryToBot?: boolean;
  includeResolved?: boolean;
  limit?: number;
};

export type ActionCardListResult = {
  cards: ActionCard[];
  summary: AwaySummaryCounts;
};

export type UpsertActionCardInput = ProposeActionCardInput & {
  ownerUserId: string;
  botId: string;
  channelId?: string | null;
  sourceKind: ActionCardSourceKind;
};

export type UpsertActionCardResult = {
  card: ActionCard;
  created: boolean;
};

export type ActionCardStore = {
  getForOwner(ownerUserId: string, cardId: string): Promise<ActionCard | null>;
  findBySource(
    ownerUserId: string,
    sourceKind: ActionCardSourceKind,
    sourceRef: string,
  ): Promise<ActionCard | null>;
  listForOwner(
    ownerUserId: string,
    filters?: ActionCardListFilters,
  ): Promise<ActionCardListResult>;
  upsertCard(input: UpsertActionCardInput): Promise<UpsertActionCardResult>;
  updateCard(
    ownerUserId: string,
    input: UpdateActionCardInput,
    scope?: UpdateActionCardScope,
  ): Promise<ActionCard>;
  resolveCard(
    ownerUserId: string,
    cardId: string,
    input: ResolveActionCardInput,
  ): Promise<ActionCard>;
  deleteCard(
    ownerUserId: string,
    cardId: string,
    scope?: UpdateActionCardScope,
  ): Promise<{ deleted: true; card: ActionCard }>;
};

function startOfUtcDay(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

export function computeAwaySummary(
  rows: ReadonlyArray<Pick<ActionCard, "status" | "resolvedAt" | "updatedAt">>,
  now = new Date(),
): AwaySummaryCounts {
  const dayStartMs = startOfUtcDay(now).getTime();
  const counts: AwaySummaryCounts = {
    needsYou: 0,
    ready: 0,
    failed: 0,
    working: 0,
    doneToday: 0,
  };

  for (const row of rows) {
    switch (row.status) {
      case "needs_you":
        counts.needsYou += 1;
        break;
      case "ready":
        counts.ready += 1;
        break;
      case "failed":
        counts.failed += 1;
        break;
      case "working":
        counts.working += 1;
        break;
      case "done": {
        const ts = Date.parse(row.resolvedAt ?? row.updatedAt);
        if (Number.isFinite(ts) && ts >= dayStartMs) {
          counts.doneToday += 1;
        }
        break;
      }
    }
  }

  return counts;
}

function resolutionVerb(
  outcome: "approved" | "rejected",
  ctaLabel: string,
): string {
  if (outcome === "rejected") return "Dismissed";
  const cleaned = ctaLabel.replace(/^slide to\s+/i, "").trim();
  if (!cleaned) return "Approved";
  return `${cleaned.charAt(0).toUpperCase()}${cleaned.slice(1)}`;
}

function reopenedStateFor(card: Pick<ActionCard, "kind" | "sourceKind">): {
  status: ActionCardStatus;
  stopReason: ActionCardStopReason;
} {
  if (card.kind === "error" || card.sourceKind === "failed_run") {
    return { status: "failed", stopReason: "failed" };
  }
  if (card.kind === "browser_control") {
    return { status: "needs_you", stopReason: "blocked" };
  }
  if (card.sourceKind === "background_agent") {
    if (
      card.kind === "artifact" ||
      card.kind === "briefing" ||
      card.kind === "media"
    ) {
      return { status: "ready", stopReason: "review" };
    }
    return { status: "needs_you", stopReason: "decision" };
  }
  if (card.sourceKind === "routine") {
    return { status: "ready", stopReason: "review" };
  }
  return { status: "needs_you", stopReason: "decision" };
}

function formatAutoRef(
  sourceKind: ActionCardSourceKind,
  sequenceNumber: number,
): string {
  const prefixBySource: Record<ActionCardSourceKind, string> = {
    tool: "ACT",
    routine: "RTN",
    approval: "APR",
    failed_run: "RUN",
    trigger: "TRG",
    background_agent: "BGA",
  };
  const prefix = prefixBySource[sourceKind];
  return `${prefix}-${String(sequenceNumber).padStart(3, "0")}`;
}

function rowToActionCard(row: ActionCardRow): ActionCard {
  return {
    id: row.id,
    botId: row.botId,
    channelId: row.channelId ?? null,
    sourceKind: row.sourceKind,
    sourceRef: row.sourceRef ?? null,
    ref: row.ref,
    ...(row.topic ? { topic: row.topic } : {}),
    ...(row.stage ? { stage: row.stage } : {}),
    status: row.status,
    stopReason: row.stopReason,
    kind: row.kind,
    ...(row.icons && row.icons.length > 0 ? { icons: row.icons } : {}),
    headline: row.headline,
    summary: row.summary,
    ...(row.recommendation ? { recommendation: row.recommendation } : {}),
    ...(row.verification ? { verification: row.verification } : {}),
    rows: Array.isArray(row.rows) ? row.rows : [],
    ...(row.preview ? { preview: row.preview } : {}),
    ctaLabel: row.ctaLabel,
    ...(row.safetyFloor ? { safetyFloor: row.safetyFloor } : {}),
    ...(row.recipientLabel ? { recipientLabel: row.recipientLabel } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    resolution: row.resolution ?? null,
  };
}

function assertNonEmptyId(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ActionCardValidationError(`${label} is required.`);
  }
  return trimmed;
}

function parseOrThrow<T>(
  parsed:
    | { success: true; data: T }
    | {
        success: false;
        error: { issues: Array<{ path: PropertyKey[]; message: string }> };
      },
): T {
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const path =
    issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
  throw new ActionCardValidationError(
    `${path}${issue?.message ?? "Invalid action card input."}`,
  );
}

function assertKindPreviewInvariant(
  kind: ActionCard["kind"],
  preview: ActionCard["preview"] | null | undefined,
): void {
  if (
    (kind === "choice" || kind === "decision") &&
    preview?.type !== "choices"
  ) {
    throw new ActionCardValidationError(
      'preview: Decision/choice cards require preview.type === "choices" with 2–4 options.',
    );
  }
  if (kind === "questions" && preview?.type !== "questions") {
    throw new ActionCardValidationError(
      'preview: Questions cards require preview.type === "questions" with 1–4 items.',
    );
  }
  if (
    kind === "approval" &&
    preview?.type !== "draft" &&
    preview?.type !== "command"
  ) {
    throw new ActionCardValidationError(
      'preview: Approval cards require preview.type === "draft" or "command".',
    );
  }
  if (kind === "merge" && preview?.type !== "diff") {
    throw new ActionCardValidationError(
      'preview: Merge cards require preview.type === "diff".',
    );
  }
  if (kind === "media" && preview?.type !== "media") {
    throw new ActionCardValidationError(
      'preview: Media cards require preview.type === "media" with 1–4 items.',
    );
  }
  if (kind === "browser_control" && preview?.type !== "browser_control") {
    throw new ActionCardValidationError(
      'preview: Browser control cards require preview.type === "browser_control".',
    );
  }
}

function assertValidChoiceSelection(
  card: Pick<ActionCard, "kind" | "preview">,
  outcome: "approved" | "rejected",
  choiceId?: string,
): void {
  if (outcome !== "approved") return;
  const isChoiceCard = card.kind === "choice" || card.kind === "decision";
  if (card.preview?.type === "choices") {
    const validIds = new Set(card.preview.options.map((opt) => opt.id));
    if (isChoiceCard && !choiceId) {
      throw new ActionCardValidationError(
        "choiceId: A choiceId matching one of the card options is required to approve a choice card.",
      );
    }
    if (choiceId && !validIds.has(choiceId)) {
      throw new ActionCardValidationError(
        `choiceId: "${choiceId}" is not a valid option for this card.`,
      );
    }
  } else if (isChoiceCard) {
    throw new ActionCardValidationError(
      'Choice card is missing preview.type === "choices" options.',
    );
  }
}

function assertValidAnswers(
  card: Pick<ActionCard, "kind" | "preview">,
  outcome: "approved" | "rejected",
  answers?: Record<string, string>,
): void {
  if (outcome !== "approved") return;
  if (!answers || Object.keys(answers).length === 0) return;

  if (card.preview?.type !== "questions") {
    throw new ActionCardValidationError(
      'answers: Answers can only be submitted for cards with preview.type === "questions".',
    );
  }
  const validIds = new Set(card.preview.items.map((item) => item.id));
  for (const key of Object.keys(answers)) {
    if (!validIds.has(key)) {
      throw new ActionCardValidationError(
        `answers: "${key}" is not a valid question id for this card.`,
      );
    }
  }
}

function sanitizePreview(
  preview: ActionCard["preview"] | null | undefined,
): ActionCard["preview"] | null | undefined {
  if (!preview) return preview;
  if (preview.type === "command") {
    return {
      ...preview,
      command: redactSecrets(preview.command),
      ...(preview.target !== undefined
        ? { target: redactSecrets(preview.target) }
        : {}),
      impact: redactSecrets(preview.impact),
    };
  }
  if (preview.type === "diff" && preview.patchPreview !== undefined) {
    return {
      ...preview,
      patchPreview: redactSecrets(preview.patchPreview).slice(0, 4000),
    };
  }
  if (preview.type === "browser_control") {
    return {
      ...preview,
      reason: redactSecrets(preview.reason).slice(0, 300),
    };
  }
  return preview;
}

export function createActionCardStore(
  database: Database,
  options: { now?: () => Date; generateId?: () => string } = {},
): ActionCardStore {
  const now = options.now ?? (() => new Date());
  const generateId = options.generateId ?? (() => `card_${randomUUID()}`);

  return {
    async getForOwner(ownerUserId, cardId) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const id = assertNonEmptyId(cardId, "cardId");
      const [row] = await database
        .select()
        .from(actionCards)
        .where(and(eq(actionCards.id, id), eq(actionCards.ownerUserId, owner)))
        .limit(1);
      return row ? rowToActionCard(row) : null;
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
      return row ? rowToActionCard(row) : null;
    },

    async listForOwner(ownerUserId, filters = {}) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const limit = Math.min(
        Math.max(1, filters.limit ?? DEFAULT_ACTION_CARD_LIST_LIMIT),
        MAX_ACTION_CARD_LIST_LIMIT,
      );

      const conditions = [eq(actionCards.ownerUserId, owner)];
      if (filters.status) {
        conditions.push(eq(actionCards.status, filters.status));
      } else if (!filters.includeResolved) {
        conditions.push(ne(actionCards.status, "done"));
      }
      if (filters.stopReason) {
        conditions.push(eq(actionCards.stopReason, filters.stopReason));
      }
      if (filters.botId) {
        conditions.push(eq(actionCards.botId, filters.botId));
      }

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

      return {
        cards: filteredRows.map(rowToActionCard),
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

      if (sourceRef) {
        const [existing] = await database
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

        let resolvedRef = validated.ref ?? existing?.ref;
        if (!resolvedRef) {
          const [countRow] = await database
            .select({ count: sql<number>`count(*)::int` })
            .from(actionCards)
            .where(eq(actionCards.ownerUserId, ownerUserId));
          resolvedRef = formatAutoRef(
            rawInput.sourceKind,
            (countRow?.count ?? 0) + 1,
          );
        }

        const [upserted] = await database
          .insert(actionCards)
          .values({
            id: generateId(),
            ownerUserId,
            botId,
            channelId: rawInput.channelId ?? null,
            sourceKind: rawInput.sourceKind,
            sourceRef,
            ref: resolvedRef,
            topic: validated.topic ?? null,
            stage: validated.stage ?? null,
            status: validated.status,
            stopReason: validated.stopReason,
            kind: validated.kind,
            icons: validated.icons ?? null,
            headline: validated.headline,
            summary: validated.summary,
            recommendation: validated.recommendation ?? null,
            verification: validated.verification ?? null,
            rows: validated.rows,
            preview: sanitizedPreview,
            ctaLabel: validated.ctaLabel,
            safetyFloor: validated.safetyFloor ?? null,
            recipientLabel: validated.recipientLabel ?? null,
            resolution: null,
            resolvedAt: null,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .onConflictDoUpdate({
            target: [
              actionCards.ownerUserId,
              actionCards.sourceKind,
              actionCards.sourceRef,
            ],
            targetWhere: sql`${actionCards.sourceRef} IS NOT NULL`,
            set: {
              botId,
              channelId: rawInput.channelId ?? null,
              ref: resolvedRef,
              topic: validated.topic ?? null,
              stage: validated.stage ?? null,
              status: validated.status,
              stopReason: validated.stopReason,
              kind: validated.kind,
              icons: validated.icons ?? null,
              headline: validated.headline,
              summary: validated.summary,
              recommendation: validated.recommendation ?? null,
              verification: validated.verification ?? null,
              rows: validated.rows,
              preview: sanitizedPreview,
              ctaLabel: validated.ctaLabel,
              safetyFloor: validated.safetyFloor ?? null,
              recipientLabel: validated.recipientLabel ?? null,
              ...(validated.status !== "done"
                ? { resolution: null, resolvedAt: null }
                : {}),
              updatedAt: timestamp,
            },
          })
          .returning();

        if (!upserted) {
          throw new Error("Failed to upsert action card.");
        }
        return {
          card: rowToActionCard(upserted),
          created: !existing,
        };
      }

      let resolvedRef = validated.ref;
      if (!resolvedRef) {
        const [countRow] = await database
          .select({ count: sql<number>`count(*)::int` })
          .from(actionCards)
          .where(eq(actionCards.ownerUserId, ownerUserId));
        resolvedRef = formatAutoRef(
          rawInput.sourceKind,
          (countRow?.count ?? 0) + 1,
        );
      }

      const [inserted] = await database
        .insert(actionCards)
        .values({
          id: generateId(),
          ownerUserId,
          botId,
          channelId: rawInput.channelId ?? null,
          sourceKind: rawInput.sourceKind,
          sourceRef: null,
          ref: resolvedRef,
          topic: validated.topic ?? null,
          stage: validated.stage ?? null,
          status: validated.status,
          stopReason: validated.stopReason,
          kind: validated.kind,
          icons: validated.icons ?? null,
          headline: validated.headline,
          summary: validated.summary,
          recommendation: validated.recommendation ?? null,
          verification: validated.verification ?? null,
          rows: validated.rows,
          preview: sanitizedPreview,
          ctaLabel: validated.ctaLabel,
          safetyFloor: validated.safetyFloor ?? null,
          recipientLabel: validated.recipientLabel ?? null,
          resolution: null,
          resolvedAt: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        })
        .returning();

      if (!inserted) {
        throw new Error("Failed to insert action card.");
      }
      return {
        card: rowToActionCard(inserted),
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

      const mergedKind = validated.kind ?? existing.kind;
      const mergedPreview =
        validated.preview === undefined
          ? existing.preview
          : validated.preview === null
            ? undefined
            : validated.preview;
      assertKindPreviewInvariant(mergedKind, mergedPreview);

      const timestamp = now();

      const patch: Partial<typeof actionCards.$inferInsert> = {
        updatedAt: timestamp,
      };
      if (validated.topic !== undefined) patch.topic = validated.topic;
      if (validated.stage !== undefined) patch.stage = validated.stage;
      if (validated.status !== undefined) {
        patch.status = validated.status;
        if (validated.status !== "done") {
          patch.resolution = null;
          patch.resolvedAt = null;
        }
      }
      if (validated.stopReason !== undefined)
        patch.stopReason = validated.stopReason;
      if (validated.kind !== undefined) patch.kind = validated.kind;
      if (validated.icons !== undefined) patch.icons = validated.icons;
      if (validated.headline !== undefined) patch.headline = validated.headline;
      if (validated.summary !== undefined) patch.summary = validated.summary;
      if (validated.recommendation !== undefined)
        patch.recommendation = validated.recommendation;
      if (validated.verification !== undefined)
        patch.verification = validated.verification;
      if (validated.rows !== undefined) patch.rows = validated.rows;
      if (validated.preview !== undefined) {
        patch.preview = sanitizePreview(validated.preview) ?? null;
      }
      if (validated.ctaLabel !== undefined) patch.ctaLabel = validated.ctaLabel;
      if (validated.safetyFloor !== undefined)
        patch.safetyFloor = validated.safetyFloor;
      if (validated.recipientLabel !== undefined)
        patch.recipientLabel = validated.recipientLabel;

      const whereConditions = [
        eq(actionCards.id, validated.cardId),
        eq(actionCards.ownerUserId, owner),
      ];
      if (scope) {
        whereConditions.push(
          eq(actionCards.botId, scope.botId),
          eq(actionCards.sourceKind, scope.sourceKind),
        );
      }

      const [updated] = await database
        .update(actionCards)
        .set(patch)
        .where(and(...whereConditions))
        .returning();

      if (!updated) {
        throw new ActionCardNotFoundError(validated.cardId);
      }
      return rowToActionCard(updated);
    },

    async resolveCard(ownerUserId, cardId, rawInput) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const id = assertNonEmptyId(cardId, "cardId");
      const validated = parseOrThrow(
        ResolveActionCardInputSchema.safeParse(rawInput),
      );

      const existing = await this.getForOwner(owner, id);
      if (!existing) {
        throw new ActionCardNotFoundError(id);
      }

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
        if (!updated) {
          throw new ActionCardNotFoundError(id);
        }
        return rowToActionCard(updated);
      }

      if (existing.status === "done") {
        throw new ActionCardConflictError(
          `Action card ${id} is already resolved.`,
        );
      }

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
      return rowToActionCard(updated);
    },

    async deleteCard(ownerUserId, cardId, scope) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const id = assertNonEmptyId(cardId, "cardId");
      const conditions = [
        eq(actionCards.id, id),
        eq(actionCards.ownerUserId, owner),
      ];
      if (scope) {
        const scopedBotId = assertNonEmptyId(scope.botId, "botId");
        conditions.push(
          eq(actionCards.botId, scopedBotId),
          eq(actionCards.sourceKind, scope.sourceKind),
        );
      }
      const [deleted] = await database
        .delete(actionCards)
        .where(and(...conditions))
        .returning();
      if (!deleted) {
        throw new ActionCardNotFoundError(id);
      }
      return { deleted: true, card: rowToActionCard(deleted) };
    },
  };
}

/**
 * In-memory owner-scoped store with identical semantics to Postgres `createActionCardStore`,
 * for fast isolated unit tests without a database dependency.
 */
export function createInMemoryActionCardStore(
  options: { now?: () => Date; generateId?: () => string } = {},
): ActionCardStore {
  const now = options.now ?? (() => new Date());
  const generateId = options.generateId ?? (() => `card_${randomUUID()}`);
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
    async getForOwner(ownerUserId, cardId) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const id = assertNonEmptyId(cardId, "cardId");
      const entry = cards.get(id);
      if (!entry || entry.ownerUserId !== owner) return null;
      return structuredClone(entry.card);
    },

    async findBySource(ownerUserId, sourceKind, sourceRef) {
      const owner = assertNonEmptyId(ownerUserId, "ownerUserId");
      const ref = assertNonEmptyId(sourceRef, "sourceRef");
      const existingId = sourceIndex.get(sourceKey(owner, sourceKind, ref));
      if (!existingId) return null;
      const entry = cards.get(existingId);
      if (!entry || entry.ownerUserId !== owner) return null;
      return structuredClone(entry.card);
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
        .slice(0, limit)
        .map((card) => structuredClone(card));

      return { cards: filtered, summary };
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

      if (sourceRef) {
        const key = sourceKey(ownerUserId, rawInput.sourceKind, sourceRef);
        const existingId = sourceIndex.get(key);
        const existing = existingId ? cards.get(existingId) : undefined;
        if (existing) {
          const updated: ActionCard = {
            id: existing.card.id,
            botId,
            channelId: rawInput.channelId ?? null,
            sourceKind: rawInput.sourceKind,
            sourceRef,
            ref: validated.ref ?? existing.card.ref,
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
          return { card: structuredClone(updated), created: false };
        }
      }

      const id = generateId();
      const createdCard: ActionCard = {
        id,
        botId,
        channelId: rawInput.channelId ?? null,
        sourceKind: rawInput.sourceKind,
        sourceRef,
        ref: validated.ref ?? nextAutoRef(ownerUserId, rawInput.sourceKind),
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
      return { card: structuredClone(createdCard), created: true };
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
      return structuredClone(next);
    },

    async resolveCard(ownerUserId, cardId, rawInput) {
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
        return structuredClone(next);
      }

      if (entry.card.status === "done") {
        throw new ActionCardConflictError(
          `Action card ${id} is already resolved.`,
        );
      }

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
      return structuredClone(next);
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
      return { deleted: true, card: structuredClone(entry.card) };
    },
  };
}
