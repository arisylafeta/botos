import { defineActionCard, z } from "../../action-card-def";
import { ActionCardPreviewChoicesInputSchema } from "../previews";
import { ACTION_CARD_LIMITS } from "../primitives";

export default defineActionCard({
  kind: "decision",
  version: 1,
  label: "Decision",
  sensitivity: "decision",
  promptSnippet:
    "Ask the owner to pick between 2–4 concrete options (requires choices preview).",
  payloadSchema: z
    .object({
      headline: z.string().trim().min(1).max(ACTION_CARD_LIMITS.headlineMax),
      summary: z.string().trim().max(ACTION_CARD_LIMITS.summaryMax).default(""),
      recommendation: z
        .string()
        .trim()
        .min(1)
        .max(ACTION_CARD_LIMITS.recommendationMax)
        .optional(),
      preview: ActionCardPreviewChoicesInputSchema.strict(),
    })
    .strict(),
  resolutionSchema: z
    .object({
      outcome: z.enum(["approved", "rejected"]),
      choiceId: z.string().trim().min(1).max(64).optional(),
    })
    .strict(),
  summarizeForVoice: (payload) => {
    const names = payload.preview.options.map((o) => o.title).join(", ");
    return `${payload.headline}. Options: ${names}`.slice(0, 280);
  },
  summarizeForLlm: (payload, resolution) => {
    if (!resolution) {
      return `Awaiting choice on "${payload.headline}" (${payload.preview.options.length} options).`;
    }
    if (resolution.outcome === "rejected") {
      return `Dismissed decision "${payload.headline}".`;
    }
    const picked = resolution.choiceId
      ? payload.preview.options.find((o) => o.id === resolution.choiceId)
      : undefined;
    return picked
      ? `Selected option "${picked.title}" (${picked.id}) for "${payload.headline}".`
      : `Confirmed decision "${payload.headline}"${resolution.choiceId ? ` (${resolution.choiceId})` : ""}.`;
  },
});
