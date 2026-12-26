import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";

export function createNetworkAllowlistRoutes(_options?: unknown) {
  return new Hono<{ Variables: AppVariables }>().all("*", (c) =>
    c.json(
      { error: "Network allowlist translation and replay have been removed." },
      410,
    ),
  );
}
