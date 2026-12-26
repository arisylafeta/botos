import { BrokerUnconfiguredError, type GrantState } from "../broker";
import { catalogueEntry } from "../catalogue";
import { type ConnectOrigin, redirectUriFor } from "../oauth";
import { PluginRefusedError } from "../store";
import { mountConnectionAccountRoutes } from "./connections-accounts";
import { mountConnectRoute } from "./connections-connect";
import { createConnectionRouteHelpers } from "./connections-shared";
import { mountVerifyRoute } from "./connections-verify";
import {
  forPerson,
  type PluginRouteContext,
  personRefusal,
  withVendorDeadline,
} from "./context";

export function mountConnectionRoutes(ctx: PluginRouteContext) {
  const {
    routes,
    store,
    requireUser,
    connect,
    composio,
    activeProvider,
    appOfUrl,
  } = ctx;
  const helpers = createConnectionRouteHelpers(ctx);
  const { brokeredAccountFor, consentReturnUrl, startAuthorization } = helpers;

  routes.get("/connections", requireUser, async (context) => {
    const [held, brokered, shared] = await Promise.all([
      store.connectionsFor(context.var.actor.id),
      store.brokeredConnectionsFor(context.var.actor.id),
      store.sharedConnections(),
    ]);
    const connections = [
      ...held.map((row) => ({ ...row, holder: "person" as const })),
      ...brokered.map((row) => ({ ...row, holder: "person" as const })),
      ...shared,
    ].sort((left, right) => {
      if (left.serverId < right.serverId) return -1;
      return left.serverId > right.serverId ? 1 : 0;
    });
    return context.json({
      connections,
      redirectUri: connect?.publicUrl
        ? redirectUriFor(connect.publicUrl)
        : null,
    });
  });

  mountConnectRoute(ctx, helpers);

  routes.get("/servers/:id/grants", requireUser, async (context) => {
    const resolved = await brokeredAccountFor(
      context,
      context.req.param("id"),
      {
        readOnly: true,
      },
    );
    if (resolved.refusal) {
      return context.json(
        { error: resolved.refusal.error },
        resolved.refusal.status,
      );
    }
    const { toolkit, account } = resolved;
    const broker = composio?.broker;
    if (!broker) {
      return context.json(
        {
          error: new BrokerUnconfiguredError(activeProvider, "person").message,
        },
        503,
      );
    }
    let actions: GrantState[];
    try {
      actions = await withVendorDeadline(() =>
        broker.grantsFor({ toolkit, account }),
      );
    } catch {
      actions = [
        {
          action: toolkit,
          state: "unknown",
          reason:
            "Couldn't read what this account allows right now. Try again in a moment.",
        },
      ];
    }
    return context.json({ actions });
  });

  routes.post(
    "/servers/:id/connection/confirm",
    requireUser,
    async (context) => {
      const resolved = await brokeredAccountFor(
        context,
        context.req.param("id"),
      );
      if (resolved.refusal) {
        return context.json(
          { error: resolved.refusal.error },
          resolved.refusal.status,
        );
      }
      try {
        return context.json(
          await store.confirmBrokeredConnection({
            toolkit: resolved.toolkit,
            account: resolved.account,
            by: context.var.actor.id,
          }),
        );
      } catch (error) {
        const refusal = personRefusal(
          error,
          "Couldn't check whether this account is connected. This shows the last answer. Try again, or ask an admin if it keeps happening.",
        );
        return context.json({ error: refusal.error }, refusal.status);
      }
    },
  );

  routes.post(
    "/servers/:id/connection/recheck",
    requireUser,
    async (context) => {
      const resolved = await brokeredAccountFor(
        context,
        context.req.param("id"),
      );
      if (resolved.refusal) {
        return context.json(
          { error: resolved.refusal.error },
          resolved.refusal.status,
        );
      }
      try {
        return context.json(
          await store.recheckBrokeredConnection({
            toolkit: resolved.toolkit,
            account: resolved.account,
            by: context.var.actor.id,
          }),
        );
      } catch (error) {
        const generic =
          "Couldn't check whether this connection still works. This shows the last check. Press Re-check again, or ask an admin if it keeps happening.";
        if (error instanceof PluginRefusedError) {
          return context.json(
            { error: forPerson(error.message, generic) },
            400,
          );
        }
        const refusal = personRefusal(error, generic);
        return context.json({ error: refusal.error }, refusal.status);
      }
    },
  );

  routes.delete("/servers/:id/connection", requireUser, async (context) => {
    const serverId = context.req.param("id");
    const row = await store.serverAddress(serverId);
    const toolkit = row ? appOfUrl(row.url) : null;
    if (!toolkit) {
      const entry = catalogueEntry(serverId);
      const isUserOAuth =
        entry?.auth.kind === "user-oauth" ||
        Boolean(await store.remoteSignIn?.(serverId));
      if (!isUserOAuth) {
        return context.json(
          { error: "That app doesn't connect this way." },
          400,
        );
      }
      try {
        return context.json(
          await store.disconnectUserOAuth({
            serverId,
            userId: context.var.actor.id,
            by: context.var.actor.id,
            reason: "self",
          }),
        );
      } catch (error) {
        const refusal = personRefusal(
          error,
          "Couldn't disconnect this account. Press Disconnect again. It's safe to repeat. Ask an admin if it keeps happening.",
        );
        return context.json({ error: refusal.error }, refusal.status);
      }
    }
    const resolved = await brokeredAccountFor(context, serverId);
    if (resolved.refusal) {
      return context.json(
        { error: resolved.refusal.error },
        resolved.refusal.status,
      );
    }
    try {
      return context.json(
        await store.disconnectBrokered({
          toolkit: resolved.toolkit,
          account: resolved.account,
          by: context.var.actor.id,
          reason: resolved.account.holder === "deployment" ? "admin" : "self",
        }),
      );
    } catch (error) {
      const refusal = personRefusal(
        error,
        "Couldn't disconnect this account. Press Disconnect again. It's safe to repeat. Ask an admin if it keeps happening.",
      );
      return context.json({ error: refusal.error }, refusal.status);
    }
  });

  routes.get(
    "/servers/:id/connection/siblings",
    requireUser,
    async (context) => {
      const serverId = context.req.param("id");
      const row = await store.serverAddress(serverId);
      const toolkit = row ? appOfUrl(row.url) : null;
      if (!toolkit) {
        const isUserOAuth =
          catalogueEntry(serverId)?.auth.kind === "user-oauth" ||
          Boolean(await store.remoteSignIn?.(serverId));
        if (isUserOAuth) {
          return context.json({ siblings: [], unanswered: 0 });
        }
      }
      const resolved = await brokeredAccountFor(context, serverId);
      if (resolved.refusal) {
        return context.json(
          { error: resolved.refusal.error },
          resolved.refusal.status,
        );
      }
      try {
        return context.json(
          await store.siblingApps({
            toolkit: resolved.toolkit,
            account: resolved.account,
          }),
        );
      } catch (error) {
        const refusal = personRefusal(
          error,
          "Couldn't work out which other apps share this connection. Try again.",
        );
        return context.json({ error: refusal.error }, refusal.status);
      }
    },
  );

  mountConnectionAccountRoutes(ctx, helpers);

  routes.post("/servers/:id/authorize", requireUser, async (context) => {
    const serverId = context.req.param("id");
    if (!composio) {
      return context.json(
        {
          error: new BrokerUnconfiguredError(activeProvider, "person").message,
        },
        503,
      );
    }
    const flow = composio.broker.authorizations;
    if (!flow) {
      return context.json(
        {
          error:
            "Apps here connect once, with Connect on the app's page. They aren't authorized one action at a time.",
        },
        503,
      );
    }
    const resolved = await brokeredAccountFor(context, serverId);
    if (resolved.refusal) {
      return context.json(
        { error: resolved.refusal.error },
        resolved.refusal.status,
      );
    }
    const { account, toolkit, title } = resolved;
    const body = await context.req.json().catch(() => null);
    const action =
      body && typeof body === "object" && "action" in body
        ? (body as { action: unknown }).action
        : undefined;
    if (
      typeof action !== "string" ||
      !(await store.serverPublishesAction(serverId, action))
    ) {
      return context.json(
        { error: `${title} has no action by that name.` },
        400,
      );
    }
    if (!connect?.appUrl) {
      return context.json(
        {
          error:
            "Connecting apps isn't set up yet. Ask an admin to set SUPABOTS_APP_URL.",
        },
        503,
      );
    }
    const returnTo: ConnectOrigin =
      context.req.query("returnTo") === "admin"
        ? "admin"
        : context.req.query("returnTo") === "popup" ||
            context.req.query("popup") === "1"
          ? "popup"
          : "settings";
    const back = consentReturnUrl(
      connect.appUrl,
      serverId,
      returnTo,
      "Couldn't build the address to bring you back to, so nothing was started.",
      context.req.query("from") === "desktop",
    );
    if ("refusal" in back) {
      return context.json({ error: back.refusal.error }, back.refusal.status);
    }
    return startAuthorization(context, {
      broker: composio.broker,
      serverId,
      account,
      toolkit,
      action,
      returnUrl: back.returnUrl,
    });
  });

  routes.delete("/servers/:id/authorize", requireUser, async (context) => {
    const serverId = context.req.param("id");
    const actorId = context.var.actor.id;
    const attempt = await store.authorizationAttemptFor(actorId);
    if (attempt && attempt.serverId === serverId) {
      const cancelled = await store.discardAuthorizationAttempt({
        actorId,
        createdAt: attempt.createdAt,
      });
      if (cancelled) {
        await store.recordAuthorizationCancelled({ actorId, attempt });
      } else if (
        (await store.settledAuthorizationOutcome({
          actorId,
          createdAt: attempt.createdAt,
        })) === "completed"
      ) {
        return context.json(
          {
            error:
              "That authorization finished before it could be cancelled, so the account is connected. Disconnect it if you didn't mean to connect it.",
          },
          409,
        );
      }
      return context.json({ cancelled });
    }
    const resolved = await brokeredAccountFor(context, serverId);
    if (resolved.refusal) {
      return context.json(
        { error: resolved.refusal.error },
        resolved.refusal.status,
      );
    }
    return context.json({ cancelled: false });
  });

  mountVerifyRoute(ctx, helpers);
}
