import { appsPage, askAdminTo } from "../../edition";
import {
  BrokerAccountHeldError,
  type BrokerField,
  BrokerUnconfiguredError,
  type Decides,
  isFieldScheme,
  type SchemeKind,
  schemeKind,
} from "../broker";
import { catalogueEntry } from "../catalogue";
import {
  sharedAccountOnly,
  sharedAccountOnlySentence,
} from "../deployment-clients";
import { connectionGuide, fieldsForPerson } from "../key-guides";
import {
  authorizationUrlFor,
  type ConnectOrigin,
  challengeFor,
  createVerifier,
  redirectUriFor,
  sealConnectState,
} from "../oauth";
import {
  RemoteServerRefusedError,
  startRemoteAuthorization,
} from "../remote-oauth";
import { anotherArcadeAccount } from "../shared-accounts";
import {
  CatalogueEntryUnknownError,
  type OAuthClient,
  OAuthClientReadError,
  PluginRefusedError,
} from "../store";
import type { ConnectionRouteHelpers } from "./connections-shared";
import {
  forPerson,
  type PluginRouteContext,
  personRefusal,
  withVendorDeadline,
} from "./context";

export function mountConnectRoute(
  ctx: PluginRouteContext,
  helpers: ConnectionRouteHelpers,
) {
  const {
    routes,
    store,
    requireUser,
    connect,
    composio,
    activeProvider,
    appOfUrl,
    actorEmail,
  } = ctx;
  const { brokeredAccountFor, consentReturnUrl, startAuthorization } = helpers;

  routes.post("/servers/:id/connect", requireUser, async (context) => {
    const serverId = context.req.param("id");
    const row = await store.serverAddress(serverId);
    const toolkit = row ? appOfUrl(row.url) : null;
    if (row && toolkit) {
      if (schemeKind(row.authScheme) === "none") {
        return context.json(
          {
            error: `${row.title} needs no account, so there's nothing to connect. Bots that can use it already work.`,
          },
          400,
        );
      }
      const resolved = await brokeredAccountFor(context, serverId);
      if (resolved.refusal) {
        return context.json(
          { error: resolved.refusal.error },
          resolved.refusal.status,
        );
      }
      const { account } = resolved;
      if (account.holder === "person" && sharedAccountOnly(row.authScheme)) {
        return context.json(
          { error: sharedAccountOnlySentence(row.title) },
          403,
        );
      }
      if (!composio) {
        return context.json(
          {
            error: new BrokerUnconfiguredError(activeProvider, "person")
              .message,
          },
          503,
        );
      }
      const existing = await store.brokeredConnection({ toolkit, account });
      if (
        existing &&
        account.holder === "deployment" &&
        !composio.broker.authorizations
      ) {
        return context.json(
          {
            error: `${row.title} already has a shared account connected. Disconnect it first if you want to connect a different one.`,
          },
          409,
        );
      }
      const another = Boolean(existing) && account.holder === "person";
      const anotherArcade =
        another &&
        composio.broker.authorizations !== null &&
        context.req.query("another") === "1" &&
        account.holder === "person"
          ? anotherArcadeAccount(account)
          : null;
      const authScheme = row.authScheme;
      type _ConnectForkDecides = Decides<
        Exclude<SchemeKind, "none">,
        {
          key: "answers with the form the app publishes, and connects what is typed into it";
          consent: "mints a link at Composio for the person to finish at the vendor's own screen";
          unreadable: "refuses, and asks Composio nothing — it is not a consent app and there is no link to mint";
        }
      >;
      const kind = schemeKind(authScheme);
      if (isFieldScheme(authScheme)) {
        const body = (await context.req.json().catch(() => null)) as {
          values?: unknown;
        } | null;
        const submitted =
          typeof body?.values === "object" &&
          body.values !== null &&
          !Array.isArray(body.values)
            ? (body.values as Record<string, unknown>)
            : null;
        let published: BrokerField[];
        try {
          published = await withVendorDeadline(() =>
            composio.broker.connectionFields({ toolkit, authScheme }),
          );
        } catch (error) {
          const refusal = personRefusal(
            error,
            `Couldn't find out what ${row.title} needs to connect. Try again, or ask an admin if it keeps happening.`,
          );
          return context.json({ error: refusal.error }, refusal.status);
        }
        if (submitted === null) {
          const guideUrl = composio.broker.connectionGuideUrl?.bind(
            composio.broker,
          );
          const link = guideUrl
            ? await withVendorDeadline(() =>
                guideUrl({ toolkit, authScheme }),
              ).catch(() => null)
            : null;
          return context.json({
            fields: fieldsForPerson(toolkit, published),
            guide: connectionGuide({
              toolkit,
              title: row.title,
              published: link,
            }),
          });
        }
        if (published.length === 0) {
          return context.json(
            {
              error: `${row.title} doesn't ask for anything to connect with, so no account was made. ${askAdminTo(`remove it under ${appsPage()} and add it again`)}.`,
            },
            400,
          );
        }
        if (published.every((field) => !field.required)) {
          const optional = published.map((field) => field.name).join(", ");
          return context.json(
            {
              error: `${row.title} marks nothing as required (only ${optional}), so no account was made. ${askAdminTo(`remove it under ${appsPage()} and add it again`)}.`,
            },
            400,
          );
        }
        const names = new Set(published.map((field) => field.name));
        const values: Record<string, string> = Object.create(null);
        for (const [name, value] of Object.entries(submitted)) {
          if (!names.has(name) || typeof value !== "string") {
            return context.json(
              {
                error: `That isn't the form ${row.title} asks for, so nothing was sent. Press Connect again and fill in the form it shows.`,
              },
              400,
            );
          }
          values[name] = value;
        }
        const missing = published
          .filter(
            (field) => field.required && !(values[field.name] ?? "").trim(),
          )
          .map((field) => field.name);
        if (missing.length > 0) {
          return context.json(
            {
              error: `${row.title} needs ${missing.join(", ")}, so nothing was sent. Fill in every required box and press Connect again.`,
            },
            400,
          );
        }
        try {
          return context.json(
            await store.connectBrokeredWithFields({
              toolkit,
              account,
              by: context.var.actor.id,
              values,
            }),
          );
        } catch (error) {
          const generic = `Couldn't connect ${row.title} with what you entered. Try again, or ask an admin if it keeps happening.`;
          if (error instanceof PluginRefusedError) {
            return context.json(
              { error: forPerson(error.message, generic) },
              400,
            );
          }
          const refusal = personRefusal(error, generic);
          return context.json({ error: refusal.error }, refusal.status);
        }
      }
      if (kind === "unreadable") {
        return context.json(
          {
            error: `Supabots can't tell how ${row.title} connects, so no account was made. ${askAdminTo(`remove it under ${appsPage()} and add it again`)}.`,
          },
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
        account.holder === "deployment"
          ? "admin"
          : context.req.query("returnTo") === "admin"
            ? "admin"
            : context.req.query("returnTo") === "popup" ||
                context.req.query("popup") === "1"
              ? "popup"
              : "settings";
      const adoptHeld = async (): Promise<Response> => {
        let confirmed: { connected: boolean };
        try {
          confirmed = await store.confirmBrokeredConnection({
            toolkit,
            account,
            by: context.var.actor.id,
            pressed: "connect",
          });
        } catch (confirmFailure) {
          const refusal = personRefusal(
            confirmFailure,
            `Couldn't check whether ${row.title} is already connected. Try again, or ask an admin if it keeps happening.`,
          );
          return context.json({ error: refusal.error }, refusal.status);
        }
        if (confirmed.connected) return context.json(confirmed);
        return context.json(
          {
            error: `Supabots was told an account for ${row.title} is already connected, but found none when it checked. Nothing was connected. Press Connect again, or ask an admin if it keeps happening.`,
          },
          409,
        );
      };
      const back = consentReturnUrl(
        connect.appUrl,
        serverId,
        returnTo,
        `Couldn't start connecting ${row.title}. Try again, or ask an admin if it keeps happening.`,
        context.req.query("from") === "desktop",
      );
      if ("refusal" in back) {
        return context.json({ error: back.refusal.error }, back.refusal.status);
      }
      const { returnUrl } = back;
      if (composio.broker.authorizations) {
        return startAuthorization(context, {
          broker: composio.broker,
          serverId,
          account: anotherArcade ?? account,
          toolkit,
          action: null,
          returnUrl,
          held: adoptHeld,
        });
      }
      let redirectUrl: string;
      try {
        ({ redirectUrl } = await withVendorDeadline(() =>
          composio.broker.authorize({
            account,
            toolkit,
            returnUrl,
            ...(another ? { another: true } : {}),
          }),
        ));
      } catch (error) {
        if (error instanceof BrokerAccountHeldError) return adoptHeld();
        const refusal = personRefusal(
          error,
          `Couldn't start connecting ${row.title}. Try again, or ask an admin if it keeps happening.`,
        );
        return context.json({ error: refusal.error }, refusal.status);
      }
      return context.json({ authorizationUrl: redirectUrl });
    }
    if (!connect?.publicUrl) {
      return context.json(
        {
          error:
            "Connecting apps isn't set up yet. Ask an admin to set SUPABOTS_PUBLIC_URL.",
        },
        503,
      );
    }
    const returnTo: ConnectOrigin =
      context.req.query("from") === "desktop"
        ? "desktop"
        : context.req.query("returnTo") === "admin"
          ? "admin"
          : context.req.query("returnTo") === "popup" ||
              context.req.query("popup") === "1"
            ? "popup"
            : "settings";
    const remote = catalogueEntry(serverId)
      ? null
      : await store.remoteSignIn(serverId);
    if (remote) {
      let remoteClient: OAuthClient | null;
      try {
        remoteClient = await store.ensureOAuthClient(
          serverId,
          actorEmail(context),
        );
      } catch (error) {
        if (error instanceof RemoteServerRefusedError) {
          return context.json({ error: error.message }, 502);
        }
        if (error instanceof OAuthClientReadError) {
          await store.recordOAuthClientReadFailure({
            serverId,
            actorId: context.var.actor.id,
          });
          return context.json(
            {
              error: `Couldn't connect ${remote.title}. Try again, or ask an admin if it keeps happening.`,
            },
            503,
          );
        }
        throw error;
      }
      if (!remoteClient) {
        return context.json(
          {
            error: `Couldn't set up ${remote.title}. Try again in a moment.`,
          },
          502,
        );
      }
      let started: Awaited<ReturnType<typeof startRemoteAuthorization>>;
      try {
        started = await startRemoteAuthorization({
          config: remote.config,
          client: remoteClient,
          redirectUri: redirectUriFor(connect.publicUrl),
        });
      } catch {
        return context.json(
          {
            error: `${remote.title} signs people in a way Supabots doesn't support yet.`,
          },
          502,
        );
      }
      started.authorizationUrl.searchParams.set(
        "state",
        await sealConnectState(
          {
            userId: context.var.actor.id,
            serverId,
            verifier: started.verifier,
            returnTo,
          },
          connect.encryptionKey,
        ),
      );
      return context.json({
        authorizationUrl: started.authorizationUrl.toString(),
      });
    }
    const entry = catalogueEntry(serverId);
    if (entry?.auth.kind !== "user-oauth") {
      return context.json(
        { error: `${serverId} is not connected as an individual person.` },
        400,
      );
    }
    let client: OAuthClient | null;
    try {
      client =
        (await store.oauthClientFor(serverId)) ??
        (entry.auth.clientRegistration === "dynamic"
          ? await store.ensureOAuthClient(serverId, actorEmail(context))
          : null);
    } catch (error) {
      if (error instanceof CatalogueEntryUnknownError) {
        return context.json(
          {
            error: `${entry.title} hasn't been added yet. Ask an admin to add it.`,
          },
          409,
        );
      }
      if (error instanceof OAuthClientReadError) {
        await store.recordOAuthClientReadFailure({
          serverId,
          actorId: context.var.actor.id,
        });
        return context.json(
          {
            error: `Couldn't connect ${entry.title}. Try again, or ask an admin if it keeps happening.`,
          },
          503,
        );
      }
      throw error;
    }
    if (!client) {
      if (entry.auth.clientRegistration === "dynamic") {
        return context.json(
          {
            error: `Couldn't set up ${entry.title}. Try again, or check ${entry.title}'s status if it keeps happening.`,
          },
          502,
        );
      }
      return context.json(
        {
          error: `${entry.title} isn't set up yet. Ask an admin to finish setting it up.`,
        },
        409,
      );
    }
    const verifier = createVerifier();
    return context.json({
      authorizationUrl: authorizationUrlFor({
        auth: entry.auth,
        clientId: client.clientId,
        redirectUri: redirectUriFor(connect.publicUrl),
        state: await sealConnectState(
          { userId: context.var.actor.id, serverId, verifier, returnTo },
          connect.encryptionKey,
        ),
        codeChallenge: challengeFor(verifier),
      }),
    });
  });
}
