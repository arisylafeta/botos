import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  connectApp,
  connectSharedApp,
  recheckConnection,
  recheckSharedConnection,
} from "@/lib/api/generated/connections/connections";
import type {
  ConnectionStart as ApiConnectionStart,
  ConnectAppRequest,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { desktopShell } from "@/lib/desktop/shell";
import { invalidatePlugins } from "./grant-mutations";
import type { BrokerField } from "./types";

/**
 * Connection-start helpers and typed API-key brokered connection mutations.
 */

/**
 * What one press of Connect started: a consent page to visit, an account that is already
 * connected, or `null` for neither (an app whose key somebody types).
 */
export type ConnectStart =
  | { authorizationUrl: string }
  | { connected: true }
  | null;

/**
 * Where a person gets the key an app asks for: what to do there, and the provider's own page for
 * it. `url` is null where nobody has a page to point at; the steps are always there.
 */
export type KeyGuide = { steps: string; url: string | null };

/** What the first press on a key app answers: the boxes to fill in, and where the key comes from. */
export type KeyForm = { fields: BrokerField[]; guide: KeyGuide | null };

/** What handing a key over comes back with. */
export type BrokeredKeyConnection = {
  connected: boolean;
  verified: boolean;
  probe: string | null;
};

/** What spending a call on a key comes back with. */
export type BrokeredKeyCheck = {
  verified: boolean;
  verifiedAt: string | null;
  probe: string | null;
};

/**
 * One press of Connect, at the person's own connection or, for a Shared app, the app's shared one.
 * Where the person comes back to is one of OpenBot's own pages: the app's page for admins, the
 * person's connection page, or OpenBot Desktop when the press came from its window.
 */
export function startConnect(
  serverId: string,
  press: {
    returnTo: "settings" | "admin" | "popup";
    fallback: string;
    shared?: boolean;
    another?: boolean;
    values?: Record<string, string>;
  },
): Promise<ApiConnectionStart> {
  const headers = { "Idempotency-Key": idempotencyKey() };
  const options = { fallback: press.fallback };
  if (press.shared)
    return connectSharedApp(
      organizationId(),
      serverId,
      {
        returnTo: desktopShell() ? "desktop" : "apps",
        ...(press.values ? { values: press.values } : {}),
      },
      headers,
      options,
    );
  const body: ConnectAppRequest = {
    returnTo: desktopShell()
      ? "desktop"
      : press.returnTo === "admin"
        ? "apps"
        : press.returnTo === "popup"
          ? "popup"
          : "connections",
    ...(press.another ? { anotherAccount: true } : {}),
    ...(press.values ? { values: press.values } : {}),
  };
  return connectApp(organizationId(), "me", serverId, body, headers, options);
}

/** A sign-in page to visit, an account already connected, or `null` for a key form. */
export function startOf(start: ApiConnectionStart): ConnectStart {
  if (start.next === "connected") return { connected: true };
  if (start.next === "consent")
    return { authorizationUrl: start.authorizationUrl };
  return null;
}

/**
 * Ask what an app wants typed in, for the apps nobody consents to.
 */
export function brokeredConnectionFieldsMutationOptions(
  returnTo: "settings" | "admin" = "settings",
  shared = false,
) {
  return mutationOptions({
    mutationFn: async (serverId: string): Promise<KeyForm | null> => {
      const start = await startConnect(serverId, {
        returnTo,
        shared,
        fallback: "Couldn't find out what this app needs.",
      });
      if (start.next !== "form") return null;
      return {
        // The form a person fills in: no default reads as no key at all, as it always has.
        fields: start.fields.map(({ default: seeded, ...field }) =>
          seeded === null ? field : { ...field, default: seeded },
        ),
        guide: start.guide,
      };
    },
  });
}

/**
 * Finish a key-based connection with what the person typed, erasing the typed values in `finally`
 * so credentials never linger in mutation state.
 */
export function connectBrokeredWithFieldsMutationOptions(
  queryClient: QueryClient,
  returnTo: "settings" | "admin" = "settings",
  shared = false,
) {
  return mutationOptions({
    mutationFn: async (variables: {
      serverId: string;
      values: Record<string, string>;
    }): Promise<BrokeredKeyConnection> => {
      try {
        const start = await startConnect(variables.serverId, {
          returnTo,
          shared,
          values: variables.values,
          fallback: "Couldn't connect that account.",
        });
        return start.next === "connected"
          ? {
              connected: true,
              verified: start.verified === true,
              probe: start.checkedAction,
            }
          : { connected: false, verified: false, probe: null };
      } finally {
        // Taken or refused, the request is over and this copy has nothing left to do.
        variables.values = {};
      }
    },
    onSettled: () => invalidatePlugins(queryClient),
  });
}

/**
 * Spend one read-only call at the vendor to find out whether a key still works.
 */
export function recheckBrokeredConnectionMutationOptions(
  queryClient: QueryClient,
  shared = false,
) {
  return mutationOptions({
    mutationFn: async (serverId: string): Promise<BrokeredKeyCheck> => {
      const headers = { "Idempotency-Key": idempotencyKey() };
      const options = { fallback: "Couldn't check that connection." };
      const check = shared
        ? await recheckSharedConnection(
            organizationId(),
            serverId,
            headers,
            options,
          )
        : await recheckConnection(
            organizationId(),
            "me",
            serverId,
            headers,
            options,
          );
      return {
        verified: check.verified,
        verifiedAt: check.verifiedAt,
        probe: check.checkedAction,
      };
    },
    onSettled: () => invalidatePlugins(queryClient),
  });
}
