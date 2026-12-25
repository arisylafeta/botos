import type { BotAvatarDesign } from "@openbot/shared/bot-avatar-design";
import { z } from "zod";
import type { AgentProfile } from "./queries";

/**
 * Browser-side coworker form contract. Limits match the server parser so validation errors can be
 * shown next to fields before submit.
 */
export const agentFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name is required.")
    .max(80, "Name must be 80 characters or fewer."),
  title: z.string().trim().max(120, "Title must be 120 characters or fewer."),
  roleDescription: z
    .string()
    .trim()
    .min(1, "A description of what it does is required.")
    .max(1000, "What it does must be 1000 characters or fewer."),
  visibility: z.enum(["public", "private"]),
  /**
   * A computer of its own. Optional because only the New Bot sheet and the Setup row ask it: every
   * other form leaves it out, and the server reads absent as "leave it as it is".
   */
  isolated: z.boolean().optional(),
  /**
   * The starter Bot's instructions, which only its Setup page sends. Absent leaves them as they are.
   */
  instructions: z
    .string()
    .trim()
    .min(1, "Instructions are required.")
    .max(1000, "Instructions must be 1000 characters or fewer.")
    .optional(),
});

export type AgentFormValues = z.infer<typeof agentFormSchema>;

export const emptyAgentForm: AgentFormValues = {
  name: "",
  title: "",
  roleDescription: "",
  visibility: "private",
};

/** Convert form values to API input. */
export function agentInputFrom(values: AgentFormValues) {
  return {
    name: values.name,
    title: values.title,
    roleDescription: values.roleDescription,
    visibility: values.visibility,
    ...(values.isolated === undefined ? {} : { isolated: values.isolated }),
    ...(values.instructions === undefined
      ? {}
      : { instructions: values.instructions }),
  };
}

/**
 * The full update body for changing one or two fields of a Bot.
 *
 * The update endpoint takes the whole profile, so unchanged fields ride along as stored.
 */
export function profileUpdateInput(
  profile: AgentProfile,
  patch: Partial<AgentFormValues> & {
    avatarDesign?: BotAvatarDesign | null;
  },
) {
  const { avatarDesign, ...formPatch } = patch;
  return {
    ...agentInputFrom({
      name: profile.name,
      title: profile.title,
      roleDescription: profile.roleDescription,
      visibility: profile.visibility,
      ...formPatch,
    }),
    ...(avatarDesign === undefined ? {} : { avatarDesign }),
  };
}
