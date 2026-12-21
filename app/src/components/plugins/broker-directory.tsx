import { IconKey, IconPlug, IconSearch } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, type LinkOptions, useNavigate } from "@tanstack/react-router";
import * as React from "react";
import {
  DelayedShimmer,
  InlineNotice,
  StatusPill,
} from "@/components/connections/liquid-parts";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SearchField, ShimmerBar } from "@/components/liquid";
import {
  type ConnectInNewTab,
  useConnectInNewTab,
} from "@/components/plugins/connect-in-new-tab";
import { LogoTile, PluginLogo } from "@/components/plugins/plugin-logo";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { addDirectoryAppMutationOptions } from "@/lib/apps/mutations";
import {
  appsQueryOptions,
  type DirectoryApp,
  directoryAppsQueryOptions,
  directorySlug,
} from "@/lib/apps/queries";
import { useManagePaths } from "@/lib/manage-paths";
import {
  type DirectoryAppState,
  directoryAppState,
  directoryConnect,
} from "@/lib/plugins/directory-state";
import {
  consentBreadth,
  coverageWarning,
  keyNeededLine,
  matchingApps,
} from "@/lib/plugins/enablement-notes";
import { invalidatePlugins } from "@/lib/plugins/mutations";
import {
  directoryDescriptions,
  directoryReadFailure,
  type PluginsProvider,
  providerVocabulary,
} from "@/lib/plugins/provider-vocabulary";
import { connectionsQueryOptions } from "@/lib/plugins/queries";

/**
 * The active broker's directory, searched rather than listed.
 *
 * The catalogue on the previous screen is a reviewed handful, and every entry there is a decision
 * somebody made about a vendor. This is a directory nobody here has reviewed, which is why it is a
 * search field and not a list: the only sensible entry point into a directory that size is the name
 * of the app you already came looking for.
 *
 * Adding one is account-wide, and it still reads nothing. Every app here is reached as whoever is
 * asking, so a person's own connection is what makes their own mail or messages readable. In the
 * personal edition Add goes straight on to that connection; in the team edition it is each
 * person's own step, and every added row says whether the person looking has taken it.
 *
 * A COMPONENT AND NOT A ROUTE, so both directory routes are the same screen rather than two that
 * drift. A route file importing another route file is how that drift starts, so neither does. Every
 * vendor word is read from {@link providerVocabulary}; nothing here spells a vendor, and nothing
 * here branches on which one it is — a `provider === "composio"` test inside a screen is the same
 * mistake wearing a conditional.
 */
/** Placeholder rows while the directory loads: enough to fill the view, not to suggest a count. */
const LOADING_ROWS = [96, 132, 84, 148, 108, 120];

export function BrokerDirectory({ provider }: { provider: PluginsProvider }) {
  // The provider's client, which is the app's own one; a screen mounted under another is refetched there.
  const queryClient = useQueryClient();
  const paths = useManagePaths();
  const { directoryLabel } = providerVocabulary(provider);
  const [search, setSearch] = React.useState("");
  /*
   * Debounced, as on People, and for a stronger reason: every distinct term is a cache key of its
   * own and a request to the vendor, so typing a name un-debounced is a round trip per keystroke
   * against somebody else's rate limit.
   */
  const [query, setQuery] = React.useState("");
  React.useEffect(() => {
    const timer = setTimeout(() => setQuery(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const apps = useQuery(directoryAppsQueryOptions(query));
  /*
   * WHAT A FAILED ADD SAID, KEPT WHERE A SECOND ADD CANNOT ERASE IT.
   *
   * ONE OBSERVER SERVES EVERY BUTTON, which is what `enable.variables` below is already written
   * around — and the same fact makes `enable.error` unusable as the place a refusal lives.
   * `MutationObserver.mutate` does `this.#currentMutation?.removeObserver(this)` and rebuilds, so
   * `error`, `isPending` and `variables` describe ONLY the most recent press. An admin pressing Add
   * on Slack and then, a beat later, on Gmail watched Slack's row revert from "Adding…" to "Add"
   * with its request still in flight — and when Slack came back 409, or 503, or carrying the
   * vendor's own sentence about a bad key, the banner never showed it, because `enable.error` was
   * Gmail's and Gmail's was null. What was left was a row saying "Add" and no record of a failure.
   *
   * THE MUTATION-LEVEL `onError` STILL FIRES AFTER `removeObserver`, which is why this works and
   * reading the observer does not. It is the shape the sibling grant screen already uses
   * (`plugin-bot-page.tsx`), arriving at the one screen that was reading the observer instead.
   */
  const [enableError, setEnableError] = React.useState<string | null>(null);
  /*
   * AND WHICH ROWS ARE IN FLIGHT, FOR THE SAME REASON AND OUT OF THE SAME HOOKS.
   *
   * `enable.isPending && enable.variables?.directoryEntryId === entry.id` is the observer again: it names the
   * most recent press and no other, so pressing Add on a second app put the FIRST row back to "Add"
   * with its request still open — an invitation to press it again, which asks the server to enable
   * an app it is already enabling. A set of slugs is what survives the rebuild, added in `onMutate`
   * and removed in `onSettled` so it drains on a refusal exactly as it does on a success.
   */
  const [adding, setAdding] = React.useState<ReadonlySet<string>>(new Set());
  const personal = paths.edition === "personal";
  /*
   * WHETHER EACH ADDED APP IS CONNECTED, which the directory itself cannot say: it knows an app is
   * added, and adding records the app without signing anybody in to it. These are the reads the
   * Connections list and the app's page answer the same question from.
   */
  const plugins = useQuery(appsQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  /*
   * ONE SIGN-IN AT A TIME, IN A NEW TAB, the way a Bot's Connect card starts one
   * (`AppAccessAction`). `signingIn` names the row it is for, so only that row says it is waiting.
   */
  const tab = useConnectInNewTab();
  const [signingIn, setSigningIn] = React.useState<string | null>(null);
  const navigate = useNavigate();
  const enable = useMutation({
    ...addDirectoryAppMutationOptions(queryClient),
    onMutate: (input: { directoryEntryId: string }) => {
      setEnableError(null);
      setAdding((held) => new Set(held).add(input.directoryEntryId));
    },
    onError: (thrown: Error) => setEnableError(thrown.message),
    /*
     * SPELLED OUT RATHER THAN INHERITED, because the spread above carries an `onSettled` of its own
     * — `invalidatePlugins` — and a second one here replaces it rather than running beside it. The
     * refetch is what turns the added row into its connection state, so dropping it would leave the list claiming
     * the app is still addable until something else invalidated.
     */
    onSettled: (_data, _error, input) => {
      setAdding((held) => {
        const left = new Set(held);
        left.delete(input.directoryEntryId);
        return left;
      });
      return invalidatePlugins(queryClient);
    },
  });
  const listed = matchingApps(apps.data ?? []);
  const stateOf = (entry: DirectoryApp) =>
    directoryAppState(entry, {
      servers: plugins.data,
      connections: connections.data?.connections,
    });

  /*
   * WATCHED WHILE THE SIGN-IN IS OPEN in the other tab: the connections are read again every two
   * seconds until the row reads connected, and then the wait ends. Coming back from the tab proves
   * nothing, so the server is what is asked.
   */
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
  const signedIn =
    signingIn !== null &&
    listed.some(
      (entry) => entry.id === signingIn && stateOf(entry).kind === "connected",
    );
  React.useEffect(() => {
    if (!signedIn) return;
    stopWaiting();
    setSigningIn(null);
  }, [signedIn, stopWaiting]);

  /*
   * An app that turned out to take a key goes to its page with the key form open: there is no
   * sign-in page to send anybody to.
   */
  const openKeyForm = React.useCallback(
    (serverId: string) =>
      void navigate({
        to: "/connections/$key",
        params: { key: serverId },
        search: { connect: true },
      }),
    [navigate],
  );
  const signingInServer = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!tab.needsKey || !signingInServer.current) return;
    if (personal) openKeyForm(signingInServer.current);
  }, [tab.needsKey, personal, openKeyForm]);

  /** Start this person's own sign-in to an app that is already added. */
  const connect = (entryId: string, serverId: string) => {
    setEnableError(null);
    stopWaiting();
    setSigningIn(entryId);
    signingInServer.current = serverId;
    tab.open(serverId);
  };

  /*
   * ADD, AND IN THE PERSONAL EDITION GO STRAIGHT ON TO CONNECTING. The one person is also the admin,
   * so adding an app and signing in to it are one decision. An app that signs in opens its sign-in in
   * a new tab on the same press (the tab is claimed on the click, before the app is added, or the
   * browser blocks it). An app that takes a key opens its page with the key form. In the team
   * edition Add stays the admin's act for everybody, and the row then says the admin's own account
   * isn't connected.
   */
  const add = (entry: DirectoryApp) => {
    const how = directoryConnect(entry);
    if (personal && how === "sign-in") {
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
    if (personal && how === "key") {
      enable
        .mutateAsync({ directoryEntryId: entry.id })
        .then(openKeyForm, () => {
          // Said by the mutation's own `onError`.
        });
      return;
    }
    enable.mutate({ directoryEntryId: entry.id });
  };
  const tabError = signingIn ? tab.error : null;

  return (
    <PageShell
      backButton={{ label: paths.pluginsLabel, linkProps: paths.plugins() }}
      description={directoryDescriptions(paths.edition).page}
      title={directoryLabel}
    >
      <PageSection
        description={directoryDescriptions(paths.edition).search}
        title="Apps"
      >
        {enableError || tabError ? (
          <InlineNotice className="mt-3 break-words">
            {enableError ?? tabError}
          </InlineNotice>
        ) : null}

        <SearchField
          aria-label="Search apps"
          className="mt-3"
          onValueChange={setSearch}
          placeholder="Search by app name"
          value={search}
        />

        {/*
         * Pending, error, empty, rows. Pending draws placeholder rows: the full directory takes a
         * couple of seconds to arrive, and a bare search box over blank space read as a page with
         * nothing on it. They assert nothing, so no sentence claims anything mid-fetch.
         */}
        {apps.isPending ? (
          <DelayedShimmer label="Loading apps">
            {/* The count's line, then rows as tall as real ones, so the list arrives in place. */}
            <div className="mt-3 flex h-4 items-center px-1">
              <ShimmerBar h={10} w={168} />
            </div>
            <PageRows className="mt-2">
              {LOADING_ROWS.map((width, index) => (
                <React.Fragment key={width}>
                  {index > 0 ? <Separator /> : null}
                  <div className="flex min-h-16 items-center gap-3 px-3 py-3">
                    <ShimmerBar h={36} radius={8} w={36} />
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      <ShimmerBar h={12} w={width} />
                      <ShimmerBar h={10} w="64%" />
                    </div>
                    <ShimmerBar h={32} round w={56} />
                  </div>
                </React.Fragment>
              ))}
            </PageRows>
          </DelayedShimmer>
        ) : apps.error ? (
          <InlineNotice
            className="mt-3"
            onRetry={() => void apps.refetch()}
            retrying={apps.isFetching}
          >
            {/*
             * The server's own sentence, as the enable failure above already does. A keyless
             * deployment is refused with one naming the key's environment variable, and that name is
             * the single thing an operator who reached this URL needs to read; the derived line
             * stays as the fallback for a failure that arrived carrying no message of its own.
             */}
            {apps.error.message || directoryReadFailure(provider)}
          </InlineNotice>
        ) : listed.length === 0 ? (
          <PageEmpty
            icon={query ? IconSearch : IconPlug}
            title={query ? "No matches" : "No apps"}
          >
            {query
              ? `No app matches "${query}".`
              : "No apps to show yet. Try again in a moment."}
          </PageEmpty>
        ) : (
          <>
            {/* How many there are, before the list: with no search, this is the whole directory. */}
            <p className="mt-3 px-1 text-muted-foreground text-xs tabular-nums">
              {query
                ? `${listed.length.toLocaleString()} ${listed.length === 1 ? "match" : "matches"}`
                : `${listed.length.toLocaleString()} apps. Search by name to narrow them.`}
            </p>
            <PageRows className="mt-2">
              {listed.map((entry, index) => {
                // One mutation serves every row, so which rows are mid-request is tracked beside it
                // rather than read off it. See `adding` above.
                const isAdding = adding.has(entry.id);
                const state = stateOf(entry);
                const mine = signingIn === entry.id;

                return (
                  <React.Fragment key={entry.id}>
                    {/* The test id names the screen, not the vendor: this module draws whichever
                      broker is active, and the id is not user-visible. */}
                    <Item
                      data-testid={`directory-${directorySlug(entry.id) ?? entry.id}`}
                      size="sm"
                    >
                      {/* The vendor's own mark where the broker supplies one, and its initial where it
                        does not, so a list of third parties still has a fixed left edge. */}
                      <LogoTile className="self-start">
                        <PluginLogo logo={entry.logo} name={entry.title} />
                      </LogoTile>
                      <ItemContent className="min-w-0">
                        {/* The size of the decision, stated before it is made: an app is not one
                          tool, and "167 actions" is what says so. */}
                        <ItemTitle className="w-auto flex-wrap gap-x-2 gap-y-0">
                          <span className="min-w-0 truncate">
                            {entry.title}
                          </span>
                          <span className="font-normal text-muted-foreground text-xs tabular-nums">
                            {entry.actionCount} actions
                          </span>
                        </ItemTitle>
                        <ItemDescription className="max-sm:line-clamp-3">
                          {entry.summary}
                        </ItemDescription>
                        <KeyNeededNote app={entry} />
                        {entry.appId !== null ? null : (
                          <CoverageNote app={entry} />
                        )}
                        {entry.appId !== null ? null : (
                          <BreadthNote app={entry} />
                        )}
                        {mine ? (
                          <SignInNote name={entry.title} tab={tab} />
                        ) : null}
                      </ItemContent>
                      {/* On the title's line at every width: one press or one word, never a pile. */}
                      <ItemActions className="shrink-0 self-start">
                        {/*
                         * An app this deployment already has says where it stands rather than
                         * offering Add again. A second Add would ask the server to record an app it
                         * already holds, and there is nothing on the row to suggest that would be
                         * harmless.
                         */}
                        {state.kind === "addable" ? (
                          <Button
                            disabled={isAdding || (mine && tab.pending)}
                            onClick={() => add(entry)}
                            size="sm"
                            variant="secondary"
                          >
                            {isAdding ? "Adding…" : "Add"}
                          </Button>
                        ) : (
                          <DirectoryRowState
                            connectLink={
                              directoryConnect(entry) === "key" &&
                              state.kind === "not_connected"
                                ? personal
                                  ? {
                                      to: "/connections/$key",
                                      params: { key: state.serverId },
                                      search: { connect: true },
                                    }
                                  : paths.plugin(state.serverId)
                                : null
                            }
                            name={entry.title}
                            onConnect={
                              state.kind === "not_connected"
                                ? () => connect(entry.id, state.serverId)
                                : undefined
                            }
                            opening={mine && tab.pending}
                            personal={personal}
                            state={state}
                            waiting={mine && waiting}
                          />
                        )}
                      </ItemActions>
                    </Item>
                    {index !== listed.length - 1 && <Separator />}
                  </React.Fragment>
                );
              })}
            </PageRows>
          </>
        )}
      </PageSection>
      {/* Supabots' step before a sign-in, in Supabots Desktop's window. */}
      {tab.consentStep}
    </PageShell>
  );
}

/**
 * "Needs a key from 1Password" on an app that takes a key typed in, so nobody who expected a
 * sign-in is surprised at Connect. Drawn whether or not the app is added: the person connecting
 * reads this list too. Draws nothing for an app you sign in to.
 */
export function KeyNeededNote({ app }: { app: DirectoryApp }) {
  const line = keyNeededLine(app);
  if (!line) return null;
  return (
    <p
      className="flex items-center gap-1 text-muted-foreground text-xs"
      data-testid="key-needed"
    >
      <IconKey aria-hidden="true" className="size-3.5 shrink-0" />
      {line}
    </p>
  );
}

/** The warning on a row, shown before Add is pressed. Draws nothing when there is none. */
export function CoverageNote({ app }: { app: DirectoryApp }) {
  const warning = coverageWarning(app);
  if (!warning) return null;
  return (
    <p className="text-muted-foreground text-xs" data-testid="coverage-warning">
      {warning}
    </p>
  );
}

/** The breadth line on a row, shown before Add is pressed. Draws nothing when there is none. */
export function BreadthNote({ app }: { app: DirectoryApp }) {
  const breadth = consentBreadth(app);
  if (!breadth) return null;
  return (
    <p className="text-muted-foreground text-xs" data-testid="breadth-note">
      {breadth}
    </p>
  );
}

/**
 * Where an added app stands, and the press that moves it on.
 *
 * "Not connected" with Connect beside it until this person's own account is connected, never
 * "Added" on its own: adding an app signs nobody in. The team edition says it is added too, since
 * there the admin added it for everybody and their own account is a separate step.
 */
function DirectoryRowState({
  state,
  name,
  personal,
  onConnect,
  connectLink,
  opening,
  waiting,
}: {
  state: Exclude<DirectoryAppState, { kind: "addable" }>;
  name: string;
  personal: boolean;
  onConnect: (() => void) | undefined;
  /** Where Connect goes for an app that takes a key: its page, with the key form. */
  connectLink: LinkOptions | null;
  opening: boolean;
  waiting: boolean;
}) {
  // Still being read: the pill's box, so the column's edge does not move when the word arrives.
  if (state.kind === "loading")
    return (
      <span aria-hidden="true" className="flex h-8 items-center">
        <ShimmerBar h={20} round w={64} />
      </span>
    );
  if (state.kind === "added")
    return (
      <span className="flex h-8 items-center">
        <StatusPill>Added</StatusPill>
      </span>
    );
  if (state.kind === "connected")
    return (
      <span className="flex h-8 items-center">
        <StatusPill dot tone="success">
          Connected
        </StatusPill>
      </span>
    );
  return (
    <>
      {/* Said by the button beside it on a phone, where the two would crowd the app's name. */}
      <StatusPill
        className="max-sm:sr-only"
        data-testid="directory-not-connected"
      >
        {personal ? "Not connected" : "Added, not connected"}
      </StatusPill>
      {connectLink ? (
        <Button
          render={<Link {...connectLink} />}
          aria-label={`Connect ${name}`}
          size="sm"
          variant="secondary"
        >
          Connect
        </Button>
      ) : (
        <Button
          aria-label={opening || waiting ? undefined : `Connect ${name}`}
          disabled={opening}
          onClick={onConnect}
          size="sm"
          variant="secondary"
        >
          {waiting
            ? `Waiting for ${name}…`
            : opening
              ? "Opening sign-in…"
              : "Connect"}
        </Button>
      )}
    </>
  );
}

/** Under the row whose sign-in is open: where to finish it, or the link when the tab was blocked. */
function SignInNote({ name, tab }: { name: string; tab: ConnectInNewTab }) {
  if (tab.blockedUrl)
    return (
      <p className="text-xs" role="status">
        This browser blocked the tab.{" "}
        <a
          className="liquid-focus rounded-xs underline decoration-foreground/30 underline-offset-2 transition-colors duration-fast ease-out hover:decoration-foreground"
          href={tab.blockedUrl}
          rel="noreferrer"
          target="_blank"
        >
          Open {name}'s sign-in
        </a>
        .
      </p>
    );
  if (tab.waiting)
    return (
      <p className="text-muted-foreground text-xs" role="status">
        Finish signing in to {name} in the tab that opened.
      </p>
    );
  return null;
}
