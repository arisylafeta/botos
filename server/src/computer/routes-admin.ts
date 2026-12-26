import type { Hono, MiddlewareHandler } from "hono";
import { type AuditReader, type AuditStore, recordAuditEvent } from "../audit";
import type { AppVariables } from "../auth/guards";
import { requireAdmin } from "../auth/guards";
import { parseComputerKey } from "./computer-key";
import type { ComputerGateway } from "./gateway";
import { uncheckableRule } from "./policy";
import {
  dryRunAgainstHistory,
  REPLAYABLE_EVENT_TYPES,
  REPLAYABLE_TARGET_TYPES,
} from "./policy-dry-run";
import {
  type PolicyStore,
  parseActionPolicy,
  parsePolicyAuthoring,
  policyChange,
} from "./policy-store";
import {
  act,
  actionFailure,
  actorOf,
  errorBody,
  statusFor,
} from "./route-context";

export type AdminRouteDeps = {
  gateway: ComputerGateway;
  policyStore: PolicyStore;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  auditReader?: AuditReader;
  auditStore?: AuditStore;
};

/**
 * Registers fleet management, per-computer lifecycle, and action policy routes.
 */
export function registerAdminRoutes(
  routes: Hono<{ Variables: AppVariables }>,
  deps: AdminRouteDeps,
) {
  const { gateway, policyStore, requireUser, auditReader, auditStore } = deps;

  /**
   * Every computer in the deployment, addressed deployment-wide alongside `/policy`.
   */
  routes.get("/fleet", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;

    try {
      return context.json(await gateway.computers());
    } catch (error) {
      return context.json(errorBody(error), statusFor(error));
    }
  });

  /**
   * An administrator acting on one computer from the list: stop, reset or update.
   */
  routes.post("/fleet", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    const body = (await context.req.json().catch(() => null)) as {
      action?: unknown;
      computer?: unknown;
      botId?: unknown;
    } | null;
    const key = parseComputerKey(body?.computer);
    if (!key) {
      return context.json(
        { error: "Say which computer: person:<id> or bot:<id>." },
        400,
      );
    }
    if (
      body?.botId !== undefined &&
      (typeof body.botId !== "string" ||
        !body.botId.trim() ||
        body.botId.length > 200)
    ) {
      return context.json({ error: "botId names one Bot." }, 400);
    }
    const target = {
      key,
      ...(typeof body?.botId === "string" ? { botId: body.botId } : {}),
    };
    const actor = actorOf(context.var.actor);
    try {
      switch (body?.action) {
        case "stop":
          return context.json(await gateway.stopTarget(target, actor));
        case "reset":
          return context.json(await gateway.resetTarget(target, actor));
        case "update":
          return context.json(await gateway.updateTarget(key, actor));
        default:
          return context.json(
            { error: "The action is stop, reset or update." },
            400,
          );
      }
    } catch (error) {
      return actionFailure(context, error);
    }
  });

  routes.get("/:botId/computers", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;

    try {
      return context.json(await gateway.computers());
    } catch (error) {
      return context.json(errorBody(error), statusFor(error));
    }
  });

  /** Stop the browser, keep the logins. */
  routes.post("/:botId/computers/stop", (context) =>
    act(context, gateway.seatFor, (seat, actor) =>
      gateway.stopComputer(seat, actor),
    ),
  );

  /** Delete the profile. Every login goes with it, which is the point and also the danger. */
  routes.post("/:botId/computers/reset", (context) =>
    act(context, gateway.seatFor, (seat, actor) =>
      gateway.resetComputer(seat, actor),
    ),
  );

  /** Move the computer onto the image this deployment now runs, keeping files and sign-ins. */
  routes.post("/:botId/computers/update", (context) =>
    act(context, gateway.seatFor, (seat, actor) =>
      gateway.updateComputer(seat, actor),
    ),
  );

  /** The policy, readable and writable by an administrator. */
  routes.get("/policy", requireUser, (context) => {
    const denied = requireAdmin(context);
    return denied ?? context.json({ policy: policyStore.get() });
  });

  routes.put("/policy", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;

    const body = (await context.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const parsed = parseActionPolicy(body);
    if (!parsed.ok) {
      return context.json({ error: parsed.error }, 400);
    }
    const authoring = parsePolicyAuthoring(body?.authoring);
    if (!authoring.ok) {
      return context.json({ error: authoring.error }, 400);
    }
    const before = policyStore.get();
    const broken = uncheckableRule(parsed.policy, before);
    if (broken) {
      return context.json({ error: broken.error, rule: broken.rule }, 400);
    }
    try {
      await policyStore.set(parsed.policy, context.var.actor.email);
    } catch {
      return context.json(
        {
          error:
            "Couldn't save that rule. The previous boundary still applies.",
        },
        503,
      );
    }
    const after = policyStore.get();
    if (auditStore) {
      try {
        await recordAuditEvent(auditStore, {
          eventType: "computer.policy_changed",
          targetType: "policy",
          actorUserId: context.var.actor.id,
          payload: policyChange(
            before,
            after,
            context.var.actor.email,
            authoring.authoring,
          ),
        });
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "policy-change-unrecorded",
            error: String(error),
          }),
        );
        return context.json(
          {
            error:
              "The rule was saved, but Activity couldn't record the change. Save it again to record it.",
          },
          500,
        );
      }
    }
    return context.json({ policy: after });
  });

  /** What would this policy have decided, about actions already on the trail? */
  routes.post("/policy-dry-run", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;

    if (!auditReader) {
      return context.json(
        {
          error:
            "This deployment records no readable trail, so there is no history to test against.",
        },
        501,
      );
    }

    const body = (await context.req.json().catch(() => null)) as {
      policy?: unknown;
      limit?: unknown;
    } | null;
    const parsed = parseActionPolicy(body?.policy);
    if (!parsed.ok) {
      return context.json({ error: parsed.error }, 400);
    }
    const broken = uncheckableRule(parsed.policy, policyStore.get());
    if (broken) {
      return context.json({ error: broken.error, rule: broken.rule }, 400);
    }

    const rawLimit = body?.limit;
    let limit = 200;
    if (rawLimit !== undefined) {
      if (
        typeof rawLimit !== "number" ||
        !Number.isInteger(rawLimit) ||
        rawLimit < 1 ||
        rawLimit > 500
      ) {
        return context.json(
          { error: "limit must be a whole number between 1 and 500." },
          400,
        );
      }
      limit = rawLimit;
    }

    const { events } = await auditReader.list({
      limit,
      eventType: REPLAYABLE_EVENT_TYPES.join(","),
      targetType: REPLAYABLE_TARGET_TYPES.join(","),
    });

    return context.json({
      report: dryRunAgainstHistory(parsed.policy, events),
    });
  });
}
