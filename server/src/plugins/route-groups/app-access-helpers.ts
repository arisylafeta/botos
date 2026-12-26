import type { Context } from "hono";
import type { AppVariables } from "../../auth/guards";
import { appsPage, currentEdition } from "../../edition";
import { BROKERED_PROFILE, type BrokerProvider } from "../access";
import type {
  AppAccess,
  AppAccessRequestKind,
  Unavailable,
} from "../app-access";
import type { CatalogueEntry } from "../catalogue";
import { ownerAppsAllowed } from "../owner-grants";
import type {
  AppAccessRequestRecord,
  AppDirectory,
} from "../plugin-store/app-access";
import {
  CatalogueEntryUnknownError,
  CustomServerRefusedError,
  deploymentFaultSentence,
  isDeploymentFault,
} from "../store";
import { enableComposioApp } from "./composio-apps";
import type { PluginRouteContext } from "./context";
import { sharedGrantApproval } from "./grants";

export type AppAccessRouteContext = Context<{ Variables: AppVariables }>;

export const MAX_NAME = 200;
export const MAX_PENDING_REQUESTS = 20;

function adminInputFor(entry: CatalogueEntry): string | null {
  if (entry.host === null) return `the address of your ${entry.title} instance`;
  if (entry.auth.kind === "deployment-bearer") {
    return "the token it is reached with";
  }
  if (
    entry.auth.kind === "user-oauth" &&
    entry.auth.clientRegistration !== "dynamic"
  ) {
    return "an OAuth client registered with the vendor";
  }
  return null;
}

function unavailableSentence(
  reason: Unavailable,
  title: string,
  provider: BrokerProvider,
  again = "approve this request again",
): string {
  switch (reason) {
    case "absent":
      return `${title} can't be turned on from here.`;
    case "composio_unconfigured":
      return `${title} can't be connected until ${BROKERED_PROFILE[provider].envVar} is set. Set it, then ${again}.`;
    case "scheme_unreadable":
      return `${title} is turned on, but Supabots can't read how it connects. Remove it and turn it on again under ${appsPage()}, then ${again}.`;
    case "oauth_client_missing":
      return `${title} has no OAuth client yet. Register one on its page under ${appsPage()}, then ${again}.`;
    case "token_missing":
      return `${title} has no token yet. Add one on its page under ${appsPage()}, then ${again}.`;
  }
}

export function createAppAccessRouteHelpers({
  store,
  canUseBot,
  composio,
  shared,
  actorEmail,
  activeProvider,
  activeVendor,
}: PluginRouteContext) {
  const composioConfigured = Boolean(composio);
  const directory: AppDirectory | undefined = composio
    ? () => composio.broker.listApps()
    : undefined;
  const sharedAudience = shared?.use.admitsPerson;

  const refused = async (
    context: AppAccessRouteContext,
    input: {
      app: string;
      reason: string;
      error: string;
      status: 400 | 403 | 404 | 409 | 429 | 502 | 503;
      request?: string;
      bot?: string | null;
      kind?: string;
    },
  ) => {
    await store.recordAppAccessEvent({
      eventType: "app_access.refused",
      targetId: input.app,
      actorUserId: context.var.actor.id,
      payload: {
        app: input.app,
        reason: input.reason,
        ...(input.request ? { request: input.request } : {}),
        ...(input.bot !== undefined ? { bot: input.bot } : {}),
        ...(input.kind ? { kind: input.kind } : {}),
      },
    });
    return context.json({ error: input.error }, input.status);
  };

  const toolsComeWithSignIn = async (
    app: string,
    agentId: string,
    context: AppAccessRouteContext,
  ): Promise<boolean> => {
    if (currentEdition() !== "personal") return false;
    const mine = await store.inspectApp({
      app,
      agentId,
      userId: context.var.actor.id,
      composioConfigured,
      directory,
    });
    return (
      mine?.access.account === "personal" &&
      (mine.access.connect === "oauth" || mine.access.connect === "consent") &&
      mine.access.connectedAt === null
    );
  };

  const carryOut = async (
    context: AppAccessRouteContext,
    request: AppAccessRequestRecord,
    chosen: string[] | undefined,
    done: { carriedOut: boolean },
    direct = false,
  ): Promise<Response> => {
    const deny = (
      reason: string,
      error: string,
      status: 400 | 404 | 409 | 502 | 503,
    ) =>
      refused(context, {
        app: request.appKey,
        request: request.id,
        bot: request.agentId,
        kind: request.kind,
        reason,
        error,
        status,
      });
    const inspect = () =>
      store.inspectApp({
        app: request.appKey,
        agentId: request.agentId ?? "",
        userId: null,
        composioConfigured,
        directory,
      });
    const again = direct ? "try again" : "approve this request again";
    let inspected = await inspect();
    if (!inspected) {
      return deny(
        "no_such_app",
        `${request.appTitle} isn't available anymore.`,
        409,
      );
    }
    let enabled = false;
    if (request.kind !== "connect_shared" && inspected.unavailable) {
      const title = inspected.access.displayName;
      if (inspected.unavailable !== "absent") {
        return deny(
          inspected.unavailable,
          unavailableSentence(
            inspected.unavailable,
            title,
            activeProvider,
            again,
          ),
          inspected.unavailable === "composio_unconfigured" ? 503 : 409,
        );
      }
      if (inspected.toolkit) {
        if (!composio) {
          return deny(
            "composio_unconfigured",
            unavailableSentence(
              "composio_unconfigured",
              title,
              activeProvider,
              again,
            ),
            503,
          );
        }
        const outcome = await enableComposioApp(
          { store, composio, activeProvider, activeVendor },
          inspected.toolkit,
          actorEmail(context),
        );
        if (!outcome.ok) {
          return deny("enable_failed", outcome.error, outcome.status);
        }
      } else if (inspected.entry) {
        const needed = adminInputFor(inspected.entry);
        if (needed) {
          return deny(
            "needs_admin_input",
            `${title} needs ${needed}. Add it on its page under ${appsPage()}, then ${again}.`,
            409,
          );
        }
        try {
          await store.addServer({
            key: inspected.entry.key,
            by: actorEmail(context),
          });
        } catch (error) {
          if (
            error instanceof CatalogueEntryUnknownError ||
            error instanceof CustomServerRefusedError
          ) {
            return deny("enable_failed", error.message, 400);
          }
          if (isDeploymentFault(error)) {
            return deny("enable_failed", deploymentFaultSentence(error), 409);
          }
          throw error;
        }
      } else {
        return deny(
          "absent",
          unavailableSentence("absent", title, activeProvider),
          409,
        );
      }
      enabled = true;
      inspected = await inspect();
      if (!inspected || inspected.unavailable) {
        return deny(
          "enable_failed",
          `${title} was turned on but still can't be used. Open its page under ${appsPage()} to see why.`,
          409,
        );
      }
    }
    let granted: string[] = [];
    if (
      request.kind !== "connect_shared" &&
      request.agentId &&
      !inspected.access.granted
    ) {
      const agentId = request.agentId;
      const serverId = inspected.answeringId;
      const name = inspected.access.displayName;
      if (!(await store.agentIsRegistered(agentId)) || !serverId) {
        return deny("no_such_bot", "That Bot is no longer here.", 409);
      }
      let tools = await store.appTools(serverId);
      if (tools.length === 0) {
        await store.refreshTools(serverId, context.var.actor.id);
        tools = await store.appTools(serverId);
      }
      if (
        tools.length > 0 ||
        !(await toolsComeWithSignIn(request.appKey, agentId, context))
      ) {
        const advertised = tools.map((tool) => tool.ref);
        const refs = chosen ?? advertised;
        const outside = refs.filter((ref) => !advertised.includes(ref));
        if (outside.length > 0) {
          return deny(
            "refs_outside_app",
            `${outside.join(", ")} ${outside.length === 1 ? "is" : "are"} not among ${name}'s tools.`,
            400,
          );
        }
        if (advertised.length === 0) {
          return deny(
            "no_tools",
            `${name} has no tools to give yet. Open its page under ${appsPage()} to see why, then ${again}.`,
            409,
          );
        }
        if (refs.length === 0) {
          return deny(
            "no_tools_selected",
            `Choose at least one of ${name}'s actions to give this Bot.`,
            400,
          );
        }
        for (const ref of refs) {
          await store.grant("mcp", ref, agentId, actorEmail(context));
        }
        const sharedDecision = await sharedGrantApproval(
          { store, shared },
          refs[0] ?? "",
          agentId,
          undefined,
        );
        if (
          sharedDecision !== "unreadable" &&
          sharedDecision.approval &&
          shared
        ) {
          await shared.use.setApproval({
            botId: agentId,
            serverId: sharedDecision.appId,
            approval: sharedDecision.approval,
            by: context.var.actor.id,
          });
        }
        granted = refs;
      }
    }
    if (
      request.kind === "connect_shared" &&
      inspected.access.account === "shared" &&
      !inspected.sharedUsable
    ) {
      return deny(
        "shared_not_connected",
        `The shared ${inspected.access.displayName} account is not connected yet. Connect it on ${inspected.access.displayName}'s page under ${appsPage()}, then approve this request.`,
        409,
      );
    }
    done.carriedOut = true;
    const closed = request;
    await store.recordAppAccessEvent({
      eventType: "app_access.approved",
      targetId: closed.appKey,
      actorUserId: context.var.actor.id,
      payload: {
        request: closed.id,
        app: closed.appKey,
        bot: closed.agentId,
        kind: closed.kind,
        enabled,
        granted: granted.length,
        ...(direct ? { direct: true } : {}),
      },
    });
    return context.json({ request: closed, enabled, granted });
  };

  const requestable = async (
    context: AppAccessRouteContext,
    rawAgentId: unknown,
    rawApp: unknown,
  ): Promise<
    | Response
    | { agentId: string; access: AppAccess; requestKind: AppAccessRequestKind }
  > => {
    const agentId = typeof rawAgentId === "string" ? rawAgentId.trim() : "";
    const app = typeof rawApp === "string" ? rawApp.trim() : "";
    if (!agentId || !app) {
      return context.json({ error: "Name the Bot and the app." }, 400);
    }
    if (agentId.length > MAX_NAME || app.length > MAX_NAME) {
      return context.json(
        { error: `Bot and app names are ${MAX_NAME} characters at most.` },
        400,
      );
    }
    if (!(await canUseBot(context.var.actor, agentId))) {
      return refused(context, {
        app,
        bot: agentId,
        reason: "no_such_bot",
        error: "There is no such Bot.",
        status: 404,
      });
    }
    const found = await store.inspectApp({
      app,
      agentId,
      userId: context.var.actor.id,
      composioConfigured,
      directory,
      sharedAudience,
      ownerGrantsAllowed: await ownerAppsAllowed(context.var.actor.id),
    });
    const inspected =
      found && (found.vouched || found.access.granted) ? found : null;
    if (!inspected) {
      return refused(context, {
        app,
        bot: agentId,
        reason: "no_such_app",
        error: `Supabots has no app called ${app}.`,
        status: 404,
      });
    }
    const { access } = inspected;
    if (!access.requestKind) {
      return refused(context, {
        app: access.key,
        bot: agentId,
        reason: `nothing_to_request:${access.state}`,
        error:
          access.state === "ready"
            ? `${access.displayName} is ready to use. There's nothing to ask an admin for.`
            : access.state === "owner_grantable"
              ? `This is your Bot, so you can give it ${access.displayName} yourself.`
              : `${access.displayName} needs your own account, not an admin. Connect it yourself.`,
        status: 409,
      });
    }
    return { agentId, access, requestKind: access.requestKind };
  };

  const ownersApp = async (context: AppAccessRouteContext) => {
    const agentId = context.req.param("agentId")?.trim() ?? "";
    const app = context.req.param("app")?.trim() ?? "";
    if (
      !agentId ||
      !app ||
      agentId.length > MAX_NAME ||
      app.length > MAX_NAME ||
      !(await canUseBot(context.var.actor, agentId))
    ) {
      return context.json({ error: "There is no such Bot." }, 404);
    }
    const found = await store.inspectApp({
      app,
      agentId,
      userId: context.var.actor.id,
      composioConfigured,
      directory,
      sharedAudience,
      ownerGrantsAllowed: await ownerAppsAllowed(context.var.actor.id),
    });
    if (!found || !(found.vouched || found.access.granted)) {
      return context.json({ error: `Supabots has no app called ${app}.` }, 404);
    }
    return { agentId, inspected: found };
  };

  return {
    composioConfigured,
    directory,
    sharedAudience,
    refused,
    carryOut,
    requestable,
    ownersApp,
  };
}
