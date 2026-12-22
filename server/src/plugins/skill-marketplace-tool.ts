import {
  SKILL_MARKETPLACE_CATEGORIES,
  searchSkillMarketplace,
} from "@openbot/shared/skill-marketplace";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";

export const BROWSE_SKILL_MARKETPLACE_TOOL = "browse_skill_marketplace";

export const browseSkillMarketplaceInputSchema = z.object({
  query: z
    .string()
    .trim()
    .max(200, "Query must be at most 200 characters.")
    .optional(),
  category: z
    .string()
    .trim()
    .max(80, "Category must be at most 80 characters.")
    .optional(),
});

export type BrowseSkillMarketplaceInput = z.infer<
  typeof browseSkillMarketplaceInputSchema
>;

export const SKILL_MARKETPLACE_INSTALL_GUIDANCE =
  "Tell the user they can install any of these verified Supabots skills or skill packs in 1 click from /skills -> Marketplace (and assign them to any of their Bots). " +
  "If they need a specialized community skill not listed here, you may also search external repositories using web_search and share the GitHub SKILL.md link so they can preview it in /skills -> Marketplace -> Import from GitHub — always warn the user to review external skills and security scan findings carefully before installing.";

/**
 * Lightweight read-only Bot tool for discovering curated skills and packs in the
 * Supabots Skill Marketplace.
 */
export function createBrowseSkillMarketplaceTool(): GrantedTool {
  return {
    name: BROWSE_SKILL_MARKETPLACE_TOOL,
    ref: `skills/${BROWSE_SKILL_MARKETPLACE_TOOL}`,
    description:
      "Search Supabots' curated, security-scanned Skill Marketplace by keyword or category to recommend skills and skill packs the user can install from /skills -> Marketplace.",
    parameters: browseSkillMarketplaceInputSchema,
    concurrent: true,
    execute: async (rawArgs) => {
      const parsed = browseSkillMarketplaceInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return JSON.stringify({
          ok: false,
          error:
            parsed.error.issues[0]?.message ??
            "Invalid marketplace search input.",
        });
      }

      const { query, category } = parsed.data;
      const { skills, packs } = searchSkillMarketplace({ query, category });

      return JSON.stringify({
        ok: true,
        query: query ?? "",
        category: category ?? "",
        totalMatches: skills.length,
        categories: SKILL_MARKETPLACE_CATEGORIES,
        packs: packs.map((pack) => ({
          id: pack.id,
          title: pack.title,
          summary: pack.summary,
          category: pack.category,
          skillSlugs: pack.skillSlugs,
        })),
        skills: skills.map((skill) => ({
          slug: skill.slug,
          title: skill.title,
          summary: skill.summary,
          category: skill.category,
          packId: skill.packId,
          githubUrl: skill.githubUrl,
          ...(skill.recommendedTools
            ? { recommendedTools: skill.recommendedTools }
            : {}),
        })),
        installGuidance: SKILL_MARKETPLACE_INSTALL_GUIDANCE,
      });
    },
  };
}
