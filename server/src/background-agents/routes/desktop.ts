import type { Context } from "hono";
import type { AppVariables } from "../../auth/guards";
import type { BackgroundAgentRuntime } from "../runtime";
import {
  DesktopEventSchema,
  handleRouteError,
  readJsonBody,
  verifyDesktopHostToken,
} from "../runtime/route-helpers";
import {
  type BgRouteApp,
  type BgRouteContext,
  parseBodyOrThrow,
} from "./shared";

function requireDesktopRuntime(
  context: Context<{ Variables: AppVariables }>,
  ctx: BgRouteContext,
): { runtime: BackgroundAgentRuntime } | { denied: Response } {
  if (
    !verifyDesktopHostToken(
      ctx.deps.desktopHostToken,
      context.req.header("x-openbot-desktop-host-token"),
    )
  ) {
    return {
      denied: context.json({ error: "Unauthorized desktop host." }, 401),
    };
  }
  if (!ctx.deps.runtime) {
    return { denied: context.json({ error: "Runtime not configured." }, 503) };
  }
  return { runtime: ctx.deps.runtime };
}

/** Registers Desktop bridge outbox polling and event delivery routes. */
export function registerDesktopRoutes(app: BgRouteApp, ctx: BgRouteContext) {
  app.get("/desktop/next", async (context) => {
    const auth = requireDesktopRuntime(context, ctx);
    if ("denied" in auth) return auth.denied;

    const hostId = context.req.query("hostId")?.trim();
    if (!hostId) {
      return context.json(
        { error: "hostId query parameter is required." },
        400,
      );
    }
    const limitRaw = Number.parseInt(context.req.query("limit") ?? "5", 10);
    const commands = await auth.runtime.leaseNextHostCommand({
      hostId,
      limit: Number.isFinite(limitRaw) ? limitRaw : 5,
    });
    return context.json({ commands });
  });

  app.post("/desktop/event", ctx.limitBody, async (context) => {
    const auth = requireDesktopRuntime(context, ctx);
    if ("denied" in auth) return auth.denied;

    try {
      const data = parseBodyOrThrow(
        DesktopEventSchema,
        await readJsonBody(context),
        "Invalid desktop event.",
      );
      return context.json(await auth.runtime.recordHostEvent(data));
    } catch (error) {
      return handleRouteError(context, error);
    }
  });
}
