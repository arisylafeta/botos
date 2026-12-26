import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";

const GONE_BODY = {
  error:
    "Natural-language app grant drafting has been retired (410 Gone). Configure app tool grants explicitly.",
};

/** 410 Gone tombstone replacing the retired 6th NL policy translator (zero LLM calls). */
export function createAppGrantDraftRoutes(options: {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  store?: unknown;
  complete?: unknown;
  auditStore?: unknown;
  auditReader?: unknown;
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.post(
    "/for/:agentId/apps/:app/grants/draft",
    options.requireUser,
    (c) => c.json(GONE_BODY, 410),
  );
  routes.post(
    "/for/:agentId/apps/:app/grants/replay",
    options.requireUser,
    (c) => c.json(GONE_BODY, 410),
  );
  return routes;
}
