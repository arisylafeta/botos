import { defineActionCard, z } from "../../action-card-def";
import { ActionCardPreviewBrowserControlSchema } from "../previews";
import { ACTION_CARD_LIMITS, ActionCardDigestSchema } from "../primitives";

export default defineActionCard({
  kind: "browser_control",
  version: 1,
  label: "Browser Control",
  sensitivity: "approval-gate",
  promptSnippet:
    "Pause a browser session for explicit human takeover, secret entry, or sign-in (requires browser_control preview).",
  payloadSchema: z
    .object({
      headline: z.string().trim().min(1).max(ACTION_CARD_LIMITS.headlineMax),
      summary: z.string().trim().max(ACTION_CARD_LIMITS.summaryMax).default(""),
      preview: ActionCardPreviewBrowserControlSchema.strict(),
    })
    .strict(),
  resolutionSchema: z
    .object({
      outcome: z.enum(["approved", "rejected"]),
      actionDigest: ActionCardDigestSchema.optional(),
    })
    .strict(),
  summarizeForVoice: (payload) => {
    const site = payload.preview.site ? ` on ${payload.preview.site}` : "";
    return `${payload.headline}${site}: ${payload.preview.reason}`.slice(
      0,
      280,
    );
  },
  summarizeForLlm: (payload, resolution) => {
    const site = payload.preview.site ? ` on ${payload.preview.site}` : "";
    if (!resolution) {
      return `Browser session blocked (${payload.preview.mode}${site}): ${payload.preview.reason}`;
    }
    return resolution.outcome === "approved"
      ? `Human completed browser ${payload.preview.mode}${site}.`
      : `Human cancelled browser ${payload.preview.mode}${site}.`;
  },
});
