import { z } from "zod";
import {
  ActionCardPreviewInputSchema,
  ActionCardPreviewSchema,
} from "./previews";
import {
  ACTION_CARD_LIMITS,
  ACTION_CARD_READ_LIMITS,
  ActionCardAnswersSchema,
  ActionCardDataRowSchema,
  ActionCardDigestSchema,
  ActionCardIconSchema,
  ActionCardKindSchema,
  ActionCardResolutionSchema,
  ActionCardSourceKindSchema,
  ActionCardStageSchema,
  ActionCardStatusSchema,
  ActionCardStopReasonSchema,
  ActionCardVerificationSchema,
  HEADLINE_MAX_ERROR,
  ROWS_MAX_ERROR,
  SUMMARY_MAX_ERROR,
} from "./primitives";

export const ActionCardSchema = z
  .object({
    id: z.string().min(1),
    botId: z.string().min(1),
    channelId: z.string().nullable(),
    sourceKind: ActionCardSourceKindSchema,
    sourceRef: z
      .string()
      .max(ACTION_CARD_LIMITS.sourceRefMax)
      .nullable()
      .optional(),
    ref: z.string().trim().min(1).max(ACTION_CARD_LIMITS.refMax),
    topic: z.string().trim().min(1).max(ACTION_CARD_LIMITS.topicMax).optional(),
    stage: ActionCardStageSchema.optional(),
    status: ActionCardStatusSchema,
    stopReason: ActionCardStopReasonSchema,
    kind: ActionCardKindSchema,
    icons: z
      .array(ActionCardIconSchema)
      .max(ACTION_CARD_LIMITS.iconsMax)
      .optional(),
    headline: z.string().trim().min(1).max(ACTION_CARD_READ_LIMITS.headlineMax),
    summary: z.string().trim().max(ACTION_CARD_READ_LIMITS.summaryMax),
    recommendation: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.recommendationMax)
      .optional(),
    verification: ActionCardVerificationSchema.optional(),
    rows: z.array(ActionCardDataRowSchema).max(ACTION_CARD_READ_LIMITS.rowsMax),
    preview: ActionCardPreviewSchema.optional(),
    ctaLabel: z.string().trim().min(1).max(ACTION_CARD_LIMITS.ctaLabelMax),
    safetyFloor: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.safetyFloorMax)
      .optional(),
    recipientLabel: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.recipientLabelMax)
      .optional(),
    actionDigest: ActionCardDigestSchema.optional(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    resolvedAt: z.string().nullable().optional(),
    resolution: ActionCardResolutionSchema.nullable().optional(),
  })
  .refine(
    (card) => card.kind !== "choice" || card.preview?.type === "choices",
    {
      message: 'Choice cards require preview.type === "choices"',
      path: ["preview"],
    },
  );
export type ActionCard = z.infer<typeof ActionCardSchema>;

export const ProposeActionCardInputSchema = z
  .object({
    sourceRef: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.sourceRefMax)
      .optional(),
    ref: z.string().trim().min(1).max(ACTION_CARD_LIMITS.refMax).optional(),
    topic: z.string().trim().min(1).max(ACTION_CARD_LIMITS.topicMax).optional(),
    stage: ActionCardStageSchema.optional(),
    status: ActionCardStatusSchema.default("needs_you"),
    stopReason: ActionCardStopReasonSchema.default("decision"),
    kind: ActionCardKindSchema,
    icons: z
      .array(ActionCardIconSchema)
      .max(ACTION_CARD_LIMITS.iconsMax)
      .optional(),
    headline: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.headlineMax, HEADLINE_MAX_ERROR),
    summary: z
      .string()
      .trim()
      .max(ACTION_CARD_LIMITS.summaryMax, SUMMARY_MAX_ERROR)
      .default(""),
    recommendation: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.recommendationMax)
      .optional(),
    verification: ActionCardVerificationSchema.optional(),
    rows: z
      .array(ActionCardDataRowSchema)
      .max(ACTION_CARD_LIMITS.rowsMax, ROWS_MAX_ERROR)
      .default([]),
    preview: ActionCardPreviewInputSchema.optional(),
    ctaLabel: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.ctaLabelMax)
      .default("Slide to confirm"),
    safetyFloor: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.safetyFloorMax)
      .optional(),
    recipientLabel: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.recipientLabelMax)
      .optional(),
  })
  .superRefine((card, ctx) => {
    if (
      (card.kind === "decision" || card.kind === "choice") &&
      card.preview?.type !== "choices"
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["preview"],
        message:
          'Decision/choice cards require preview.type === "choices" with 2–4 options.',
      });
    } else if (
      card.kind === "questions" &&
      card.preview?.type !== "questions"
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["preview"],
        message:
          'Questions cards require preview.type === "questions" with 1–4 items.',
      });
    } else if (
      card.kind === "approval" &&
      card.preview?.type !== "draft" &&
      card.preview?.type !== "command"
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["preview"],
        message:
          'Approval cards require preview.type === "draft" or "command".',
      });
    } else if (card.kind === "merge" && card.preview?.type !== "diff") {
      ctx.addIssue({
        code: "custom",
        path: ["preview"],
        message: 'Merge cards require preview.type === "diff".',
      });
    } else if (card.kind === "media" && card.preview?.type !== "media") {
      ctx.addIssue({
        code: "custom",
        path: ["preview"],
        message: 'Media cards require preview.type === "media" with 1–4 items.',
      });
    } else if (
      card.kind === "browser_control" &&
      card.preview?.type !== "browser_control"
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["preview"],
        message:
          'Browser control cards require preview.type === "browser_control".',
      });
    }
  });
export type ProposeActionCardInput = z.infer<
  typeof ProposeActionCardInputSchema
>;

export const UpdateActionCardInputSchema = z
  .object({
    cardId: z.string().trim().min(1),
    topic: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.topicMax)
      .nullable()
      .optional(),
    stage: ActionCardStageSchema.nullable().optional(),
    status: ActionCardStatusSchema.optional(),
    stopReason: ActionCardStopReasonSchema.optional(),
    kind: ActionCardKindSchema.optional(),
    icons: z
      .array(ActionCardIconSchema)
      .max(ACTION_CARD_LIMITS.iconsMax)
      .nullable()
      .optional(),
    headline: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.headlineMax, HEADLINE_MAX_ERROR)
      .optional(),
    summary: z
      .string()
      .trim()
      .max(ACTION_CARD_LIMITS.summaryMax, SUMMARY_MAX_ERROR)
      .optional(),
    recommendation: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.recommendationMax)
      .nullable()
      .optional(),
    verification: ActionCardVerificationSchema.nullable().optional(),
    rows: z
      .array(ActionCardDataRowSchema)
      .max(ACTION_CARD_LIMITS.rowsMax, ROWS_MAX_ERROR)
      .optional(),
    preview: ActionCardPreviewInputSchema.nullable().optional(),
    ctaLabel: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.ctaLabelMax)
      .optional(),
    safetyFloor: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.safetyFloorMax)
      .nullable()
      .optional(),
    recipientLabel: z
      .string()
      .trim()
      .min(1)
      .max(ACTION_CARD_LIMITS.recipientLabelMax)
      .nullable()
      .optional(),
  })
  .refine(
    (input) => {
      const { cardId: _cardId, ...rest } = input;
      return Object.values(rest).some((value) => value !== undefined);
    },
    { message: "At least one updatable field must be provided" },
  );
export type UpdateActionCardInput = z.infer<typeof UpdateActionCardInputSchema>;

export const ListActionCardsInputSchema = z.object({
  status: ActionCardStatusSchema.optional(),
  includeResolved: z.boolean().default(false),
  limit: z.number().int().min(1).max(50).default(20),
});
export type ListActionCardsInput = z.infer<typeof ListActionCardsInputSchema>;

export const DeleteActionCardInputSchema = z.object({
  cardId: z.string().trim().min(1),
});
export type DeleteActionCardInput = z.infer<typeof DeleteActionCardInputSchema>;

export const ResolveActionCardInputSchema = z.object({
  outcome: z.enum(["approved", "rejected", "undo"]),
  choiceId: z.string().trim().min(1).max(64).optional(),
  answers: ActionCardAnswersSchema.optional(),
  actionDigest: ActionCardDigestSchema.optional(),
});
export type ResolveActionCardInput = z.infer<
  typeof ResolveActionCardInputSchema
>;

export const SteerActionCardInputSchema = z.object({
  prompt: z.string().trim().min(1).max(ACTION_CARD_LIMITS.steerPromptMax),
});
export type SteerActionCardInput = z.infer<typeof SteerActionCardInputSchema>;

export const AwaySummaryCountsSchema = z.object({
  needsYou: z.number().int().min(0),
  ready: z.number().int().min(0),
  failed: z.number().int().min(0),
  working: z.number().int().min(0),
  doneToday: z.number().int().min(0),
});
export type AwaySummaryCounts = z.infer<typeof AwaySummaryCountsSchema>;
