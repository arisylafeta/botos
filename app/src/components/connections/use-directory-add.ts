import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as React from "react";
import { useConnectInNewTab } from "@/components/plugins/connect-in-new-tab";
import { addDirectoryAppMutationOptions } from "@/lib/apps/mutations";
import { appsQueryOptions, type DirectoryApp } from "@/lib/apps/queries";
import {
  directoryAppState,
  directoryConnect,
} from "@/lib/plugins/directory-state";
import { invalidatePlugins } from "@/lib/plugins/mutations";
import {
  connectionsQueryOptions,
  personalConnections,
} from "@/lib/plugins/queries";

/**
 * Add a directory app from Connections and, in the personal edition, go straight on to connecting
 * it: the one person is also the admin, so adding and signing in are one press.
 *
 * THE SAME FLOW AS BROWSE APPS (`components/plugins/broker-directory.tsx`), for the same reasons
 * spelled out there: a sign-in opens in a new tab claimed on the click (or the browser blocks it), a
 * key app opens its page with the key form, the rows in flight are a set rather than the mutation's
 * last `variables`, and a refusal is kept in state where a second press cannot erase it.
 */
export function useDirectoryAdd() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const plugins = useQuery(appsQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  const tab = useConnectInNewTab();
  const [error, setError] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState<ReadonlySet<string>>(new Set());
  const [signingIn, setSigningIn] = React.useState<string | null>(null);
  const signingInServer = React.useRef<string | null>(null);

  const enable = useMutation({
    ...addDirectoryAppMutationOptions(queryClient),
    onMutate: (input: { directoryEntryId: string }) => {
      setError(null);
      setAdding((held) => new Set(held).add(input.directoryEntryId));
    },
    onError: (thrown: Error) => setError(thrown.message),
    onSettled: (_data, _error, input) => {
      setAdding((held) => {
        const left = new Set(held);
        left.delete(input.directoryEntryId);
        return left;
      });
      return invalidatePlugins(queryClient);
    },
  });

  const stateOf = React.useCallback(
    (entry: DirectoryApp) =>
      directoryAppState(entry, {
        servers: plugins.data,
        connections: connections.data?.connections,
      }),
    [plugins.data, connections.data],
  );

  const openKeyForm = React.useCallback(
    (serverId: string) =>
      void navigate({
        to: "/connections/$key",
        params: { key: serverId },
        search: { connect: true },
      }),
    [navigate],
  );

  // Watched while the sign-in is open in the other tab; the server is what is asked.
  const { waiting, stopWaiting } = tab;
  React.useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      void queryClient.invalidateQueries({
        queryKey: connectionsQueryOptions().queryKey,
      });
    }, 2_000);
    return () => clearInterval(timer);
  }, [waiting, queryClient]);

  React.useEffect(() => {
    if (!tab.needsKey || !signingInServer.current) return;
    openKeyForm(signingInServer.current);
  }, [tab.needsKey, openKeyForm]);

  // The wait ends once the server lists this person's connection to the app.
  const signedIn =
    signingIn !== null &&
    signingInServer.current !== null &&
    personalConnections(connections.data?.connections ?? []).some(
      (row) => row.serverId === signingInServer.current && row.revoked !== true,
    );
  React.useEffect(() => {
    if (!signedIn) return;
    stopWaiting();
    setSigningIn(null);
  }, [signedIn, stopWaiting]);

  const add = (entry: DirectoryApp) => {
    const how = directoryConnect(entry);
    if (how === "sign-in") {
      stopWaiting();
      setSigningIn(entry.id);
      signingInServer.current = null;
      tab.openAfter(async () => {
        const serverId = await enable.mutateAsync({
          directoryEntryId: entry.id,
        });
        signingInServer.current = serverId;
        return serverId;
      });
      return;
    }
    if (how === "key") {
      enable
        .mutateAsync({ directoryEntryId: entry.id })
        .then(openKeyForm, () => {
          // Said by the mutation's own `onError`.
        });
      return;
    }
    enable.mutate({ directoryEntryId: entry.id });
  };

  const connect = (entry: DirectoryApp, serverId: string) => {
    if (directoryConnect(entry) === "key") {
      openKeyForm(serverId);
      return;
    }
    setError(null);
    stopWaiting();
    setSigningIn(entry.id);
    signingInServer.current = serverId;
    tab.open(serverId);
  };

  return {
    add,
    connect,
    stateOf,
    isAdding: (entry: DirectoryApp) => adding.has(entry.id),
    /** This row's sign-in is opening or open in the other tab. */
    isSigningIn: (entry: DirectoryApp) =>
      signingIn === entry.id && (tab.pending || waiting),
    signingIn,
    error: error ?? (signingIn ? tab.error : null),
    blockedUrl: signingIn ? tab.blockedUrl : null,
    consentStep: tab.consentStep,
  };
}

export type DirectoryAdd = ReturnType<typeof useDirectoryAdd>;
