import { defineActionCard, z } from "../../action-card-def";
import { ActionCardPreviewDiffSchema } from "../previews";
import { ACTION_CARD_LIMITS, ActionCardDigestSchema } from "../primitives";

export default defineActionCard({
  kind: "merge",
  version: 1,
  label: "Merge",
  sensitivity: "approval-gate",
  promptSnippet:
    "Code diff, branch, or pull request awaiting explicit review and merge approval (requires diff preview).",
  payloadSchema: z
    .object({
      headline: z.string().trim().min(1).max(ACTION_CARD_LIMITS.headlineMax),
      summary: z.string().trim().max(ACTION_CARD_LIMITS.summaryMax).default(""),
      preview: ActionCardPreviewDiffSchema.strict(),
    })
    .strict(),
  resolutionSchema: z
    .object({
      outcome: z.enum(["approved", "rejected"]),
      actionDigest: ActionCardDigestSchema.optional(),
    })
    .strict(),
  summarizeForVoice: (payload) => {
    const d = payload.preview;
    const branch = d.baseBranch ? `${d.branch} into ${d.baseBranch}` : d.branch;
    return `${payload.headline}: merge ${branch} (${d.filesChanged} files, +${d.insertions}/-${d.deletions})`.slice(
      0,
      280,
    );
  },
  summarizeForLlm: (payload, resolution) => {
    const d = payload.preview;
    const branch = d.baseBranch ? `${d.branch} -> ${d.baseBranch}` : d.branch;
    const pr = d.prNumber ? ` (PR #${d.prNumber})` : "";
    if (!resolution) {
      return `Awaiting merge approval for "${payload.headline}" on ${branch}${pr} (${d.filesChanged} files, +${d.insertions}/-${d.deletions}).`;
    }
    return resolution.outcome === "approved"
      ? `Approved merge for ${branch}${pr} (${d.filesChanged} files, +${d.insertions}/-${d.deletions}).`
      : `Rejected merge for ${branch}${pr}; do not merge yet.`;
  },
});
