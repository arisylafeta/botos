import { defineActionCard, z } from "../../action-card-def";
import {
  ActionCardPreviewCommandSchema,
  ActionCardPreviewDraftSchema,
} from "../previews";
import { ACTION_CARD_LIMITS, ActionCardDigestSchema } from "../primitives";

export default defineActionCard({
  kind: "approval",
  version: 1,
  label: "Approval",
  sensitivity: "approval-gate",
  promptSnippet:
    "Outbound draft or side-effecting command awaiting explicit human approval (requires draft or command preview).",
  payloadSchema: z
    .object({
      headline: z.string().trim().min(1).max(ACTION_CARD_LIMITS.headlineMax),
      summary: z.string().trim().max(ACTION_CARD_LIMITS.summaryMax).default(""),
      ctaLabel: z
        .string()
        .trim()
        .min(1)
        .max(ACTION_CARD_LIMITS.ctaLabelMax)
        .default("Slide to approve"),
      safetyFloor: z
        .string()
        .trim()
        .min(1)
        .max(ACTION_CARD_LIMITS.safetyFloorMax)
        .optional(),
      preview: z.discriminatedUnion("type", [
        ActionCardPreviewDraftSchema.strict(),
        ActionCardPreviewCommandSchema.strict(),
      ]),
    })
    .strict(),
  resolutionSchema: z
    .object({
      outcome: z.enum(["approved", "rejected"]),
      actionDigest: ActionCardDigestSchema.optional(),
    })
    .strict(),
  summarizeForVoice: (payload) => {
    const detail =
      payload.preview.type === "draft"
        ? `${payload.preview.channel} to ${payload.preview.to}`
        : `command ${payload.preview.command}`;
    return `${payload.headline} (${detail})`.slice(0, 280);
  },
  summarizeForLlm: (payload, resolution) => {
    const target =
      payload.preview.type === "draft"
        ? `${payload.preview.channel} draft to ${payload.preview.to}${payload.preview.subject ? ` (subject: "${payload.preview.subject}")` : ""}`
        : `command \`${payload.preview.command}\`${payload.preview.target ? ` on ${payload.preview.target}` : ""} (impact: ${payload.preview.impact})`;
    if (!resolution) {
      return `Awaiting approval for "${payload.headline}": ${target}.`;
    }
    return resolution.outcome === "approved"
      ? `Approved "${payload.headline}": ${target}.`
      : `Rejected "${payload.headline}". Do not execute the proposed action.`;
  },
});
