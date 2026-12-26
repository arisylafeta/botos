import {
  botAvatarDesignSchema,
  deriveSeededBotAvatarDesign,
  randomBotAvatarDesign,
} from "@openbot/shared/avatars";
import { defineTool, z } from "@openbot/toolkit/tool";
import type { AgentProfileStore } from "../../agents/profile-store";

export type CreateBotDeps = {
  readonly profileStore: Pick<AgentProfileStore, "create" | "list">;
};

export const createBotInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    title: z.string().trim().min(1).max(120).optional(),
    roleDescription: z.string().trim().min(1).max(2000),
    systemPrompt: z.string().trim().min(1).max(8000).optional(),
    visibility: z.enum(["private", "public"]).default("private"),
    avatarDesign: botAvatarDesignSchema.partial().strict().optional(),
  })
  .strict();

export default defineTool<typeof createBotInputSchema, CreateBotDeps>({
  name: "create_bot",
  label: "Create a Bot",
  toolset: "bots",
  description: "Create a Bot profile with a distinct randomized Bloub avatar.",
  promptSnippet: "Create a Bot profile with a unique randomized Bloub avatar.",
  promptGuidelines: ["Omit avatarDesign for a collision-free Bloub avatar."],
  access: "write",
  actionKind: "publishing",
  input: createBotInputSchema,
  async execute(args, ctx) {
    const actor = { id: ctx.scope.actorId, role: ctx.scope.role };
    const exclude = (await ctx.deps.profileStore.list(actor)).map(
      (p) => p.avatarDesign ?? deriveSeededBotAvatarDesign(p.avatarSeed),
    );
    const avatarDesign = randomBotAvatarDesign({
      preferNonPill: true,
      exclude,
      ...(args.avatarDesign ? { overrides: args.avatarDesign } : {}),
    });
    const created = await ctx.deps.profileStore.create(actor, {
      name: args.name,
      title: args.title ?? args.name,
      roleDescription: args.roleDescription,
      visibility: args.visibility,
      avatarDesign,
      ...(args.systemPrompt ? { systemPrompt: args.systemPrompt } : {}),
    });
    return {
      content: `Created Bot "${created.name}" (${created.id}).`,
      details: {
        kind: "bot_created" as const,
        botId: created.id,
        name: created.name,
        title: created.title,
        avatarSeed: created.avatarSeed,
        avatarDesign: created.avatarDesign ?? avatarDesign,
      },
    };
  },
});
