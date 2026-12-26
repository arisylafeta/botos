import type { Context } from "hono";
import type { AppVariables } from "../../auth/guards";
import { reasonWithoutStatement } from "../../db/query-failure";
import { normalizeArcadeError } from "../arcade-adapter";
import {
  BrokerAccountHeldError,
  BrokerUnconfiguredError,
  brokerReturnUrl,
  brokerSentence,
  type ConnectedAppBroker,
} from "../broker";
import {
  type ConnectOrigin,
  connectedAccountsUrlFor,
  desktopReturnUrlFor,
} from "../oauth";
import type { AccountRef } from "../shared-accounts";
import {
  logReturnUrlRefusal,
  type PluginRouteContext,
  personRefusal,
  withVendorDeadline,
} from "./context";

export function createConnectionRouteHelpers(ctx: PluginRouteContext) {
  const { store, composio, activeProvider, appOfUrl } = ctx;

  const brokeredAccountFor = async (
    context: { var: AppVariables },
    serverId: string,
    options: { readOnly?: boolean } = {},
  ): Promise<
    | {
        toolkit: string;
        account: AccountRef;
        title: string;
        refusal?: undefined;
      }
    | {
        toolkit?: undefined;
        account?: undefined;
        title?: undefined;
        refusal: { error: string; status: 400 | 403 | 503 };
      }
  > => {
    const row = await store.serverAddress(serverId);
    const toolkit = row ? appOfUrl(row.url) : null;
    if (!toolkit) {
      return {
        refusal: { error: "That app doesn't connect this way.", status: 400 },
      };
    }
    if (!composio) {
      return {
        refusal: {
          error: new BrokerUnconfiguredError(activeProvider, "person").message,
          status: 503,
        },
      };
    }
    const resolved = await store.accountRefFor(serverId, context.var.actor.id);
    if ("refusal" in resolved) {
      return { refusal: { error: resolved.refusal, status: 400 } };
    }
    if (
      !options.readOnly &&
      resolved.ref.holder === "deployment" &&
      context.var.actor.role !== "admin"
    ) {
      return {
        refusal: {
          error: "Only an admin can connect shared apps.",
          status: 403,
        },
      };
    }
    return { toolkit, account: resolved.ref, title: resolved.title };
  };

  const consentReturnUrl = (
    appUrl: string,
    serverId: string,
    returnTo: ConnectOrigin,
    refused: string,
    fromDesktop: boolean,
  ): { returnUrl: string } | { refusal: ReturnType<typeof personRefusal> } => {
    try {
      return {
        returnUrl: brokerReturnUrl(
          fromDesktop
            ? desktopReturnUrlFor(appUrl, serverId)
            : connectedAccountsUrlFor(appUrl, { serverId }, returnTo),
          activeProvider,
        ),
      };
    } catch (error) {
      logReturnUrlRefusal(error, serverId);
      return { refusal: personRefusal(error, refused) };
    }
  };

  const startAuthorization = async (
    context: Context<{ Variables: AppVariables }>,
    {
      broker,
      serverId,
      account,
      toolkit,
      action,
      returnUrl,
      held,
    }: {
      broker: ConnectedAppBroker;
      serverId: string;
      account: AccountRef;
      toolkit: string;
      action: string | null;
      returnUrl: string;
      held?: () => Promise<Response>;
    },
  ): Promise<Response> => {
    const claim = await store.claimAuthorizationAttempt({
      actorId: context.var.actor.id,
      serverId,
      action,
      account,
    });
    if (!claim.claimed) {
      return context.json(
        {
          error: !claim.live
            ? "An authorization is already in progress. Finish it, or wait for it to expire, before starting another."
            : claim.live.action === null
              ? "You're already connecting an app. Finish it, or wait for it to expire, before starting another."
              : `An authorization for ${claim.live.action} is already in progress. Finish it, or wait for it to expire, before starting another.`,
        },
        409,
      );
    }
    let minted: Awaited<ReturnType<ConnectedAppBroker["authorize"]>>;
    try {
      minted = await withVendorDeadline(() =>
        broker.authorize({
          account,
          toolkit,
          ...(action ? { action } : {}),
          returnUrl,
        }),
      );
    } catch (error) {
      if (error instanceof BrokerAccountHeldError && held) {
        await store
          .discardAuthorizationAttempt({
            actorId: context.var.actor.id,
            createdAt: claim.attempt.createdAt,
          })
          .catch(() => false);
        return held();
      }
      const authored = brokerSentence(error) !== null;
      const failure = normalizeArcadeError(error);
      const definite =
        authored || (failure !== null && failure.status !== undefined);
      if (definite) {
        let freed = false;
        try {
          freed = await store.discardAuthorizationAttempt({
            actorId: context.var.actor.id,
            createdAt: claim.attempt.createdAt,
          });
        } catch (cleanup) {
          console.error(
            JSON.stringify({
              type: "arcade-refused-attempt-not-cleared",
              server: serverId,
              action,
              note: "A mint was refused and its attempt could not be deleted. The person was told why the vendor refused, and the row holds them until it expires.",
              error: reasonWithoutStatement(cleanup),
            }),
          );
          freed = false;
        }
        const refusal = personRefusal(
          error,
          "The app refused to start that authorization. Try again in a moment.",
        );
        return context.json(
          {
            error: freed
              ? refusal.error
              : `${refusal.error} This attempt expires within fifteen minutes. You can start over after that.`,
          },
          refusal.status,
        );
      }
      console.error(
        JSON.stringify({
          type: "arcade-mint-outcome-unknown",
          server: serverId,
          action,
          attemptStartedAt: claim.attempt.createdAt,
          note: "The vendor did not answer an authorization clearly, so whether it started a flow is unknown. The attempt was left standing with no authorization id: it cannot complete, it holds this person until it is fifteen minutes old, and nobody was sent to a consent screen. If the vendor shows a pending authorization for this action begun at attemptStartedAt, nobody here can finish it; end it there if it must not linger.",
          error: reasonWithoutStatement(error),
        }),
      );
      return context.json(
        {
          error:
            "The app didn't answer clearly, so nobody was sent to a consent screen and nothing was connected. This attempt expires within fifteen minutes. You can start over after that.",
        },
        502,
      );
    }
    let bound: boolean;
    try {
      bound = await store.recordAuthorizationMint({
        actorId: context.var.actor.id,
        createdAt: claim.attempt.createdAt,
        authId: minted.authorizationId,
      });
    } catch (error) {
      let freed = false;
      try {
        freed = await store.discardAuthorizationAttempt({
          actorId: context.var.actor.id,
          createdAt: claim.attempt.createdAt,
        });
      } catch {
        freed = false;
      }
      console.error(
        JSON.stringify({
          type: "arcade-mint-not-recorded",
          server: serverId,
          action,
          authorizationId: minted.authorizationId,
          attemptCleared: freed,
          note: "An authorization was minted at the vendor and could not be written to its attempt. The person was told, was not sent to the consent screen, and the flow named here is live at the vendor with nothing here recording it.",
          error: reasonWithoutStatement(error),
        }),
      );
      return context.json(
        {
          error: freed
            ? "The app started that authorization, but Supabots couldn't record it, so nothing was connected. Press Authorize again. It's safe to start over."
            : "The app started that authorization, but Supabots couldn't record it, so nothing was connected. This attempt expires within fifteen minutes. You can start over after that.",
        },
        500,
      );
    }
    if (!bound) {
      return context.json(
        {
          error:
            "That authorization was cancelled before it started, so nothing was connected. Press Authorize to start again.",
        },
        409,
      );
    }
    return context.json({ authorizationUrl: minted.redirectUrl });
  };

  return { brokeredAccountFor, consentReturnUrl, startAuthorization };
}

export type ConnectionRouteHelpers = ReturnType<
  typeof createConnectionRouteHelpers
>;
