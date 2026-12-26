import { requireAdmin } from "../../auth/guards";
import type { OwnerGrants } from "../app-access";
import {
  approveOwnersSharedUse,
  ownerAppsAllowed,
  ownerGrantRefusal,
  withdrawOwnersSharedUse,
} from "../owner-grants";
import type { AppAccessRequestRecord } from "../plugin-store/app-access";
import {
  createAppAccessRouteHelpers,
  MAX_NAME,
  MAX_PENDING_REQUESTS,
} from "./app-access-helpers";
import type { PluginRouteContext } from "./context";

export { MAX_PENDING_REQUESTS };

export function mountAppAccessRoutes(ctx: PluginRouteContext) {
  const { routes, store, requireUser, canUseBot, shared, actorEmail } = ctx;
  const {
    composioConfigured,
    directory,
    sharedAudience,
    refused,
    carryOut,
    requestable,
    ownersApp,
  } = createAppAccessRouteHelpers(ctx);

  routes.get("/for/:agentId/apps", requireUser, async (context) => {
    const agentId = context.req.param("agentId");
    if (!(await canUseBot(context.var.actor, agentId))) {
      return context.json({ error: "There is no such Bot." }, 404);
    }
    return context.json({
      apps: await store.appAccessForBot({
        userId: context.var.actor.id,
        agentId,
        composioConfigured,
        directory,
        sharedAudience,
        ownerGrantsAllowed: await ownerAppsAllowed(context.var.actor.id),
      }),
    });
  });

  routes.get("/for/:agentId/apps/:app", requireUser, async (context) => {
    const agentId = context.req.param("agentId");
    if (!(await canUseBot(context.var.actor, agentId))) {
      return context.json({ error: "There is no such Bot." }, 404);
    }
    const app = context.req.param("app");
    const inspected =
      app.length > MAX_NAME
        ? null
        : await store.inspectApp({
            app,
            agentId,
            userId: context.var.actor.id,
            composioConfigured,
            directory,
            sharedAudience,
            ownerGrantsAllowed: await ownerAppsAllowed(context.var.actor.id),
          });
    if (!inspected) {
      return context.json({ error: `Supabots has no app called ${app}.` }, 404);
    }
    return context.json({ app: inspected.access });
  });

  routes.post("/access-requests", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      agentId?: unknown;
      app?: unknown;
    } | null;
    const asked = await requestable(context, body?.agentId, body?.app);
    if (asked instanceof Response) return asked;
    const { agentId, access, requestKind } = asked;
    if (
      !access.request &&
      (await store.countPendingAppAccessRequests(context.var.actor.id)) >=
        MAX_PENDING_REQUESTS
    ) {
      return refused(context, {
        app: access.key,
        bot: agentId,
        reason: "too_many_pending",
        kind: requestKind,
        error: `You already have ${MAX_PENDING_REQUESTS} requests waiting for an admin. Withdraw one, or wait for an answer, then ask again.`,
        status: 429,
      });
    }
    const filed = await store.fileAppAccessRequest({
      requestedBy: context.var.actor.id,
      agentId,
      appKey: access.key,
      appTitle: access.displayName,
      kind: requestKind,
    });
    return context.json(filed, filed.created ? 201 : 200);
  });

  routes.post(
    "/for/:agentId/apps/:app/approve",
    requireUser,
    async (context) => {
      const forbidden = requireAdmin(context);
      if (forbidden) return forbidden;
      const asked = await requestable(
        context,
        context.req.param("agentId"),
        context.req.param("app"),
      );
      if (asked instanceof Response) return asked;
      const { agentId, access, requestKind } = asked;
      const by = context.var.actor.id;
      const filed = await store.fileAppAccessRequest({
        requestedBy: by,
        agentId,
        appKey: access.key,
        appTitle: access.displayName,
        kind: requestKind,
      });
      const claimed = await store.claimAppAccessRequest({
        id: filed.request.id,
        by,
      });
      if (!claimed) {
        return refused(context, {
          app: access.key,
          request: filed.request.id,
          bot: agentId,
          kind: requestKind,
          reason: "already_resolved",
          error: "That request has already been answered.",
          status: 409,
        });
      }
      const done = { carriedOut: false };
      try {
        return await carryOut(context, claimed, undefined, done, true);
      } finally {
        if (!done.carriedOut) {
          await store.releaseAppAccessRequest({ id: claimed.id, by });
          const withdrawn = filed.created
            ? await store.closeAppAccessRequest({
                id: claimed.id,
                status: "cancelled",
                by,
                requestedBy: by,
              })
            : null;
          if (withdrawn) {
            await store.recordAppAccessEvent({
              eventType: "app_access.cancelled",
              targetId: withdrawn.appKey,
              actorUserId: by,
              payload: {
                request: withdrawn.id,
                app: withdrawn.appKey,
                bot: withdrawn.agentId,
                kind: withdrawn.kind,
                direct: true,
              },
            });
          }
        }
      }
    },
  );

  routes.post("/for/:agentId/apps/:app/give", requireUser, async (context) => {
    const found = await ownersApp(context);
    if (found instanceof Response) return found;
    const { agentId, inspected } = found;
    const { access } = inspected;
    const deny = (reason: string, error: string, status: 403 | 409) =>
      refused(context, {
        app: access.key,
        bot: agentId,
        reason,
        error,
        status,
      });
    const refusal = await ownerGrantRefusal(
      store,
      context.var.actor.id,
      agentId,
      inspected,
    );
    if (refusal) return deny("owner_grant_refused", refusal, 403);
    const serverId = inspected.answeringId ?? "";
    const approveShared = async () => {
      if (shared) {
        await approveOwnersSharedUse(store, shared.use, {
          botId: agentId,
          serverId,
          ownerId: context.var.actor.id,
        });
      }
    };
    if (access.granted) {
      if (access.givenByOwner) await approveShared();
      return context.json({ granted: [] });
    }
    let tools = await store.appTools(serverId);
    if (
      tools.length === 0 &&
      !access.needsConnect &&
      typeof store.refreshTools === "function"
    ) {
      try {
        await store.refreshTools(serverId, context.var.actor.id);
        tools = await store.appTools(serverId);
      } catch {}
    }
    if (tools.length === 0) {
      return deny(
        "no_tools",
        `${access.displayName} has nothing to give yet. Ask an admin to refresh it.`,
        409,
      );
    }
    const refs = tools.map((tool) => tool.ref);
    for (const ref of refs) {
      await store.grant("mcp", ref, agentId, actorEmail(context), "owner");
    }
    await store.recordAppAccessEvent({
      eventType: "app_access.owner_granted",
      targetId: access.key,
      actorUserId: context.var.actor.id,
      payload: { app: access.key, bot: agentId, refs },
    });
    await approveShared();
    return context.json({ granted: refs });
  });

  routes.delete(
    "/for/:agentId/apps/:app/give",
    requireUser,
    async (context) => {
      const found = await ownersApp(context);
      if (found instanceof Response) return found;
      const { agentId, inspected } = found;
      if ((await store.agentOwner(agentId)) !== context.var.actor.id) {
        return refused(context, {
          app: inspected.access.key,
          bot: agentId,
          reason: "owner_revoke_refused",
          error: "You can only change apps on Bots you own.",
          status: 403,
        });
      }
      const ids = [
        ...new Set([
          inspected.access.key,
          ...inspected.rowIds,
          ...(inspected.answeringId ? [inspected.answeringId] : []),
        ]),
      ];
      const refs = await store.revokeOwnerGrants(
        ids,
        agentId,
        actorEmail(context),
      );
      if (refs.length > 0) {
        await store.recordAppAccessEvent({
          eventType: "app_access.owner_revoked",
          targetId: inspected.access.key,
          actorUserId: context.var.actor.id,
          payload: { app: inspected.access.key, bot: agentId, refs },
        });
      }
      if (shared && inspected.answeringId) {
        await withdrawOwnersSharedUse(store, shared.use, {
          serverId: inspected.answeringId,
          botId: agentId,
          actorId: context.var.actor.id,
          why: "owner_took_back",
        });
      }
      return context.json({ revoked: refs });
    },
  );

  routes.get("/giveable", requireUser, async (context) => {
    if (!(await ownerAppsAllowed(context.var.actor.id))) {
      return context.json({ apps: [] });
    }
    return context.json({
      apps: await store.giveableApps({
        userId: context.var.actor.id,
        composioConfigured,
      }),
    });
  });

  routes.put("/servers/:id/owner-grants", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;
    const body = (await context.req.json().catch(() => null)) as {
      ownerGrants?: unknown;
    } | null;
    const value = body?.ownerGrants;
    if (value !== null && value !== "any" && value !== "admin") {
      return context.json(
        { error: "Choose any, admin, or null for the default." },
        400,
      );
    }
    const changed = await store.setOwnerGrants({
      serverId: context.req.param("id"),
      ownerGrants: value as OwnerGrants | null,
      by: actorEmail(context),
    });
    if (!changed) {
      return context.json({ error: "That app hasn't been added." }, 404);
    }
    if (value !== "any" && shared) {
      await withdrawOwnersSharedUse(store, shared.use, {
        serverId: context.req.param("id"),
        actorId: context.var.actor.id,
        why: "owner_grants_changed",
      });
    }
    return context.json({ ok: true });
  });

  routes.get("/access-requests/mine", requireUser, async (context) =>
    context.json({
      requests: await store.pendingAppAccessRequests({
        requestedBy: context.var.actor.id,
      }),
    }),
  );

  routes.delete("/access-requests/:id", requireUser, async (context) => {
    const id = context.req.param("id");
    const closed = await store.closeAppAccessRequest({
      id,
      status: "cancelled",
      by: context.var.actor.id,
      requestedBy: context.var.actor.id,
    });
    if (!closed) {
      const existing = await store.appAccessRequest(id);
      const mine = existing?.requestedBy === context.var.actor.id;
      return refused(context, {
        app: mine ? (existing?.appKey ?? "") : "",
        request: id,
        reason: mine ? "already_resolved" : "no_such_request",
        error: mine
          ? "That request has already been answered."
          : "There is no such request.",
        status: mine ? 409 : 404,
      });
    }
    await store.recordAppAccessEvent({
      eventType: "app_access.cancelled",
      targetId: closed.appKey,
      actorUserId: context.var.actor.id,
      payload: {
        request: closed.id,
        app: closed.appKey,
        bot: closed.agentId,
        kind: closed.kind,
      },
    });
    return context.json({ request: closed });
  });

  routes.get("/access-requests", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;
    const all = await store.pendingAppAccessRequests({});
    const byApp: Record<string, number> = {};
    for (const request of all) {
      byApp[request.appKey] = (byApp[request.appKey] ?? 0) + 1;
    }
    const app = context.req.query("app")?.trim();
    return context.json({
      requests: app ? all.filter((request) => request.appKey === app) : all,
      counts: { total: all.length, byApp },
    });
  });

  routes.post("/access-requests/:id/approve", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;
    const id = context.req.param("id");
    const body = (await context.req.json().catch(() => null)) as {
      refs?: unknown;
    } | null;
    if (
      body?.refs !== undefined &&
      (!Array.isArray(body.refs) ||
        body.refs.some((ref) => typeof ref !== "string"))
    ) {
      return context.json({ error: "Tools must be a list of refs." }, 400);
    }
    const chosen = body?.refs as string[] | undefined;
    const claimed = await store.claimAppAccessRequest({
      id,
      by: context.var.actor.id,
    });
    if (!claimed) {
      const existing = await store.appAccessRequest(id);
      return refused(context, {
        app: existing?.appKey ?? "",
        request: id,
        reason: existing ? "already_resolved" : "no_such_request",
        error: existing
          ? "That request has already been answered."
          : "There is no such request.",
        status: existing ? 409 : 404,
      });
    }
    const done = { carriedOut: false };
    try {
      return await carryOut(context, claimed, chosen, done);
    } finally {
      if (!done.carriedOut) {
        await store.releaseAppAccessRequest({ id, by: context.var.actor.id });
      }
    }
  });

  routes.post("/access-requests/:id/dismiss", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;
    const id = context.req.param("id");
    const closed: AppAccessRequestRecord | null =
      await store.closeAppAccessRequest({
        id,
        status: "dismissed",
        by: context.var.actor.id,
      });
    if (!closed) {
      const existing = await store.appAccessRequest(id);
      return refused(context, {
        app: existing?.appKey ?? "",
        request: id,
        reason: existing ? "already_resolved" : "no_such_request",
        error: existing
          ? "That request has already been answered."
          : "There is no such request.",
        status: existing ? 409 : 404,
      });
    }
    await store.recordAppAccessEvent({
      eventType: "app_access.dismissed",
      targetId: closed.appKey,
      actorUserId: context.var.actor.id,
      payload: {
        request: closed.id,
        app: closed.appKey,
        bot: closed.agentId,
        kind: closed.kind,
      },
    });
    return context.json({ request: closed });
  });
}
