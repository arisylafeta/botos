import { type Context, Hono } from "hono";
import type { AppVariables } from "../../auth/guards";
import {
  GrantBotBodySchema,
  ReplaceBotGrantsSchema,
  readJsonBody,
  readOptionalJsonBody,
} from "../runtime/route-helpers";
import type { BgAgentRegistryStore } from "../store";
import {
  type BgMiddleware,
  type BgRouteApp,
  type BgRouteContext,
  createBodyLimitMiddleware,
  createEnabledGuard,
  parseBodyOrThrow,
  withRouteErrors,
} from "./shared";

const listGrantsForBot = (store: BgAgentRegistryStore) =>
  withRouteErrors(async (context: Context<{ Variables: AppVariables }>) => {
    const botId = context.req.param("botId") ?? "";
    const agents = await store.listGrantsForBot(context.var.actor, botId);
    return context.json({ botId, agents });
  });

const replaceGrantsForBot = (store: BgAgentRegistryStore) =>
  withRouteErrors(async (context: Context<{ Variables: AppVariables }>) => {
    const botId = context.req.param("botId") ?? "";
    const data = parseBodyOrThrow(
      ReplaceBotGrantsSchema,
      await readJsonBody(context),
      "Invalid grants payload.",
    );
    const agents = await store.replaceGrantsForBot(
      context.var.actor,
      botId,
      data.backgroundAgentIds,
    );
    return context.json({ botId, agents });
  });

export function registerBotGrantRoutes(app: BgRouteApp, ctx: BgRouteContext) {
  app.get(
    "/bots/:botId/grants",
    ctx.deps.requireUser,
    listGrantsForBot(ctx.deps.store),
  );
  app.put(
    "/bots/:botId/grants",
    ctx.deps.requireUser,
    ctx.limitBody,
    replaceGrantsForBot(ctx.deps.store),
  );
}

export function registerAgentGrantRoutes(app: BgRouteApp, ctx: BgRouteContext) {
  const { deps, limitBody } = ctx;

  app.get(
    "/:id/grants",
    deps.requireUser,
    withRouteErrors(async (context) => {
      const grants = await deps.store.listGrantsForAgent(
        context.var.actor,
        context.req.param("id"),
      );
      return context.json({ grants });
    }),
  );

  app.get(
    "/:id/grants/:botId",
    deps.requireUser,
    withRouteErrors(async (context) =>
      context.json(
        await deps.store.getGrant(
          context.var.actor,
          context.req.param("id"),
          context.req.param("botId"),
        ),
      ),
    ),
  );

  app.put(
    "/:id/grants/:botId",
    deps.requireUser,
    limitBody,
    withRouteErrors(async (context) => {
      const data = parseBodyOrThrow(
        GrantBotBodySchema,
        await readOptionalJsonBody(context),
        "Invalid grant payload.",
      );
      const grant = await deps.store.grantBot(
        context.var.actor,
        context.req.param("id"),
        context.req.param("botId"),
        { policy: data.policy },
      );
      return context.json({ granted: true, grant });
    }),
  );

  app.delete(
    "/:id/grants/:botId",
    deps.requireUser,
    withRouteErrors(async (context) =>
      context.json(
        await deps.store.revokeBot(
          context.var.actor,
          context.req.param("id"),
          context.req.param("botId"),
        ),
      ),
    ),
  );
}

/** Companion Bot-centric routes mounted at `/api/bots` (`GET|PUT /api/bots/:botId/background-agents`). */
export function createBotBackgroundAgentRoutes(deps: {
  requireUser: BgMiddleware;
  store: BgAgentRegistryStore;
  enabled?: boolean;
}) {
  const app = new Hono<{ Variables: AppVariables }>();

  // Scope middleware strictly so sibling `/api/bots/*` mounts are never shadowed.
  app.use(
    "/:botId/background-agents",
    createEnabledGuard(deps.enabled),
    deps.requireUser,
  );
  app.get("/:botId/background-agents", listGrantsForBot(deps.store));
  app.put(
    "/:botId/background-agents",
    createBodyLimitMiddleware(),
    replaceGrantsForBot(deps.store),
  );
  return app;
}
