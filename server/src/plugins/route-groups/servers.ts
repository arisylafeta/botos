import { requireAdmin } from "../../auth/guards";
import { reasonWithoutStatement } from "../../db/query-failure";
import { BROKERED_PROFILE } from "../access";
import { brokerSentence, schemeKind } from "../broker";
import {
  CATALOGUE,
  catalogueEntry,
  offeredHere,
  summaryFor,
} from "../catalogue";
import { vendorSentence } from "../composio";
import { redirectUriFor } from "../oauth";
import { ALWAYS_ON_REFUSAL, isAlwaysOn } from "../personal-defaults";
import { asAccountMode } from "../shared-accounts";
import { asSharedUseApproval, type SharedUseApproval } from "../shared-use";
import {
  CatalogueEntryUnknownError,
  CustomServerRefusedError,
  deploymentFaultSentence,
  isDeploymentFault,
} from "../store";
import { brokerRefusal, type PluginRouteContext } from "./context";
import {
  addressRefusalFor,
  mountCustomServerRoutes,
  serverIdFor,
} from "./servers-custom";

export { addressRefusalFor, serverIdFor };

export function mountServerRoutes(ctx: PluginRouteContext) {
  const {
    routes,
    store,
    requireUser,
    connect,
    composio,
    shared,
    activeProvider,
    activeVendor,
    appOfUrl,
    actorEmail,
    skillActor,
  } = ctx;

  routes.get("/", requireUser, async (context) => {
    const servers = await store.listServers();
    const added = new Set(servers.map((server) => server.id));
    return context.json({
      catalogue: CATALOGUE.filter(
        (entry) => offeredHere(entry) || added.has(entry.key),
      ).map((entry) => ({
        key: entry.key,
        title: entry.title,
        vendor: entry.vendor,
        summary: summaryFor(entry),
        docsUrl: entry.docsUrl,
        auth: entry.auth.kind,
        perInstance: entry.host === null,
        oneStep:
          entry.host !== null &&
          (entry.auth.kind === "none" ||
            entry.auth.kind === "builtin" ||
            (entry.auth.kind === "user-oauth" &&
              entry.auth.clientRegistration === "dynamic")),
      })),
      botsMayCallBack: connect?.botsMayCallBack === true,
      composioConfigured: Boolean(composio),
      authorizesPerAction: Boolean(composio?.broker.authorizations),
      provider: activeProvider,
      servers,
      skills: await store.listSkills(skillActor(context)),
      redirectUri: connect?.publicUrl
        ? redirectUriFor(connect.publicUrl)
        : null,
    });
  });

  routes.post("/servers", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;
    const body = (await context.req.json().catch(() => null)) as {
      key?: unknown;
      instanceHost?: unknown;
      credentialId?: unknown;
    } | null;
    const key = typeof body?.key === "string" ? body.key.trim() : "";
    if (!key) {
      return context.json({ error: "A catalogue key is required." }, 400);
    }
    if (
      body?.instanceHost !== undefined &&
      (typeof body.instanceHost !== "string" || !body.instanceHost.trim())
    ) {
      return context.json(
        { error: "An instance host must be a non-empty string." },
        400,
      );
    }
    if (
      body?.credentialId !== undefined &&
      (typeof body.credentialId !== "string" || !body.credentialId.trim())
    ) {
      return context.json(
        { error: "A credential id must be a non-empty string." },
        400,
      );
    }
    try {
      const server = await store.addServer({
        key,
        instanceHost:
          typeof body?.instanceHost === "string"
            ? body.instanceHost.trim()
            : undefined,
        credentialId:
          typeof body?.credentialId === "string"
            ? body.credentialId.trim()
            : undefined,
        by: actorEmail(context),
      });
      return context.json({ server });
    } catch (error) {
      if (
        error instanceof CatalogueEntryUnknownError ||
        error instanceof CustomServerRefusedError
      ) {
        return context.json({ error: error.message }, 400);
      }
      if (isDeploymentFault(error)) {
        return context.json({ error: deploymentFaultSentence(error) }, 409);
      }
      throw error;
    }
  });

  mountCustomServerRoutes(ctx);

  routes.post("/servers/:id/oauth-client", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;
    const body = (await context.req.json().catch(() => null)) as {
      clientId?: unknown;
      clientSecret?: unknown;
    } | null;
    if (
      typeof body?.clientId !== "string" ||
      typeof body.clientSecret !== "string" ||
      !body.clientId.trim() ||
      !body.clientSecret.trim()
    ) {
      return context.json(
        { error: "A client id and a client secret are both required." },
        400,
      );
    }
    try {
      await store.registerOAuthClient({
        serverId: context.req.param("id"),
        client: {
          clientId: body.clientId.trim(),
          clientSecret: body.clientSecret.trim(),
        },
        by: actorEmail(context),
      });
      return context.json({ ok: true });
    } catch (error) {
      if (
        error instanceof CatalogueEntryUnknownError ||
        error instanceof CustomServerRefusedError
      ) {
        return context.json({ error: error.message }, 400);
      }
      if (isDeploymentFault(error)) {
        return context.json({ error: deploymentFaultSentence(error) }, 409);
      }
      throw error;
    }
  });

  routes.delete("/servers/:id", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;
    const serverId = context.req.param("id");
    if (isAlwaysOn(serverId)) {
      return context.json({ error: ALWAYS_ON_REFUSAL }, 403);
    }
    const wasShared =
      shared !== undefined &&
      (await store.serverAddress(serverId))?.accountMode === "shared";
    try {
      await store.removeServer(serverId, actorEmail(context));
    } catch (error) {
      if (isDeploymentFault(error)) {
        return context.json({ error: deploymentFaultSentence(error) }, 409);
      }
      if (brokerSentence(error) === null && vendorSentence(error) === null) {
        console.error(
          JSON.stringify({
            type: "mcp-server-not-removed",
            server: serverId,
            note: `Removing a server failed for a reason neither this deployment nor ${activeVendor} put a sentence to. The administrator was answered 502 with the generic sentence, and the server row is still there.`,
            error: reasonWithoutStatement(error),
          }),
        );
      }
      const refusal = brokerRefusal(
        error,
        `Couldn't finish removing this app, and no reason was given. It's still here. Press Remove again. It's safe to repeat. Check ${BROKERED_PROFILE[activeProvider].envVar} if it keeps happening.`,
      );
      return context.json({ error: refusal.error }, refusal.status);
    }
    if (wasShared) {
      try {
        await shared?.modes.forgetRule(serverId, context.var.actor.id);
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "shared-rule-not-forgotten",
            server: serverId,
            note: "An app was removed, at the vendor and here, and its ask-before-write rule could not be retired afterwards. The administrator was answered ok, because the removal is done and cannot be repeated; the rule is still standing.",
            error: reasonWithoutStatement(error),
          }),
        );
      }
    }
    return context.json({ ok: true });
  });

  routes.put("/servers/:id/account-mode", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;
    if (!shared) {
      return context.json(
        { error: "Shared accounts are not available on this deployment." },
        503,
      );
    }
    const body = (await context.req.json().catch(() => null)) as {
      mode?: unknown;
      confirm?: unknown;
      approvals?: unknown;
    } | null;
    const mode = asAccountMode(body?.mode);
    if (!mode) {
      return context.json({ error: "Choose personal or shared." }, 400);
    }
    const serverId = context.req.param("id");
    const row = await store.serverAddress(serverId);
    if (!row || !appOfUrl(row.url)) {
      return context.json(
        { error: "That app is not reached through a broker." },
        400,
      );
    }
    if (schemeKind(row.authScheme) === "none") {
      return context.json(
        {
          error: `${row.title} needs no account, so there is nothing to share.`,
        },
        400,
      );
    }
    const approvals: Record<string, SharedUseApproval> = {};
    if (body?.approvals && typeof body.approvals === "object") {
      for (const [botId, value] of Object.entries(
        body.approvals as Record<string, unknown>,
      )) {
        const approval = asSharedUseApproval(value);
        if (!approval) {
          return context.json(
            {
              error: `The approval for ${botId} is not one this deployment can read.`,
            },
            400,
          );
        }
        approvals[botId] = approval;
      }
    }
    try {
      const result = await shared.modes.switchMode({
        serverId,
        mode,
        by: context.var.actor.id,
        confirm: body?.confirm === true,
        approvals,
      });
      if ("failures" in result) {
        return context.json(
          {
            ...result,
            error: result.failures.map((failure) => failure.error).join(" "),
          },
          502,
        );
      }
      return context.json(result);
    } catch (error) {
      const refusal = brokerRefusal(
        error,
        "The switch did not finish, and nothing was changed.",
      );
      return context.json({ error: refusal.error }, refusal.status);
    }
  });

  routes.post("/servers/:id/refresh", requireUser, async (context) => {
    const serverId = context.req.param("id");
    const isAdmin = context.var.actor.role === "admin";
    if (!isAdmin) {
      const isUserOAuth =
        catalogueEntry(serverId)?.auth.kind === "user-oauth" ||
        Boolean(await store.remoteSignIn?.(serverId));
      const connected =
        isUserOAuth &&
        typeof store.connectionsFor === "function" &&
        (await store.connectionsFor(context.var.actor.id)).some(
          (row) => row.serverId === serverId && !row.revoked,
        );
      if (!connected) {
        const forbidden = requireAdmin(context);
        if (forbidden) return forbidden;
      }
    }
    try {
      const result = await store.refreshTools(serverId, context.var.actor.id);
      const servers = await store.listServers();
      return context.json({
        tools: result.tools,
        server: servers.find((server) => server.id === serverId),
      });
    } catch (error) {
      if (error instanceof CatalogueEntryUnknownError) {
        return context.json({ error: error.message }, 404);
      }
      if (isDeploymentFault(error)) {
        if (!isAdmin) {
          return context.json(
            {
              error:
                "Couldn't refresh tools for this app right now. Ask an admin to check the server.",
            },
            500,
          );
        }
        return context.json({ error: deploymentFaultSentence(error) }, 409);
      }
      throw error;
    }
  });
}
