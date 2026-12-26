import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { BotAccessCheck } from "../agents/profile-policy";
import type { AuditReader, AuditStore } from "../audit";
import type { AppVariables } from "../auth/guards";
import type { BotBrowser } from "../browser/bot-browser";
import { ownsPersonBrowser } from "../browser/person";
import { stampNarrationArrival } from "../browser/routes";
import { DEPLOYMENT_ROUTES } from "./deployment-routes";
import type { ComputerGateway } from "./gateway";
import type { PageFrameStore } from "./page-frames";
import type { PolicyStore } from "./policy-store";
import { registerActionRoutes } from "./routes-actions";
import { registerAdminRoutes } from "./routes-admin";
import { registerControlRoutes } from "./routes-control";
import { registerWorkspaceRoutes } from "./routes-workspace";

export { actorOf } from "./route-context";

const PERSON_BROWSER_READS = new Set(["control", "status", "screenshot"]);

/** Session-guarded Bot computer HTTP routes routed through the policy/audit gateway. */
export function createComputerRoutes(
  gateway: ComputerGateway,
  policyStore: PolicyStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  canUseBot: BotAccessCheck,
  pageFrames?: PageFrameStore,
  auditReader?: AuditReader,
  botBrowser?: BotBrowser,
  auditStore?: AuditStore,
) {
  const routes = new Hono<{ Variables: AppVariables }>();

  if (botBrowser)
    routes.use("/:botId/browser/narration", stampNarrationArrival);

  routes.use("/:botId/*", requireUser, async (context, next) => {
    const botId = context.req.param("botId");
    const path = context.req.path.replace(/\/+$/, "");
    // Single-segment deployment routes (/policy, /fleet, /policy-dry-run) bypass Bot access checks.
    if (botId && DEPLOYMENT_ROUTES.has(botId) && path.endsWith(`/${botId}`)) {
      return next();
    }

    if (botId && isPersonBrowserId(botId)) {
      const route = path.slice(
        path.lastIndexOf(`/${botId}/`) + botId.length + 2,
      );
      return context.req.method === "GET" &&
        PERSON_BROWSER_READS.has(route) &&
        ownsPersonBrowser(context.var.actor, botId)
        ? next()
        : context.json({ error: "There is no such Bot." }, 404);
    }

    if (botId && !(await canUseBot(context.var.actor, botId))) {
      return context.json({ error: "There is no such Bot." }, 404);
    }
    await next();
  });

  if (botBrowser) routes.route("/:botId/browser", botBrowser.routes);

  registerActionRoutes(routes, gateway, pageFrames);
  registerControlRoutes(routes, gateway, botBrowser);
  registerWorkspaceRoutes(routes, gateway, pageFrames);
  registerAdminRoutes(routes, {
    gateway,
    policyStore,
    requireUser,
    auditReader,
    auditStore,
  });

  return routes;
}
