import type { ConnectionRouteHelpers } from "./connections-shared";
import {
  type PluginRouteContext,
  personRefusal,
  withVendorDeadline,
} from "./context";

export function mountConnectionAccountRoutes(
  ctx: PluginRouteContext,
  helpers: ConnectionRouteHelpers,
) {
  const { routes, store, requireUser, composio } = ctx;
  const { brokeredAccountFor } = helpers;

  routes.get("/servers/:id/accounts", requireUser, async (context) => {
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
    if (resolved.account.holder !== "person") {
      return context.json({ accounts: [], canAddAnother: false });
    }
    try {
      const accounts = await withVendorDeadline(() =>
        store.syncBrokeredAccounts({
          toolkit: resolved.toolkit,
          account: resolved.account,
        }),
      );
      return context.json({
        accounts,
        canAddAnother: Boolean(composio?.broker.accountsOf),
      });
    } catch (error) {
      const refusal = personRefusal(
        error,
        `Couldn't list your ${resolved.title} accounts. Reload the page.`,
      );
      return context.json({ error: refusal.error }, refusal.status);
    }
  });

  routes.post(
    "/servers/:id/accounts/:accountId/default",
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
      if (resolved.account.holder !== "person") {
        return context.json(
          { error: `${resolved.title} uses one shared account.` },
          400,
        );
      }
      const changed = await store.setDefaultBrokeredAccount({
        toolkit: resolved.toolkit,
        userId: resolved.account.userId,
        id: context.req.param("accountId"),
      });
      if (!changed) {
        return context.json(
          { error: "That account isn't connected. Reload the page." },
          404,
        );
      }
      return context.json({ ok: true });
    },
  );

  routes.delete(
    "/servers/:id/accounts/:accountId",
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
      if (resolved.account.holder !== "person") {
        return context.json(
          { error: `${resolved.title} uses one shared account.` },
          400,
        );
      }
      try {
        const ended = await store.disconnectBrokeredAccount({
          toolkit: resolved.toolkit,
          account: resolved.account,
          id: context.req.param("accountId"),
          by: context.var.actor.id,
        });
        if (ended === null) {
          return context.json(
            { error: "That account isn't connected. Reload the page." },
            404,
          );
        }
        if ("only" in ended) {
          return context.json(
            await store.disconnectBrokered({
              toolkit: resolved.toolkit,
              account: resolved.account,
              by: context.var.actor.id,
              reason: "self",
            }),
          );
        }
        return context.json(ended);
      } catch (error) {
        const refusal = personRefusal(
          error,
          "Couldn't disconnect this account. Press Disconnect again. It's safe to repeat. Ask an admin if it keeps happening.",
        );
        return context.json({ error: refusal.error }, refusal.status);
      }
    },
  );
}
