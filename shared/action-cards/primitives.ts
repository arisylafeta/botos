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

export const HEADLINE_MAX_ERROR =
  "Headline too long (max 72 chars); rewrite as a 4–8 word action title.";
export const SUMMARY_MAX_ERROR =
  "Summary too long (max 220 chars); use 1–2 plain sentences without markdown tables.";
export const ROWS_MAX_ERROR =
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

export const ActionCardDigestSchema = z
  .string()
  .regex(
    /^[0-9a-f]{64}$/i,
    "Action digest must be a 64-character SHA-256 hex string.",
  );

export const ActionCardResolutionSchema = z.object({
  outcome: z.enum(["approved", "rejected"]),
  verb: z.string().trim().min(1).max(64),
  choiceId: z.string().trim().min(1).max(64).optional(),
  answers: ActionCardAnswersSchema.optional(),
});
export type ActionCardResolution = z.infer<typeof ActionCardResolutionSchema>;
