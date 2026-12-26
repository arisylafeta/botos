import { reasonWithoutStatement } from "../../db/query-failure";
import { connectedAccountsUrlFor } from "../oauth";
import { type AccountRef, asAccountRef } from "../shared-accounts";
import type { ConnectionRouteHelpers } from "./connections-shared";
import {
  type AuthorizationRefusal,
  type PluginRouteContext,
  STATUS_CALL_TIMEOUT_MS,
  sameAccount,
  settledStatus,
  signInUrlFor,
  withVendorDeadline,
} from "./context";

export function mountVerifyRoute(
  ctx: PluginRouteContext,
  helpers: ConnectionRouteHelpers,
) {
  const { routes, store, requireUser, connect, composio, appOfUrl } = ctx;
  const { brokeredAccountFor } = helpers;

  routes.get("/arcade/verify", async (context) => {
    const refusedWith = (reason: AuthorizationRefusal) => {
      const [screen] = connectedAccountsUrlFor(connect?.appUrl, {
        failed: true,
      }).split("?");
      return context.redirect(`${screen}?authorized=${reason}`, 303);
    };
    const flowId = (context.req.query("flow_id") ?? "").trim();
    let recorded = false;
    try {
      let signedIn = false;
      const refusal = await requireUser(context, async () => {
        signedIn = true;
      });
      if (!signedIn) {
        if (refusal instanceof Response && refusal.status === 401) {
          return context.redirect(signInUrlFor(connect?.appUrl, flowId), 303);
        }
        return context.json(
          {
            error:
              "Supabots doesn't recognise you anymore, so nothing was recorded. Ask an admin to restore your access, then authorize again from the app's page.",
          },
          403,
        );
      }
      if (!composio) return refusedWith("no-broker");
      const flow = composio.broker.authorizations;
      if (!flow) return refusedWith("not-supported");
      if (!flowId) return refusedWith("missing-handle");
      const actorId = context.var.actor.id;
      const attempt = await store.authorizationAttemptFor(actorId);
      if (!attempt || attempt.authId === null) return refusedWith("no-attempt");
      const attemptAccount = asAccountRef(attempt);
      if (!attemptAccount) return refusedWith("no-attempt");
      const authId = attempt.authId;
      if (attemptAccount.holder === "person") {
        const filed = await store.personAccount(attemptAccount.userId);
        if (filed.vendorUserId !== attemptAccount.vendorUserId) {
          console.error(
            JSON.stringify({
              type: "arcade-attempt-under-retired-name",
              server: attempt.serverId,
              action: attempt.action,
              authorizationId: authId,
              attemptStartedAt: attempt.createdAt,
              note: "A person returned from a consent begun under the name this deployment filed them under before it was given its own. Nothing was confirmed or withdrawn at the vendor, because that name may be shared by other deployments; the flow there lapses unconfirmed. The attempt was cleared so the person can connect again under the current name.",
            }),
          );
          await store
            .discardAuthorizationAttempt({
              actorId,
              createdAt: attempt.createdAt,
            })
            .catch(() => false);
          return refusedWith("name-changed");
        }
      }
      let confirmed: Awaited<ReturnType<typeof flow.confirmReturn>>;
      try {
        confirmed = await withVendorDeadline(
          (signal) =>
            flow.confirmReturn(
              { handle: flowId, vendorUserId: attempt.vendorUserId },
              { signal },
            ),
          STATUS_CALL_TIMEOUT_MS,
        );
      } catch {
        console.error(
          JSON.stringify({
            type: "arcade-return-confirmation-unknown",
            server: attempt.serverId,
            action: attempt.action,
            authorizationId: authId,
            attemptStartedAt: attempt.createdAt,
            note: "A person returned from a consent screen and the vendor could not be asked whether this return belongs to their authorization, so nothing was read and nothing was written. The attempt was left standing and returning to the link can still settle it. Unlike arcade-completion-status-unknown this implies no completed consent: the status was never reached. No reason is carried here on purpose: a reply on this leg can hold an authorization url, which is a bearer capability.",
          }),
        );
        return refusedWith("vendor-unavailable");
      }
      if ("mismatch" in confirmed || confirmed.authorizationId !== authId) {
        return refusedWith("not-your-authorization");
      }
      let settled: Awaited<ReturnType<typeof flow.status>>;
      try {
        settled = await settledStatus(flow, authId);
      } catch {
        console.error(
          JSON.stringify({
            type: "arcade-completion-status-unknown",
            server: attempt.serverId,
            action: attempt.action,
            authorizationId: authId,
            attemptStartedAt: attempt.createdAt,
            note: "A person returned from a consent screen and this deployment could not read whether the authorization completed, so nothing was recorded. The consent may well be LIVE at the vendor with no row here naming it. The attempt was left standing rather than closed, so returning to the link can still settle it; if it expires first, check the authorization at the vendor before assuming nothing was granted. No reason is carried here on purpose: the vendor's status answer holds a live access token.",
          }),
        );
        return refusedWith("vendor-unavailable");
      }
      if (settled.status === "failed") {
        await store.failAuthorizationAttempt({ actorId, authId });
        return refusedWith("authorization-failed");
      }
      if (settled.status !== "completed") return refusedWith("not-finished");
      if (settled.userId !== attempt.vendorUserId) {
        await store.failAuthorizationAttempt({ actorId, authId });
        return refusedWith("not-your-authorization");
      }
      const retired: AccountRef = attemptAccount;
      const fresh = await brokeredAccountFor(context, attempt.serverId);
      const current = fresh.refusal
        ? await brokeredAccountFor(context, attempt.serverId, {
            readOnly: true,
          })
        : fresh;
      const moved = !current.refusal && !sameAccount(current.account, retired);
      if (fresh.refusal && !moved) {
        console.error(
          JSON.stringify({
            type: "arcade-completion-not-permitted",
            server: attempt.serverId,
            action: attempt.action,
            authorizationId: authId,
            holder: retired.holder,
            note: "A person returned from a consent screen who may no longer act on this app's account, so nothing was recorded and nothing was withdrawn. The consent is live at the vendor on the account the attempt was for; the attempt was closed unreconciled. Nothing needs undoing unless that grant should not stand.",
          }),
        );
        await store.markAuthorizationUnreconciled({ actorId, authId });
        return refusedWith("not-permitted");
      }
      if (fresh.refusal || moved) {
        const row = await store.serverAddress(attempt.serverId);
        const retiredApp = row ? appOfUrl(row.url) : null;
        let withdrawn = false;
        let collateral: { siblings: string[]; unanswered: number } | null =
          null;
        if (retiredApp) {
          try {
            collateral = await withVendorDeadline(() =>
              store.siblingApps({ toolkit: retiredApp, account: retired }),
            );
          } catch (error) {
            collateral = null;
            console.error(
              JSON.stringify({
                type: "arcade-sibling-resolution-unknown",
                server: attempt.serverId,
                app: retiredApp,
                action: attempt.action,
                authorizationId: authId,
                note: "A consent completed at the vendor after this app's account changed, and which apps the retired identity's grant also covers could not be resolved. No withdrawal was attempted, so the retired identity's grant is still live at the vendor and this deployment's rows for it were left alone. The attempt was closed unreconciled. Disconnect the app here to settle it.",
                error: reasonWithoutStatement(error),
              }),
            );
          }
        }
        if (retiredApp && collateral) {
          try {
            withdrawn = await withVendorDeadline(() =>
              composio.broker.revoke({
                account: retired,
                toolkit: retiredApp,
              }),
            );
          } catch (error) {
            withdrawn = false;
            console.error(
              JSON.stringify({
                type: "arcade-context-withdrawal-unknown",
                server: attempt.serverId,
                app: retiredApp,
                action: attempt.action,
                authorizationId: authId,
                siblings: collateral.siblings,
                note: "A consent completed at the vendor after this app's account changed, and withdrawing the retired identity's grant raised instead of answering. Whether the vendor withdrew it is unknown: the attempt was closed unreconciled and no row here was cleared, so either the grant is still live at the vendor or this deployment's rows for the app and the siblings named here claim connections the vendor has already ended. Check the connection at the vendor and disconnect the app here to settle it.",
                error: reasonWithoutStatement(error),
              }),
            );
          }
        }
        if (withdrawn && retiredApp && collateral) {
          await store.clearWithdrawnAccount({
            toolkit: retiredApp,
            account: retired,
            siblings: collateral.siblings,
            unanswered: collateral.unanswered,
            by: actorId,
            reason: "context_changed",
          });
        }
        if (withdrawn) {
          await store.markAuthorizationWithdrawn({ actorId, authId });
        } else {
          await store.markAuthorizationUnreconciled({ actorId, authId });
        }
        return refusedWith("context-changed");
      }
      const authProvider = await withVendorDeadline(() =>
        composio.broker.authProviderOf(fresh.toolkit),
      ).catch(() => null);
      const landing = `${connectedAccountsUrlFor(connect?.appUrl, {
        serverId: attempt.serverId,
      })}${
        attempt.action === null
          ? ""
          : `?action=${encodeURIComponent(attempt.action)}`
      }`;
      let claimed: boolean;
      try {
        ({ claimed } = await store.completeAuthorizationAttempt({
          actorId,
          authId,
          toolkit: fresh.toolkit,
          account: fresh.account,
          action: attempt.action,
          scopes: settled.scopes,
          authProvider: authProvider ?? "",
        }));
        recorded = claimed;
      } catch (error) {
        recorded = await store
          .authorizationAttemptCompleted({ actorId, authId })
          .catch(() => false);
        console.error(
          JSON.stringify({
            type: recorded
              ? "arcade-completion-unacknowledged"
              : "arcade-completion-not-recorded",
            server: attempt.serverId,
            action: attempt.action,
            authorizationId: authId,
            note: recorded
              ? "A per-action consent was written down and the write then failed to report itself. The attempt row says it committed, so the person was sent on to the page that says so and nothing needs redoing."
              : "A person completed a per-action consent at the vendor and this deployment could not write it down. The authorization named here is LIVE at the vendor with nothing here recording it; the person was told so, and the attempt row stands until its TTL.",
            error: reasonWithoutStatement(error),
          }),
        );
        if (!recorded) return refusedWith("not-recorded");
        claimed = true;
      }
      if (!claimed) {
        let probeFailure: unknown = null;
        const completedElsewhere = await store
          .authorizationAttemptCompleted({ actorId, authId })
          .catch((error: unknown) => {
            probeFailure = error;
            return null;
          });
        if (completedElsewhere === null) {
          console.error(
            JSON.stringify({
              type: "arcade-cancelled-grant-left-live",
              server: attempt.serverId,
              app: fresh.toolkit,
              action: attempt.action,
              authorizationId: authId,
              why: "whether the attempt was cancelled could not be read, so nothing was withdrawn",
              siblings: [],
              note: "A consent completed at the vendor and its attempt had already ended here, and reading how it ended raised. Nothing was recorded and nothing was withdrawn, so the grant may be live at the vendor. Disconnect the app here to end it if it should not stand.",
              error: reasonWithoutStatement(probeFailure),
            }),
          );
          return refusedWith("not-recorded");
        }
        if (!completedElsewhere) {
          const account = fresh.account;
          const app = fresh.toolkit;
          let leftLive: string | null = null;
          let failure: unknown = null;
          let collateral: { siblings: string[]; unanswered: number } | null =
            null;
          if (await store.brokeredConnection({ toolkit: app, account })) {
            leftLive = "the account already held this app's connection";
          } else {
            try {
              collateral = await withVendorDeadline(() =>
                store.siblingApps({ toolkit: app, account }),
              );
            } catch (error) {
              leftLive =
                "the apps sharing this connection could not be resolved";
              failure = error;
            }
          }
          if (
            collateral &&
            (collateral.siblings.length > 0 || collateral.unanswered > 0)
          ) {
            leftLive = "other apps share this connection";
          }
          if (!leftLive) {
            try {
              if (
                !(await withVendorDeadline(() =>
                  composio.broker.revoke({ account, toolkit: app }),
                ))
              ) {
                leftLive = "the vendor found nothing to withdraw";
              }
            } catch (error) {
              leftLive =
                "the withdrawal raised, so whether it happened is unknown";
              failure = error;
            }
          }
          if (leftLive) {
            console.error(
              JSON.stringify({
                type: "arcade-cancelled-grant-left-live",
                server: attempt.serverId,
                app,
                action: attempt.action,
                authorizationId: authId,
                why: leftLive,
                siblings: collateral?.siblings ?? [],
                note: "A person's consent completed at the vendor after their attempt was cancelled, so nothing was recorded. The grant was not withdrawn, so it may still be live at the vendor. Disconnect the app here to end it if it should not stand.",
                ...(failure ? { error: reasonWithoutStatement(failure) } : {}),
              }),
            );
            await store
              .recordCancelledGrantLeftLive({
                actorId,
                attempt,
                toolkit: app,
                why: leftLive,
                siblings: collateral?.siblings ?? [],
              })
              .catch((error: unknown) =>
                console.error(
                  JSON.stringify({
                    type: "arcade-cancelled-grant-left-live-not-filed",
                    server: attempt.serverId,
                    authorizationId: authId,
                    error: reasonWithoutStatement(error),
                  }),
                ),
              );
            return refusedWith("cancelled-left-live");
          }
          return refusedWith("cancelled");
        }
        recorded = true;
      }
      return context.redirect(landing, 303);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "arcade-verify-failed",
          recorded,
          note: "A check on the verifier raised instead of answering. The person was sent back to the list with a failure.",
          error: reasonWithoutStatement(error),
        }),
      );
      return refusedWith("not-recorded");
    }
  });
}
