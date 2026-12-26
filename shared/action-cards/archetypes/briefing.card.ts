import { defineActionCard, z } from "../../action-card-def";
import {
  ActionCardPreviewArtifactSchema,
  ActionCardPreviewErrorSchema,
  ActionCardPreviewStepsSchema,
} from "../previews";
import { ACTION_CARD_LIMITS } from "../primitives";

export default defineActionCard({
  kind: "briefing",
  version: 1,
  label: "Briefing",
  sensitivity: "informational",
  promptSnippet:
    "Completed deliverable, research brief, or status report (optional steps, artifact, or error preview).",
  payloadSchema: z
    .object({
      headline: z.string().trim().min(1).max(ACTION_CARD_LIMITS.headlineMax),
      summary: z.string().trim().max(ACTION_CARD_LIMITS.summaryMax).default(""),
      preview: z
        .discriminatedUnion("type", [
          ActionCardPreviewStepsSchema.strict(),
          ActionCardPreviewArtifactSchema.strict(),
          ActionCardPreviewErrorSchema.strict(),
        ])
        .optional(),
    })
    .strict(),
  resolutionSchema: z
    .object({
      outcome: z.enum(["approved", "rejected"]),
    })
    .strict(),
  summarizeForVoice: (payload) =>
    (payload.summary
      ? `${payload.headline}. ${payload.summary}`
      : payload.headline
    ).slice(0, 280),
  summarizeForLlm: (payload, resolution) =>
    resolution
      ? `Briefing "${payload.headline}" cleared (${resolution.outcome}).`
      : `Briefing "${payload.headline}"${payload.summary ? `: ${payload.summary}` : "."}`,
});
