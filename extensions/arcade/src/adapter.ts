import type { ConnectedAppBroker } from "../../../server/src/plugins/broker";
import {
  BrokerAccountHeldError,
  BrokerRefusalError,
} from "../../../server/src/plugins/connector-types";
import {
  authorizeWholeApp,
  ensureVerifierNamesHere,
  FIELDS_REFUSAL,
  MINT_AWAITS_CONSENT_STATUSES,
} from "./adapter-auth";
import {
  authProviderOf,
  connectionIsLive,
  connectionsFor,
  deleteConnection,
  grantsFor,
  listApps,
} from "./adapter-directory";
import {
  normalizeArcadeError,
  reportedTotalOf,
  requireBody,
  sentItemsOf,
  textOf,
  vendorCall,
} from "./adapter-paging";
import { vendorStatusOf } from "./classify";
import { instantiateArcade } from "./sdk";
import type { ArcadeActions } from "./transport";

export { normalizeArcadeError };

export function createArcadeClient(
  apiKey: string,
  {
    verifierUrl,
    repointVerifier = false,
  }: { verifierUrl?: string; repointVerifier?: boolean } = {},
): { actions: ArcadeActions; broker: ConnectedAppBroker } {
  const client = instantiateArcade(apiKey);
  const actions: ArcadeActions = {
    listTools: async (q) => {
      const answer = await vendorCall(
        `the action listing for ${q.toolkit}`,
        () =>
          client.tools.list({
            toolkit: q.toolkit,
            limit: q.limit,
            offset: q.offset,
          }),
      );
      const items = sentItemsOf(answer) as unknown[];
      const total = reportedTotalOf(
        answer,
        (shown) =>
          `Arcade reported the action listing for ${q.toolkit} with a total_count of ${shown}, which is not a count, so whether the listing is whole could not be checked. Nothing was refreshed and the actions already recorded for this app are kept.`,
      );
      return total === undefined ? { items } : { items, total_count: total };
    },
    execute: async (r) =>
      vendorCall(`running ${r.tool_name}`, () =>
        client.tools.execute({
          tool_name: r.tool_name,
          input: r.input,
          user_id: r.user_id,
        }),
      ),
  };

  const broker: ConnectedAppBroker = {
    grantIsLocal: true,
    listApps: () => listApps(client),
    ensureAuthConfig: async () => "not-needed",
    deleteAuthConfig: async () => {},
    connectionFields: () =>
      Promise.reject(new BrokerRefusalError(FIELDS_REFUSAL)),
    connectWithFields: () =>
      Promise.reject(new BrokerRefusalError(FIELDS_REFUSAL)),
    accountName: async ({ account, toolkit }) => {
      for (const row of await connectionsFor(
        client,
        account.vendorUserId,
        toolkit,
      )) {
        if (!connectionIsLive(row)) continue;
        const info = row.provider_user_info as
          | { name?: unknown; login?: unknown }
          | null
          | undefined;
        const name = textOf(info?.name) ?? textOf(info?.login);
        if (name) return name;
      }
      return null;
    },
    accountsOf: async ({ account, toolkit }) => {
      for (const row of await connectionsFor(
        client,
        account.vendorUserId,
        toolkit,
      )) {
        if (!connectionIsLive(row)) continue;
        const info = row.provider_user_info as
          | { email?: unknown; name?: unknown; login?: unknown }
          | null
          | undefined;
        return [
          {
            accountId: null,
            identity:
              textOf(info?.email) ??
              textOf(info?.login) ??
              textOf(info?.name) ??
              null,
            connectedAt: null,
          },
        ];
      }
      return [];
    },
    authorize: async ({ account, toolkit, action }) => {
      const subject = action || toolkit;
      const press = action ? "Authorize" : "Connect";
      if (verifierUrl) {
        await ensureVerifierNamesHere(
          client,
          { address: verifierUrl, repoint: repointVerifier },
          toolkit,
        );
      }
      const answer = requireBody(
        `the authorization for ${subject}`,
        action
          ? await vendorCall(`the authorization for ${action}`, () =>
              client.tools.authorize({
                tool_name: action,
                user_id: account.vendorUserId,
              }),
            )
          : await authorizeWholeApp(client, account.vendorUserId, toolkit),
      );
      const read = vendorStatusOf(answer.status);
      if (read.kind === "unreadable") {
        throw new BrokerRefusalError(
          `Arcade answered this account's authorization for ${subject} with ${read.shape} where its status belongs, so whether a consent screen is the next step could not be read and nobody was sent anywhere. Press ${press} again to start a fresh one.`,
        );
      }
      const status = read.kind === "text" ? read.text : undefined;
      if (status === "completed" && !action) {
        throw new BrokerAccountHeldError(
          `Your account already allows everything ${toolkit} asks for, so nobody was sent to a consent screen.`,
        );
      }
      if (status !== undefined && !MINT_AWAITS_CONSENT_STATUSES.has(status)) {
        throw new BrokerRefusalError(
          status === "completed"
            ? `Arcade answered that this account's authorization for ${subject} is already completed, so nobody was sent to a consent screen. Reload this page: the grant it is reporting is already in place.`
            : `Arcade answered that this account's authorization for ${subject} is "${status}" rather than one waiting for consent, so nobody was sent anywhere and nothing was connected. Press ${press} again to start a fresh one.`,
        );
      }
      const url = answer.url;
      if (typeof url !== "string" || url === "") {
        throw new Error(
          "Arcade answered an authorization with no url to visit.",
        );
      }
      const authorizationId = answer.id;
      if (typeof authorizationId !== "string" || authorizationId === "") {
        throw new Error("Arcade answered an authorization with no id.");
      }
      return { redirectUrl: url, authorizationId };
    },
    isConnected: async ({ account, toolkit }) =>
      (await connectionsFor(client, account.vendorUserId, toolkit)).some(
        connectionIsLive,
      ),
    revoke: async ({ account, toolkit }) => {
      const rows = await connectionsFor(client, account.vendorUserId, toolkit);
      if (rows.length === 0) return false;
      const outcomes = await Promise.allSettled(
        rows.map((row) => deleteConnection(client, row.connection_id)),
      );
      const failed = outcomes.filter((o) => o.status === "rejected");
      if (failed.length > 0) {
        throw new Error(
          `Arcade revoke failed for ${failed.length} of ${rows.length} connections.`,
          { cause: (failed[0] as PromiseRejectedResult).reason },
        );
      }
      return true;
    },
    revokeAccount: (accountId) => deleteConnection(client, accountId),
    grantsFor: ({ account, toolkit }) =>
      grantsFor(client, account.vendorUserId, toolkit),
    authProviderOf: (toolkit) => authProviderOf(client, toolkit),
    authorizations: {
      status: async (id, options) => {
        const answer = requireBody(
          "an authorization status read",
          await vendorCall("an authorization status read", () =>
            client.auth.status({ id }, { signal: options?.signal }),
          ),
        );
        const scopes = answer.scopes;
        const settled = vendorStatusOf(answer.status);
        return {
          status: settled.kind === "text" ? settled.text : "unknown",
          userId: textOf(answer.user_id) ?? null,
          scopes: Array.isArray(scopes)
            ? scopes.filter((s): s is string => typeof s === "string")
            : [],
        };
      },
      confirmReturn: async ({ handle, vendorUserId }, options) => {
        let answer: { auth_id?: unknown };
        try {
          answer = requireBody(
            "the return-leg confirmation",
            await vendorCall("the return-leg confirmation", () =>
              client.auth.confirmUser(
                { flow_id: handle, user_id: vendorUserId },
                { signal: options?.signal },
              ),
            ),
          );
        } catch (error) {
          if (normalizeArcadeError(error)?.name === "user_mismatch") {
            return { mismatch: true };
          }
          throw error;
        }
        const authorizationId = answer.auth_id;
        if (typeof authorizationId !== "string" || authorizationId === "") {
          throw new Error(
            "Arcade confirmed a return with no authorization id.",
          );
        }
        return { authorizationId };
      },
    },
  };
  return { actions, broker };
}
