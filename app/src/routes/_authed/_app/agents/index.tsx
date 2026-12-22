import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import {
  isLegacyAgentsLink,
  legacyAgentsTarget,
} from "@/lib/agents/legacy-routes";

/**
 * Legacy redirect for `/agents` links (e.g. `?agent=<id>` or `?new`) now that
 * the standalone 501 Agents registry is removed.
 */
export const Route = createFileRoute("/_authed/_app/agents/")({
  validateSearch: z.object({
    new: z.boolean().optional(),
    agent: z.string().optional(),
  }),
  beforeLoad: ({ search }) => {
    if (isLegacyAgentsLink(search)) {
      throw redirect(legacyAgentsTarget(search));
    }
    throw redirect({ to: "/bots", replace: true });
  },
});
