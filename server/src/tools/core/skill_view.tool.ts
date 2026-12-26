import { defineTool, z } from "@openbot/toolkit/tool";
import { resolveSkillRoots } from "../../runtime/prompts/build-sections";
import {
  createToolsFoundPayload,
  type ToolLoadout,
} from "../../runtime/tool-loadout";
import { loadSkill, readSkillResource } from "../../skills/loader";
import { SkillNotFoundError, SkillTraversalError } from "../../skills/types";

export type SkillViewDeps = {
  readonly skillRoots: readonly string[];
  readonly loadout?: ToolLoadout;
  readonly maxResourceBytes?: number;
};

export const skillViewInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .describe("The exact skill slug from <available_skills>."),
    resource: z
      .string()
      .trim()
      .min(1)
      .max(240)
      .optional()
      .describe("Optional relative resource path inside the skill directory."),
  })
  .strict();

export default defineTool<typeof skillViewInputSchema, SkillViewDeps>({
  name: "skill_view",
  label: "Read a skill",
  toolset: "core",
  description:
    "Load full instructions or a bundled resource file for a listed skill, and activate any granted tools declared by that skill.",
  promptSnippet:
    "Load full instructions or a resource file for a listed skill.",
  promptGuidelines: [
    "Only request skill names listed in <available_skills>.",
    "Pass resource only for relative paths listed by the skill.",
  ],
  access: "read",
  input: skillViewInputSchema,
  async execute(args, ctx) {
    const roots = resolveSkillRoots(ctx.deps.skillRoots);
    try {
      const skill = loadSkill(roots, args.name);
      if (args.resource) {
        const res = readSkillResource(skill.skillDir, args.resource, {
          maxBytes: ctx.deps.maxResourceBytes,
        });
        return {
          content: res.content,
          details: {
            skill: skill.frontmatter.name,
            resource: res.relativePath,
            bytes: res.bytes,
          },
        };
      }
      // Closed-universe intersection: only promote tools already granted in loadout.deferredByName.
      const declared = skill.frontmatter.tools ?? [];
      const promotable = ctx.deps.loadout
        ? declared.filter((t) => ctx.deps.loadout?.deferredByName.has(t))
        : [];
      const resourcesNote =
        skill.resources.length > 0
          ? `\n\nBundled resources: ${skill.resources.join(", ")}`
          : "";
      const body = `${skill.body}${resourcesNote}`.trim();
      const extra = {
        skill: skill.frontmatter.name,
        resources: skill.resources,
      };
      return promotable.length > 0
        ? createToolsFoundPayload(promotable, body, extra)
        : { content: body, details: extra };
    } catch (error) {
      if (error instanceof SkillTraversalError) {
        return {
          content: `Refused: invalid skill or resource path (${error.reason}).`,
          details: { refused: true, reason: error.reason },
        };
      }
      if (error instanceof SkillNotFoundError) {
        return {
          content: `Skill "${args.name}" was not found.`,
          details: { notFound: true },
        };
      }
      throw error;
    }
  },
});
