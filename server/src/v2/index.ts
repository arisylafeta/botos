import { Hono } from "hono";
import { upgradeWebSocket } from "../channels/socket";
import { createV2BotRoutes } from "./bots";
import { createV2CapabilityRoutes } from "./capabilities";
import {
  createV2ComputerRoutes,
  createV2RecorderPublicRoutes,
} from "./computers";
import { createV2ConversationRoutes } from "./conversations";
import { createV2DeliveryRoutes } from "./deliveries";
import { createV2EnterpriseStubRoutes } from "./enterprise-stubs";
import { createV2MemoryRoutes } from "./memory";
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
import { createV2RoutineRoutes } from "./routines";
import { createV2SkillRoutes } from "./skills";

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
 * - Extension routes (T5): skills/apps/grants, memory/learning, routines/goals/tasks,
 *   capabilities/approvals/policies, computers/browsers/components/recorder/credentials,
 *   deliveries/devices/notifications/voice/product-events, and enterprise stubs.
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
  // Recorder routes authenticated by a connect code or Recorder token, not a session
  org.route("/", createV2RecorderPublicRoutes(deps));
  // Everything else under /organizations/:organizationId requires authentication
  org.use("*", requireV2User);
  if (deps.channelEvents) {
    const events = deps.channelEvents;
    org.get(
      "/conversation-events",
      upgradeWebSocket((context) => {
        const { id: userId } = context.var.actor;
        let detach = () => {};
        return {
          onOpen: (_event, ws) => {
            detach = events.register(userId, (payload) => ws.send(payload));
          },
          onClose: () => detach(),
          onError: () => detach(),
        };
      }),
    );
  }
  org.route("/", createV2PeopleRoutes(deps));
  org.route("/", createV2OrganizationRoutes(deps));
  org.route("/", createV2BotRoutes(deps));
  org.route("/", createV2ConversationRoutes(deps));
  org.route("/", createV2ModelAndConnectionRoutes(deps));
  // Extensions (T5)
  org.route("/", createV2SkillRoutes(deps));
  org.route("/", createV2MemoryRoutes(deps));
  org.route("/", createV2RoutineRoutes(deps));
  org.route("/", createV2CapabilityRoutes(deps));
  org.route("/", createV2ComputerRoutes(deps));
  org.route("/", createV2DeliveryRoutes(deps));
  // Enterprise-only modules: typed empty/disabled answers, never a 404
  org.route("/", createV2EnterpriseStubRoutes(deps));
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
