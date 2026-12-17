import { Hono } from "hono";
import { createV2BotRoutes } from "./bots";
import { createV2ConversationRoutes } from "./conversations";
import { createV2ModelAndConnectionRoutes } from "./models";
import {
  createV2RequireUser,
  problem,
  resolveOrganization,
  type V2Deps,
  type V2Variables,
} from "./org";
import {
  createV2DeploymentRoute,
  createV2OrganizationRoutes,
  createV2TopLevelOrganizationRoutes,
} from "./organizations";
import { createV2PeopleRoutes } from "./people";

export type { V2Deps, V2Variables } from "./org";
export { DEFAULT_ORGANIZATION_ID, problem, resolveOrganization } from "./org";

/**
 * Root `/api/v2` router.
 *
 * Mounts:
 * - Top-level authenticated routes (`/people/me/organizations`, `/people/me/invitations`)
 * - Public org-scoped `/organizations/:organizationId/deployment` (used before login)
 * - Authenticated org-scoped `/organizations/:organizationId/*` Core routes:
 *   people, organizations/settings/setup-checklist, bots/lifecycle/attention,
 *   conversations/route/threads/attachments/transcriptions/reactions,
 *   models/ai-connection/connections/linked-account-providers.
 *
 * All errors return RFC-9457 `application/problem+json`.
 */
export function createV2Routes(deps: V2Deps) {
  const v2 = new Hono<{ Variables: V2Variables }>();
  const requireV2User = createV2RequireUser(deps.requireUser);

  // Top-level authenticated routes: /api/v2/people/me/organizations, /people/me/invitations
  const topLevel = new Hono<{ Variables: V2Variables }>();
  topLevel.use("*", requireV2User);
  topLevel.route("/", createV2TopLevelOrganizationRoutes(deps));
  v2.route("/people/me", topLevel);

  // Org-scoped routes: /api/v2/organizations/:organizationId/*
  const org = new Hono<{ Variables: V2Variables }>();
  org.use("*", resolveOrganization);
  // Public deployment endpoint (queried before sign-in)
  org.route("/", createV2DeploymentRoute(deps));
  // Everything else under /organizations/:organizationId requires authentication
  org.use("*", requireV2User);
  org.route("/", createV2PeopleRoutes(deps));
  org.route("/", createV2OrganizationRoutes(deps));
  org.route("/", createV2BotRoutes(deps));
  org.route("/", createV2ConversationRoutes(deps));
  org.route("/", createV2ModelAndConnectionRoutes(deps));
  org.all("*", (c) =>
    problem(c, 404, `Endpoint not found: ${c.req.method} ${c.req.path}`, {
      code: "not_found",
    }),
  );
  v2.route("/organizations/:organizationId", org);

  // RFC-9457 fallback for any unmatched /api/v2/* path
  v2.notFound((c) =>
    problem(c, 404, `Endpoint not found: ${c.req.method} ${c.req.path}`, {
      code: "not_found",
    }),
  );

  v2.onError((err, c) => {
    console.error("[api/v2] unhandled error:", err);
    return problem(
      c,
      500,
      err instanceof Error ? err.message : "Internal server error.",
      { code: "internal_error" },
    );
  });

  return v2;
}
