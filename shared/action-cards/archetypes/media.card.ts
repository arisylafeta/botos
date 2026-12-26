import { defineActionCard, z } from "../../action-card-def";
import { ActionCardPreviewMediaSchema } from "../previews";
import { ACTION_CARD_LIMITS } from "../primitives";

export default defineActionCard({
  kind: "media",
  version: 1,
  label: "Media",
  sensitivity: "decision",
  promptSnippet:
    "Present 1–4 generated or captured images/videos for visual inspection or approval (requires media preview).",
  payloadSchema: z
    .object({
      headline: z.string().trim().min(1).max(ACTION_CARD_LIMITS.headlineMax),
      summary: z.string().trim().max(ACTION_CARD_LIMITS.summaryMax).default(""),
      preview: ActionCardPreviewMediaSchema.strict(),
    })
    .strict(),
  resolutionSchema: z
    .object({
      outcome: z.enum(["approved", "rejected"]),
    })
    .strict(),
  summarizeForVoice: (payload) => {
    const count = payload.preview.items.length;
    return `${payload.headline} (${count} media item${count === 1 ? "" : "s"})`.slice(
      0,
      280,
    );
  },
  summarizeForLlm: (payload, resolution) => {
    const count = payload.preview.items.length;
    if (!resolution) {
      return `Awaiting review of ${count} media item(s) for "${payload.headline}".`;
    }
    return resolution.outcome === "approved"
      ? `Approved ${count} media item(s) for "${payload.headline}".`
      : `Dismissed media deliverable "${payload.headline}".`;
  },
});
