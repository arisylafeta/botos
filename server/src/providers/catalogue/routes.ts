import { Hono, type MiddlewareHandler } from "hono";
import { type AppVariables, requireAdmin } from "../../auth/guards";
import type { ModelCatalogueReader } from "./cache";

/**
 * `GET /api/models`: what the composer's model picker offers.
 * `GET /api/models/available`: the whole listing for an admin choosing the model allowlist.
 */
export function createModelRoutes(
  catalogue: ModelCatalogueReader,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  routes.get("/", async (context) => context.json(await catalogue.read()));
  routes.get("/available", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    return context.json(await catalogue.available());
  });
  return routes;
}
