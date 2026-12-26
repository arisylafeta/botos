import {
  type MutationFunctionContext,
  mutationOptions,
  type QueryClient,
} from "@tanstack/react-query";
import {
  confirmConnection,
  confirmSharedConnection,
  disconnectApp,
  disconnectConnectedAccount,
  disconnectSharedApp,
  makeConnectedAccountDefault,
} from "@/lib/api/generated/connections/connections";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { confirmOnReturn } from "./confirm-on-return";
import {
  type ConnectStart,
  startConnect,
  startOf,
} from "./connection-keys-mutations";
import { invalidatePlugins } from "./grant-mutations";
import { pluginKeys } from "./types";

export {
  type BrokeredKeyCheck,
  type BrokeredKeyConnection,
  brokeredConnectionFieldsMutationOptions,
  type ConnectStart,
  connectBrokeredWithFieldsMutationOptions,
  type KeyForm,
  type KeyGuide,
  recheckBrokeredConnectionMutationOptions,
} from "./connection-keys-mutations";
export {
  grantIdOf,
  grantPlugin,
  invalidatePlugins,
  type PluginKind,
  revokePlugin,
  setPluginGrantMutationOptions,
} from "./grant-mutations";
export type { BrokerField } from "./types";

/**
 * Consent-flow connect, confirm, default-account, and disconnect mutations for brokered plugins.
 */

/** What asking the vendor about an account comes back with. */
export type BrokeredConnectionConfirmation = { connected: boolean };

/**
 * Every consent a connect press starts, in one place: in OpenBot Desktop's window the account is
 * confirmed when the window is back in front, whatever screen it is on ({@link confirmOnReturn}).
 */
function confirmedOnReturn(
  queryClient: QueryClient,
  serverId: string,
  shared: boolean,
  start: ConnectStart,
): ConnectStart {
  if (start !== null && "authorizationUrl" in start)
    confirmOnReturn(queryClient, serverId, () =>
      confirmBrokeredConnection(serverId, shared || undefined),
    );
  return start;
}

/**
 * Begin connecting the signed-in person's own account (or, for a Shared app, its shared account).
 */
export function connectAccountMutationOptions(
  returnTo: "settings" | "admin" | "popup" = "settings",
  shared = false,
) {
  return mutationOptions({
    mutationFn: async (
      serverId: string,
      context: MutationFunctionContext,
    ): Promise<ConnectStart> =>
      confirmedOnReturn(
        context.client,
        serverId,
        shared,
        startOf(
          await startConnect(serverId, {
            returnTo,
            shared,
            fallback: "Couldn't connect that account.",
          }),
        ),
      ),
  });
}

/**
 * Connect one more account at an app the person already has an account at: a second mailbox, a
 * work calendar beside a personal one.
 */
export function connectAnotherAccountMutationOptions(
  returnTo: "settings" | "admin" = "settings",
) {
  return mutationOptions({
    mutationFn: async (
      serverId: string,
      context: MutationFunctionContext,
    ): Promise<ConnectStart> =>
      confirmedOnReturn(
        context.client,
        serverId,
        false,
        startOf(
          await startConnect(serverId, {
            returnTo,
            another: true,
            fallback: "Couldn't connect that account.",
          }),
        ),
      ),
  });
}

/** The confirm itself, for {@link confirmBrokeredConnectionMutationOptions} and the window's return. */
async function confirmBrokeredConnection(
  serverId: string,
  shared?: boolean,
): Promise<BrokeredConnectionConfirmation> {
  const options = { fallback: "Couldn't confirm that connection." };
  const confirmShared = () =>
    confirmSharedConnection(
      organizationId(),
      serverId,
      { "Idempotency-Key": idempotencyKey() },
      options,
    );
  if (shared) return confirmShared();
  try {
    return await confirmConnection(
      organizationId(),
      "me",
      serverId,
      { "Idempotency-Key": idempotencyKey() },
      options,
    );
  } catch (error) {
    /*
     * A caller may know the app and not whose account it was: a person's own connection refuses
     * an app with one shared account as a conflict, and that account is then the one to confirm.
     */
    if (
      shared === undefined &&
      error instanceof ClientError &&
      error.status === 409 &&
      error.code === "CONFLICT"
    )
      return confirmShared();
    throw error;
  }
}

/** Ask the vendor whether a brokered connection actually completed. */
export function confirmBrokeredConnectionMutationOptions(
  queryClient: QueryClient,
  shared?: boolean,
) {
  return mutationOptions({
    mutationFn: (serverId: string) =>
      confirmBrokeredConnection(serverId, shared),
    onSettled: () => invalidatePlugins(queryClient),
  });
}

/** Every disconnect of a person's own connection, so the app's page can stop reading it. */
export const disconnectBrokeredMutationKey = [
  ...pluginKeys.all,
  "disconnect",
] as const;

/** Every disconnect of one account, which ends the connection when it was the last. */
export const disconnectBrokeredAccountMutationKey = [
  ...pluginKeys.all,
  "disconnect-account",
] as const;

/**
 * A connection the person just ended: its own reads are dropped rather than read again, since a
 * read would ask for a connection that is gone and answer 404.
 */
async function forgetEndedConnection(
  queryClient: QueryClient,
  serverId: string,
) {
  const own = [pluginKeys.accounts(serverId), pluginKeys.siblings(serverId)];
  for (const queryKey of own) {
    await queryClient.cancelQueries({ queryKey });
    queryClient.removeQueries({ queryKey });
  }
  return queryClient.invalidateQueries({
    queryKey: pluginKeys.all,
    predicate: (query) =>
      !own.some(
        (key) =>
          JSON.stringify(query.queryKey.slice(0, key.length)) ===
          JSON.stringify(key),
      ),
  });
}

/** End the signed-in person's brokered connection (or a Shared app's shared connection). */
export function disconnectBrokeredMutationOptions(
  queryClient: QueryClient,
  shared = false,
) {
  return mutationOptions({
    mutationKey: disconnectBrokeredMutationKey,
    mutationFn: async (serverId: string) => {
      const headers = { "Idempotency-Key": idempotencyKey() };
      const options = { fallback: "Couldn't disconnect that account." };
      await (shared
        ? disconnectSharedApp(organizationId(), serverId, headers, options)
        : disconnectApp(organizationId(), "me", serverId, headers, options));
    },
    onSettled: (_result, error, serverId) =>
      error || shared
        ? invalidatePlugins(queryClient)
        : forgetEndedConnection(queryClient, serverId),
  });
}

const ACCOUNT_FALLBACK = "Couldn't change that account.";

/** Make one of the person's accounts at an app the one their Bots use when they name none. */
export function setDefaultBrokeredAccountMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (variables: { serverId: string; accountId: string }) => {
      await makeConnectedAccountDefault(
        organizationId(),
        "me",
        variables.serverId,
        variables.accountId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: ACCOUNT_FALLBACK },
      );
    },
    onSettled: () => invalidatePlugins(queryClient),
  });
}

/**
 * Disconnect one of the person's accounts at an app and keep the rest. The last one ends the
 * connection, as Disconnect always has.
 */
export function disconnectBrokeredAccountMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationKey: disconnectBrokeredAccountMutationKey,
    mutationFn: (variables: { serverId: string; accountId: string }) =>
      disconnectConnectedAccount(
        organizationId(),
        "me",
        variables.serverId,
        variables.accountId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't disconnect that account." },
      ),
    onSettled: (result, error, variables) =>
      !error && result?.connectionEnded
        ? forgetEndedConnection(queryClient, variables.serverId)
        : invalidatePlugins(queryClient),
  });
}
