import { z } from "zod";
import { SafeHttpUrlSchema, SafeMediaUrlSchema } from "./primitives";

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

export const ActionCardChoiceOptionSchema = z.object({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(120),
  meta: z.string().trim().max(160),
});

export const ActionCardPreviewChoicesSchema = z.object({
  type: z.literal("choices"),
  options: z.array(ActionCardChoiceOptionSchema).min(1).max(6),
});

export const ActionCardPreviewChoicesInputSchema = z.object({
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

export const ActionCardPreviewInputSchema = z.discriminatedUnion("type", [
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
