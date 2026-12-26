import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppVariables } from "../../auth/guards";
import type { BgRouteApp, BgRouteContext } from "./shared";

type IngressResponse = {
  status: number;
  body: Record<string, unknown>;
  retryAfterSec?: number;
};

async function runIngress<T>(
  context: Context<{ Variables: AppVariables }>,
  service: T | undefined,
  unconfiguredError: string,
  invoke: (svc: T, rawBody: string) => Promise<IngressResponse>,
) {
  if (!service) return context.json({ error: unconfiguredError }, 503);
  const res = await invoke(service, await context.req.text());
  if (res.retryAfterSec) {
    context.header("Retry-After", String(res.retryAfterSec));
  }
  return context.json(res.body, res.status as ContentfulStatusCode);
}

/** Registers machine-authenticated MCP, Claude hook, and signed webhook ingress routes. */
export function registerIngressRoutes(app: BgRouteApp, ctx: BgRouteContext) {
  const { deps, limitBody } = ctx;
  const mcpMissing = "MCP callback server is not configured.";
  const ingressMissing = "Callback ingress is not configured.";

  app.post("/mcp/connections/:backgroundAgentId", limitBody, (c) =>
    runIngress(c, deps.mcp, mcpMissing, (mcp, rawBody) =>
      mcp.handleConnectionMcp({
        backgroundAgentId: c.req.param("backgroundAgentId"),
        rawBody,
        headers: c.req.raw.headers,
      }),
    ),
  );

  app.post("/mcp/:sessionId", limitBody, (c) =>
    runIngress(c, deps.mcp, mcpMissing, (mcp, rawBody) =>
      mcp.handleSessionMcp({
        sessionId: c.req.param("sessionId"),
        rawBody,
        headers: c.req.raw.headers,
        signal: c.req.raw.signal,
      }),
    ),
  );

  app.post("/hooks/claude/:sessionId/:event", limitBody, (c) =>
    runIngress(c, deps.ingress, ingressMissing, (ingress, rawBody) =>
      ingress.handleClaudeHook({
        sessionId: c.req.param("sessionId"),
        eventName: c.req.param("event"),
        rawBody,
        headers: c.req.raw.headers,
      }),
    ),
  );

  app.post("/callbacks/connections/:backgroundAgentId", limitBody, (c) =>
    runIngress(c, deps.ingress, ingressMissing, (ingress, rawBody) =>
      ingress.handleConnectionWebhook({
        backgroundAgentId: c.req.param("backgroundAgentId"),
        rawBody,
        headers: c.req.raw.headers,
      }),
    ),
  );

  app.post("/callbacks/:sessionId", limitBody, (c) =>
    runIngress(c, deps.ingress, ingressMissing, (ingress, rawBody) =>
      ingress.handleSessionWebhook({
        sessionId: c.req.param("sessionId"),
        rawBody,
        headers: c.req.raw.headers,
      }),
    ),
  );
}
