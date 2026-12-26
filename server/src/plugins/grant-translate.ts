import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import { requireAdmin } from "../auth/guards";
import type { ToolRecord } from "./repos/types";
import type { PluginStore } from "./store";

export type GrantTool = Pick<
  ToolRecord,
  "name" | "ref" | "description" | "effect" | "destructive"
>;

export type GrantApp = { id: string; title: string; tools: GrantTool[] };

const GONE_BODY = {
  error:
    "Natural-language app grant translation has been retired (410 Gone). Configure app tool grants explicitly.",
} as const;

/** 410 Gone tombstone replacing the retired 6th NL policy translator (zero LLM calls). */
export function createAppGrantDraftRoutes(options: {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  store?: PluginStore | unknown;
  complete?: unknown;
  auditStore?: unknown;
  auditReader?: unknown;
}): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();
  const gone = (c: Parameters<typeof requireAdmin>[0]) =>
    requireAdmin(c) ?? c.json(GONE_BODY, 410);
  routes.post(
    "/for/:agentId/apps/:app/grants/translate",
    options.requireUser,
    gone,
  );
  routes.post(
    "/for/:agentId/apps/:app/grants/replay",
    options.requireUser,
    gone,
  );
  return routes;
}
