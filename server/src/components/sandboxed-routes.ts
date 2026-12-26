import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import type { SandboxedStore } from "./sandboxed";

const RETIRED_ERROR =
  "Legacy sandboxed components have been retired in favor of Workspace Artifacts (/api/artifacts).";

export function createSandboxedRoutes(
  _store: SandboxedStore,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  return new Hono<{ Variables: AppVariables }>().all("*", requireUser, (c) =>
    c.json({ error: RETIRED_ERROR }, 410),
  );
}
