import { defineActionCard, z } from "../../action-card-def";
import { ActionCardPreviewQuestionsSchema } from "../previews";
import { ACTION_CARD_LIMITS, ActionCardAnswersSchema } from "../primitives";

export default defineActionCard({
  kind: "questions",
  version: 1,
  label: "Questions",
  sensitivity: "decision",
  promptSnippet:
    "Collect 1–4 structured answers from the owner (requires questions preview).",
  payloadSchema: z
    .object({
      headline: z.string().trim().min(1).max(ACTION_CARD_LIMITS.headlineMax),
      summary: z.string().trim().max(ACTION_CARD_LIMITS.summaryMax).default(""),
      preview: ActionCardPreviewQuestionsSchema.strict(),
    })
    .strict(),
  resolutionSchema: z
    .object({
      outcome: z.enum(["approved", "rejected"]),
      answers: ActionCardAnswersSchema.optional(),
    })
    .strict(),
  summarizeForVoice: (payload) => {
    const count = payload.preview.items.length;
    const first = payload.preview.items[0]?.prompt ?? "";
    return `${payload.headline} (${count} question${count === 1 ? "" : "s"}): ${first}`.slice(
      0,
      280,
    );
  },
  summarizeForLlm: (payload, resolution) => {
    if (!resolution) {
      return `Awaiting ${payload.preview.items.length} answer(s) for "${payload.headline}".`;
    }
    if (resolution.outcome === "rejected") {
      return `Dismissed questions "${payload.headline}".`;
    }
    const entries = Object.entries(resolution.answers ?? {});
    if (entries.length === 0) {
      return `Resolved questions "${payload.headline}".`;
    }
    const prompts = new Map(
      payload.preview.items.map((item) => [item.id, item.prompt]),
    );
    const lines = entries.map(
      ([id, val]) => `- ${prompts.get(id) ?? id}: ${val}`,
    );
    return `Answered "${payload.headline}":\n${lines.join("\n")}`;
  },
});
