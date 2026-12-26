import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";

export function createCapabilityChangeRoutes(_options?: unknown) {
  return new Hono<{ Variables: AppVariables }>().all("*", (c) =>
    c.json(
      { error: "Natural-language capability drafting has been removed." },
      410,
    ),
  );
}
