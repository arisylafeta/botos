import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { SkillsSettingsPage } from "@/components/skills/skills-settings-page";

/**
 * Skills, the every-Bot page of Skills, in the main menu beside Bots, in both editions. See
 * `SkillsSettingsPage`. A skill proposed in a conversation links here, and so do the old addresses
 * (`/settings/skills`, `/capabilities/skills`).
 *
 * Tabs (`?tab=installed|marketplace|create`) and editing (`?edit=<slug>`) live in the URL so the
 * view is linkable, reloadable, and closed by Back. `/skills/new` and `/skills/$slug` remain
 * available as direct routes for the personal edition.
 */
const skillsSearchSchema = z.object({
  tab: z.enum(["all", "installed", "marketplace", "create"]).optional(),
  new: z.boolean().optional(),
  /** The slug being edited. Absent means nothing is. */
  edit: z.string().optional(),
});

export const Route = createFileRoute("/_authed/_app/skills")({
  validateSearch: skillsSearchSchema,
  component: SkillsRoute,
});

function SkillsRoute() {
  const { tab, new: creating, edit } = Route.useSearch();
  return (
    <SkillsSettingsPage creating={creating === true} editing={edit} tab={tab} />
  );
}
