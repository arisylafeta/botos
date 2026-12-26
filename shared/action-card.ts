import { z } from "zod";

export const ACTION_CARD_LIMITS = {
  refMax: 32,
  topicMax: 48,
  stageLabelMax: 48,
  stageMaxTotal: 5,
  headlineMax: 72,
  summaryMax: 220,
  recommendationMax: 240,
  verificationSummaryMax: 200,
  iconsMax: 3,
  rowsMax: 4,
  rowKeyMax: 40,
  rowLeadMax: 180,
  rowDetailsMax: 12,
  rowDetailKeyMax: 48,
  rowDetailValueMax: 240,
  rowBodyMax: 1200,
  rowTableColsMax: 6,
  rowTableRowsMax: 10,
  rowTableCellMax: 120,
  ctaLabelMax: 64,
  safetyFloorMax: 240,
  recipientLabelMax: 120,
  steerPromptMax: 2000,
  sourceRefMax: 160,
} as const;

/** Permissive read limits for historical DB rows in `ActionCardSchema`. */
export const ACTION_CARD_READ_LIMITS = {
  headlineMax: 120,
  summaryMax: 500,
  rowsMax: 8,
} as const;

const HEADLINE_MAX_ERROR =
  "Headline too long (max 72 chars); rewrite as a 4–8 word action title.";
const SUMMARY_MAX_ERROR =
  "Summary too long (max 220 chars); use 1–2 plain sentences without markdown tables.";
const ROWS_MAX_ERROR =
  "Too many rows (max 4); keep only the highest-signal facts.";

export const ACTION_CARD_STATUSES = [
  "working",
  "needs_you",
  "ready",
  "failed",
  "done",
] as const;

export const ACTION_CARD_STOP_REASONS = [
  "decision",
  "review",
  "blocked",
  "stalled",
  "failed",
  "done",
] as const;

export const ACTION_CARD_ARCHETYPES = [
  "approval",
  "decision",
  "questions",
  "briefing",
  "merge",
  "media",
  "browser_control",
] as const;

export const ACTION_CARD_KINDS = [
  "approval",
  "decision",
  "questions",
  "briefing",
  "merge",
  "media",
  "browser_control",
  "draft",
  "steps",
  "choice",
  "artifact",
  "error",
] as const;

export const ACTION_CARD_SOURCE_KINDS = [
  "tool",
  "routine",
  "approval",
  "failed_run",
  "trigger",
  "background_agent",
] as const;

export const ACTION_CARD_ICONS = [
  "email",
  "message",
  "code",
  "pr",
  "terminal",
  "artifact",
  "approval",
  "database",
  "search",
  "calendar",
  "payment",
  "warning",
  "error",
  "bot",
  "browser",
  "media",
] as const;

export const ActionCardStatusSchema = z.enum(ACTION_CARD_STATUSES);
export type ActionCardStatus = z.infer<typeof ActionCardStatusSchema>;

export const ActionCardStopReasonSchema = z.enum(ACTION_CARD_STOP_REASONS);
export type ActionCardStopReason = z.infer<typeof ActionCardStopReasonSchema>;

export const ActionCardArchetypeSchema = z.enum(ACTION_CARD_ARCHETYPES);
export type ActionCardArchetype = z.infer<typeof ActionCardArchetypeSchema>;

export const ActionCardKindSchema = z.enum(ACTION_CARD_KINDS);
export type ActionCardKind = z.infer<typeof ActionCardKindSchema>;

export const ActionCardSourceKindSchema = z.enum(ACTION_CARD_SOURCE_KINDS);
export type ActionCardSourceKind = z.infer<typeof ActionCardSourceKindSchema>;

export const ActionCardIconSchema = z.enum(ACTION_CARD_ICONS);
export type ActionCardIcon = z.infer<typeof ActionCardIconSchema>;

export const ActionCardRowToneSchema = z.enum([
  "neutral",
  "good",
  "warn",
  "danger",
]);
export type ActionCardRowTone = z.infer<typeof ActionCardRowToneSchema>;

export const ActionCardRowDetailSchema = z.object({
  k: z.string().trim().min(1).max(ACTION_CARD_LIMITS.rowDetailKeyMax),
  v: z.string().trim().min(1).max(ACTION_CARD_LIMITS.rowDetailValueMax),
  full: z.boolean().optional(),
});
export type ActionCardRowDetail = z.infer<typeof ActionCardRowDetailSchema>;

export const ActionCardRowTableSchema = z
  .object({
    columns: z
      .array(z.string().trim().min(1).max(48))
      .min(1)
      .max(ACTION_CARD_LIMITS.rowTableColsMax),
    rows: z
      .array(
        z
          .array(z.string().trim().max(ACTION_CARD_LIMITS.rowTableCellMax))
          .min(1)
          .max(ACTION_CARD_LIMITS.rowTableColsMax),
      )
      .max(ACTION_CARD_LIMITS.rowTableRowsMax),
  })
  .refine(
    (table) => table.rows.every((row) => row.length === table.columns.length),
    {
      message: "Every table row must match table.columns length",
      path: ["rows"],
    },
  );
export type ActionCardRowTable = z.infer<typeof ActionCardRowTableSchema>;

export const ActionCardDataRowSchema = z.object({
  key: z.string().trim().min(1).max(ACTION_CARD_LIMITS.rowKeyMax),
  lead: z.string().trim().min(1).max(ACTION_CARD_LIMITS.rowLeadMax),
  tone: ActionCardRowToneSchema.optional(),
  details: z
    .array(ActionCardRowDetailSchema)
    .max(ACTION_CARD_LIMITS.rowDetailsMax)
    .optional(),
  body: z.string().trim().min(1).max(ACTION_CARD_LIMITS.rowBodyMax).optional(),
  table: ActionCardRowTableSchema.optional(),
});
export type ActionCardDataRow = z.infer<typeof ActionCardDataRowSchema>;

export const ActionCardStageSchema = z
  .object({
    step: z.number().int().min(1).max(ACTION_CARD_LIMITS.stageMaxTotal),
    total: z.number().int().min(1).max(ACTION_CARD_LIMITS.stageMaxTotal),
    label: z.string().trim().min(1).max(ACTION_CARD_LIMITS.stageLabelMax),
  })
  .refine((stage) => stage.step <= stage.total, {
    message: "stage.step must be less than or equal to stage.total",
    path: ["step"],
  });
export type ActionCardStage = z.infer<typeof ActionCardStageSchema>;

export const ActionCardVerificationSchema = z.object({
  passed: z.boolean(),
  summary: z
    .string()
    .trim()
    .min(1)
    .max(ACTION_CARD_LIMITS.verificationSummaryMax),
});
export type ActionCardVerification = z.infer<
  typeof ActionCardVerificationSchema
>;

export const ActionCardPreviewDraftSchema = z.object({
  type: z.literal("draft"),
  channel: z.enum(["email", "message"]),
  to: z.string().trim().min(1).max(160),
  subject: z.string().trim().max(160).optional(),
  body: z.string().trim().min(1).max(4000),
});

export const ActionCardPreviewStepsSchema = z.object({
  type: z.literal("steps"),
  note: z.string().trim().min(1).max(300),
  steps: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(120),
        meta: z.string().trim().max(120),
      }),
    )
    .min(1)
    .max(10),
});

const ActionCardChoiceOptionSchema = z.object({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(120),
  meta: z.string().trim().max(160),
});

export const ActionCardPreviewChoicesSchema = z.object({
  type: z.literal("choices"),
  options: z.array(ActionCardChoiceOptionSchema).min(1).max(6),
});

const ActionCardPreviewChoicesInputSchema = z.object({
  type: z.literal("choices"),
  options: z
    .array(ActionCardChoiceOptionSchema)
    .min(2, "Choices preview requires at least 2 options.")
    .max(4, "Choices preview allows at most 4 options."),
});

export const ActionCardPreviewArtifactSchema = z.object({
  type: z.literal("artifact"),
  artifactId: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().max(300).optional(),
});

export const ActionCardPreviewErrorSchema = z.object({
  type: z.literal("error"),
  summary: z.string().trim().min(1).max(300),
  trace: z.string().max(4000),
  retryable: z.boolean(),
});

export const ActionCardPreviewCommandSchema = z.object({
  type: z.literal("command"),
  command: z.string().trim().min(1).max(500),
  target: z.string().trim().min(1).max(160).optional(),
  impact: z.string().trim().min(1).max(240),
});

export const ActionCardPreviewQuestionItemSchema = z.object({
  id: z.string().trim().min(1).max(64),
  prompt: z.string().trim().min(1).max(200),
  options: z.array(z.string().trim().min(1).max(80)).min(1).max(6).optional(),
  placeholder: z.string().trim().min(1).max(120).optional(),
});

export const ActionCardPreviewQuestionsSchema = z.object({
  type: z.literal("questions"),
  items: z
    .array(ActionCardPreviewQuestionItemSchema)
    .min(1, "Questions preview requires at least 1 item.")
    .max(4, "Questions preview allows at most 4 items."),
});

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isSafeHttpUrl(value: string): boolean {
  if (!value || hasControlChars(value)) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  if (parsed.username || parsed.password || !parsed.hostname) {
    return false;
  }
  return true;
}

function isSafeRelativeApiPath(value: string): boolean {
  if (!value.startsWith("/api/") || value.startsWith("//")) return false;
  if (value.length <= "/api/".length) return false;
  if (hasControlChars(value) || value.includes("\\")) return false;
  const pathOnly = value.split(/[?#]/, 1)[0] ?? "";
  for (const segment of pathOnly.split("/")) {
    if (segment === "..") return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return false;
    }
    if (
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      hasControlChars(decoded)
    ) {
      return false;
    }
  }
  try {
    const resolved = new URL(value, "https://local.invalid");
    if (resolved.origin !== "https://local.invalid") return false;
    if (!resolved.pathname.startsWith("/api/")) return false;
  } catch {
    return false;
  }
  return true;
}

function isSafeMediaUrl(value: string): boolean {
  if (!value || hasControlChars(value)) return false;
  if (value.startsWith("/")) {
    return isSafeRelativeApiPath(value);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password || !parsed.hostname) return false;
  return true;
}

export const SafeHttpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .refine(isSafeHttpUrl, {
    message: "URL must be a valid http:// or https:// URL without credentials.",
  });

export const SafeMediaUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(isSafeMediaUrl, {
    message:
      "Media URL must be an https:// URL without credentials or a relative /api/ path without traversal.",
  });

export const ActionCardPreviewDiffFileSchema = z.object({
  path: z.string().trim().min(1).max(260),
  status: z
    .enum(["added", "modified", "deleted", "renamed"])
    .default("modified"),
  additions: z.number().int().min(0).max(1_000_000).default(0),
  deletions: z.number().int().min(0).max(1_000_000).default(0),
});
export type ActionCardPreviewDiffFile = z.infer<
  typeof ActionCardPreviewDiffFileSchema
>;

export const ActionCardPreviewDiffSchema = z.object({
  type: z.literal("diff"),
  branch: z.string().trim().min(1).max(120),
  baseBranch: z.string().trim().min(1).max(120).optional(),
  prUrl: SafeHttpUrlSchema.max(500).optional(),
  prNumber: z.number().int().positive().optional(),
  commitCount: z.number().int().min(0).max(10_000).optional(),
  filesChanged: z.number().int().min(0).max(10_000),
  insertions: z.number().int().min(0).max(10_000_000),
  deletions: z.number().int().min(0).max(10_000_000),
  files: z.array(ActionCardPreviewDiffFileSchema).max(12).default([]),
  patchPreview: z.string().max(4000).optional(),
});

export const ActionCardPreviewMediaItemSchema = z.object({
  url: SafeMediaUrlSchema,
  mimeType: z
    .enum([
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "video/mp4",
      "video/webm",
    ])
    .optional(),
  alt: z.string().trim().min(1).max(200),
  caption: z.string().trim().max(240).optional(),
  width: z.number().int().positive().max(16384).optional(),
  height: z.number().int().positive().max(16384).optional(),
  artifactId: z.string().trim().min(1).max(128).optional(),
});
export type ActionCardPreviewMediaItem = z.infer<
  typeof ActionCardPreviewMediaItemSchema
>;

export const ActionCardPreviewMediaSchema = z.object({
  type: z.literal("media"),
  items: z
    .array(ActionCardPreviewMediaItemSchema)
    .min(1, "Media preview requires at least 1 item.")
    .max(4, "Media preview allows at most 4 items."),
});

export const ActionCardPreviewBrowserControlSchema = z.object({
  type: z.literal("browser_control"),
  mode: z.enum(["takeover", "secret", "sign_in"]).default("takeover"),
  requestId: z.string().trim().min(1).max(128).optional(),
  url: SafeHttpUrlSchema.max(500).optional(),
  site: z.string().trim().max(160).optional(),
  reason: z.string().trim().min(1).max(300),
  fieldLabel: z.string().trim().max(120).optional(),
  screenshotUrl: SafeMediaUrlSchema.optional(),
});

export const ActionCardPreviewSchema = z.discriminatedUnion("type", [
  ActionCardPreviewDraftSchema,
  ActionCardPreviewStepsSchema,
  ActionCardPreviewChoicesSchema,
  ActionCardPreviewArtifactSchema,
  ActionCardPreviewErrorSchema,
  ActionCardPreviewCommandSchema,
  ActionCardPreviewQuestionsSchema,
  ActionCardPreviewDiffSchema,
  ActionCardPreviewMediaSchema,
  ActionCardPreviewBrowserControlSchema,
]);
export type ActionCardPreview = z.infer<typeof ActionCardPreviewSchema>;

const ActionCardPreviewInputSchema = z.discriminatedUnion("type", [
  ActionCardPreviewDraftSchema,
  ActionCardPreviewStepsSchema,
  ActionCardPreviewChoicesInputSchema,
  ActionCardPreviewArtifactSchema,
  ActionCardPreviewErrorSchema,
  ActionCardPreviewCommandSchema,
  ActionCardPreviewQuestionsSchema,
  ActionCardPreviewDiffSchema,
  ActionCardPreviewMediaSchema,
  ActionCardPreviewBrowserControlSchema,
]);

export function resolveCardArchetype(card: {
  kind: ActionCardKind;
  preview?: ActionCardPreview | null;
  sourceKind?: ActionCardSourceKind;
  status?: ActionCardStatus;
}): ActionCardArchetype {
  switch (card.kind) {
    case "approval":
    case "draft":
      return "approval";
    case "decision":
    case "choice":
      return "decision";
    case "questions":
      return "questions";
    case "merge":
      return "merge";
    case "media":
      return "media";
    case "browser_control":
      return "browser_control";
    case "briefing":
    case "steps":
    case "artifact":
    case "error":
      if (
        (card.sourceKind === "approval" ||
          card.sourceKind === "background_agent") &&
        card.status === "needs_you"
      ) {
        return "approval";
      }
      if (
        card.sourceKind === "background_agent" &&
        (card.kind === "steps" || card.kind === "artifact")
      ) {
        return "approval";
      }
      return "briefing";
  }
}

const FORBIDDEN_ANSWER_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export const ActionCardAnswerKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((key) => !FORBIDDEN_ANSWER_KEYS.has(key), {
    message: "Invalid answer key.",
  });

export const ActionCardAnswersSchema = z
  .unknown()
  .superRefine((raw, ctx) => {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const key of Object.keys(raw)) {
        if (FORBIDDEN_ANSWER_KEYS.has(key)) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: "Invalid answer key.",
          });
        }
      }
    }
  })
  .pipe(
    z
      .record(ActionCardAnswerKeySchema, z.string().trim().min(1).max(400))
      .refine((answers) => Object.keys(answers).length <= 8, {
        message: "Too many answers (max 8).",
      }),
  );

export const ActionCardResolutionSchema = z.object({
  outcome: z.enum(["approved", "rejected"]),
  verb: z.string().trim().min(1).max(64),
  choiceId: z.string().trim().min(1).max(64).optional(),
  answers: ActionCardAnswersSchema.optional(),
});
export type ActionCardResolution = z.infer<typeof ActionCardResolutionSchema>;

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
    summary: z.string().trim().min(1).max(ACTION_CARD_READ_LIMITS.summaryMax),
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
      .min(1)
      .max(ACTION_CARD_LIMITS.summaryMax, SUMMARY_MAX_ERROR),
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
      .min(1)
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
