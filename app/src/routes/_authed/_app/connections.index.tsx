import {
  IconChevronRight,
  IconPlug,
  IconPlus,
  IconSearch,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import * as React from "react";
import { AppIcon } from "@/components/connections/app-icon";
import {
  CAPABILITIES_SHELL_CLASS,
  CRISP_CARD_SURFACE,
  DelayedShimmer,
  InlineNotice,
  type PillTone,
  StatusDot,
  StatusPill,
} from "@/components/connections/liquid-parts";
import {
  type DirectoryAdd,
  useDirectoryAdd,
} from "@/components/connections/use-directory-add";
import { SurfaceCard } from "@/components/layout/page-parts";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  PrimaryButton,
  SearchField,
  SecondaryGlassButton,
  SegmentedTabs,
  ShimmerBar,
} from "@/components/liquid";
import { providerIcon } from "@/components/settings/linked-accounts";
import {
  linkedNotice,
  visibleLinkedNotice,
} from "@/components/settings/linked-notice";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  appSetupQueryOptions,
  appsQueryOptions,
  catalogueQueryOptions,
  type DirectoryApp,
  directorySlug,
} from "@/lib/apps/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { brandSlug } from "@/lib/connections/brand-logos";
import { useConnectApp } from "@/lib/connections/connect-app";
import {
  cachedDirectoryQueryOptions,
  directorySlugOf,
  popularApps,
  searchDirectory,
  storeDirectory,
} from "@/lib/connections/directory-cache";
import {
  ALWAYS_ON_APP,
  type ConnectionRow,
  connectionRows,
  personalConnectionRows,
} from "@/lib/connections/rows";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  identityProvidersQueryOptions,
  linkedAccountsQueryOptions,
} from "@/lib/identity/queries";
import { keyedLookup } from "@/lib/lookup";
import { useManagePaths } from "@/lib/manage-paths";
import {
  addedByUrlListedOn,
  brokeredAccountsListedOn,
  serversListedFor,
  sharedAccountsListedOn,
} from "@/lib/plugins/listed";
import { directoryProvider } from "@/lib/plugins/provider-vocabulary";
import {
  connectionsQueryOptions,
  personalConnections,
} from "@/lib/plugins/queries";
import { searchTextEntry } from "@/lib/search-text";
import { cn } from "@/lib/utils";

/**
 * The services a Bot reads as you.
 *
 * Yours, not the deployment's. An administrator decides which vendors this deployment may reach at
 * all; this is the other half of that decision, and it is one nobody can make for you — there is no
 * endpoint for an administrator to connect an account on somebody's behalf. A Bot calling one of
 * these runs on your own grant, so it sees exactly what you can see and nothing else.
 */
export const Route = createFileRoute("/_authed/_app/connections/")({
  component: RouteComponent,
  /*
   * `?connected=` is how the OAuth callback reports back, carrying a server key on success and
   * `failed` otherwise. `?linked=` is the same for the GitHub account-link callback: `github` on
   * success, `github-taken` when that GitHub account belongs to another OpenBot user, `failed`
   * otherwise (see linked-notice.ts). Each is the only channel available: the callback is a
   * redirect from another company's server, so there is no response body to read.
   *
   * The key is omitted rather than set to undefined. Present-but-undefined makes `search` a required
   * prop on every Link to this route, which is a lot of ripple for a parameter only the callback sets.
   *
   * EACH IS READ AS TEXT WHATEVER THE ROUTER PARSED IT INTO (`searchText`): the router JSON-parses
   * search values, so a server key or reason code that happens to be digits or JSON-shaped arrives
   * as a number or an object, and a `typeof` guard would quietly turn the callback's report into
   * no report at all.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { connected?: string; authorized?: string; linked?: string } => ({
    ...searchTextEntry("connected", search.connected),
    /*
     * A CHANNEL OF ITS OWN, BESIDE `?connected=` AND NEVER FOLDED INTO IT. That one is the Composio
     * OAuth callback's and carries a server key or `failed`; this one is the brokered per-action
     * verifier's and carries a reason code. Two senders answering different questions on one
     * parameter is how a notice comes to be drawn for the wrong thing.
     */
    ...searchTextEntry("authorized", search.authorized),
    ...searchTextEntry("linked", search.linked),
  }),
});

/**
 * WHAT THE VERIFIER REFUSED, IN WORDS — AND THE WORDS LIVE HERE AND NOWHERE ELSE.
 *
 * THE SENTENCE NEVER TRAVELS IN THE URL. A message rendered from a query string is a message
 * anybody can author on this deployment's own origin: a link could be sent around carrying whatever
 * sentence its author liked, shown in this page's own voice under this deployment's own address.
 * What travels is an opaque code the server chose from a closed set, and this map is the only place
 * it becomes something a person reads — which is also what keeps one sentence from being maintained
 * in two places that drift apart.
 *
 * AN UNRECOGNISED CODE DRAWS NOTHING, deliberately. A code this build does not know is either
 * somebody probing the parameter or a deployment mid-upgrade, and a generic "something went wrong"
 * for both would be a sentence that tells a person nothing and an invitation to keep trying.
 *
 * A MAP, NOT AN OBJECT, BECAUSE THE KEY COMES OUT OF A URL. An object literal inherits from
 * `Object.prototype`, so an object lookup answers `toString`, `constructor` and `__proto__` with
 * members nobody put here — none of them nullish, so no `?? null` turns them back into "draws
 * nothing", and `Record<string, string>` says they cannot happen so the compiler never asks. What
 * reached the page was a function (an alert with nothing in it) or, for `__proto__`, an object,
 * which React refuses to draw: "Objects are not valid as a React child" took the whole Connected
 * accounts screen down for whoever opened the link. A `Map` holds only what was put in it, so the
 * unrecognised code and the borrowed member are once again the same case, by construction rather
 * than by a list of names to keep out.
 */
export const AUTHORIZATION_NOTICES: ReadonlyMap<string, string> = new Map([
  [
    "no-broker",
    "Connecting apps isn't set up yet, so nothing was recorded. Ask an admin to set it up.",
  ],
  [
    "not-supported",
    "Apps here connect once, with Connect on the app's page. They aren't authorized one action at a time.",
  ],
  [
    "missing-handle",
    "That link doesn't say which authorization it finishes, so nothing was done. Start again from the app's page.",
  ],
  [
    "no-attempt",
    "There's no authorization in progress for you to finish. It may have expired, or started in another session. Start again from the app's page.",
  ],
  [
    "vendor-unavailable",
    "The app didn't answer when Supabots tried to finish that authorization, so nothing was recorded. Try the link again in a moment.",
  ],
  [
    "not-your-authorization",
    "That link doesn't match the authorization you have in progress, so nothing was recorded. Finish it in the tab you started it in, or start again from the app's page.",
  ],
  [
    "not-finished",
    "That authorization hasn't finished yet, so nothing was recorded. Finish it at the app, then open the link again.",
  ],
  [
    "authorization-failed",
    "The app didn't complete that authorization, so nothing was recorded. Start again from the app's page.",
  ],
  [
    "context-changed",
    "That app's account changed while the authorization was open, so nothing was recorded. Access given to the old account was removed. Start again from the app's page.",
  ],
  [
    "name-changed",
    "That authorization was started before an update changed how Supabots signs you in to the app, so nothing was recorded. Press Connect on the app's page to start again.",
  ],
  [
    "not-permitted",
    "You can't connect that app's account anymore, so nothing was recorded. Your access or the app's setup changed while the authorization was open. Ask an admin if you expected to finish it.",
  ],
  [
    "cancelled",
    "That authorization was cancelled while it was being finished, so nothing was recorded. The access it gave was removed.",
  ],
  [
    "cancelled-left-live",
    "That authorization was cancelled while it was being finished, so nothing was recorded. The access it gave couldn't be removed, so the app may still allow the action you cancelled. To remove it, disconnect the app from its page, then connect again and authorize only what you want.",
  ],
  [
    "not-recorded",
    "Couldn't record that authorization, so nothing was saved. Start again from the app's page, or ask an admin if it keeps happening.",
  ],
]);

/**
 * The personal edition's words for the codes whose team sentence sends somebody to an admin. It has
 * one person and no admin: they set connecting apps up themselves (Settings, Setup), and nobody else
 * changes what they can reach. Every other code reads the same in both editions.
 */
export const PERSONAL_AUTHORIZATION_NOTICES: ReadonlyMap<string, string> =
  new Map([
    [
      "no-broker",
      "Connecting apps isn't set up yet, so nothing was recorded. Set it up in Settings under Setup.",
    ],
    [
      "not-permitted",
      "You can't connect that app's account anymore, so nothing was recorded. The app's setup changed while the authorization was open. Start again from the app's page.",
    ],
    [
      "not-recorded",
      "Couldn't record that authorization, so nothing was saved. Start again from the app's page, or check Supabots' logs if it keeps happening.",
    ],
  ]);

/** The sentence for a code the verifier sent back, or null for one this build does not know. */
export function authorizationNoticeFor(
  authorized: string | undefined,
  edition: "team" | "personal" = "team",
): string | null {
  if (!authorized) return null;
  const team = keyedLookup(AUTHORIZATION_NOTICES, authorized) ?? null;
  if (team === null || edition !== "personal") return team;
  return keyedLookup(PERSONAL_AUTHORIZATION_NOTICES, authorized) ?? team;
}

function RouteComponent() {
  const { connected: outcome, authorized, linked } = Route.useSearch();
  /*
   * ALL THREE READ ONCE HERE, AND ALL THREE DROPPED FROM THE URL BELOW — not just `?linked=`.
   *
   * Every parameter this screen accepts is a report of something that has already happened: the
   * Composio callback's `?connected=`, the brokered verifier's `?authorized=` and the GitHub
   * account-link callback's `?linked=`. A report is news exactly once. Left in the address bar it
   * is read again on every reload and on every back-navigation, so a failure that is minutes old
   * is redrawn as though it had just happened.
   *
   * THE SNAPSHOT IS WHAT THE PAGE DRAWS FROM, and it is why the strip can be unconditional. The
   * verifier's CODE is what is held, not its sentence: the sentence depends on the edition, and the
   * edition may not have been read yet on the first render.
   */
  const [arrival] = React.useState(() => ({
    outcome,
    authorized,
    linked: linkedNotice(linked),
  }));
  /* The same cached list the Linked accounts section reads, so a Disconnect there retracts a success here. */
  const links = useQuery(linkedAccountsQueryOptions());
  const providers = useQuery(identityProvidersQueryOptions());
  const notice = visibleLinkedNotice(arrival.linked, links.data);
  const navigate = Route.useNavigate();
  /*
   * ONE NAVIGATE FOR ALL THREE, never one per parameter. `search` replaces the whole object, so two
   * effects each dropping their own key race.
   */
  React.useEffect(() => {
    if (
      outcome === undefined &&
      authorized === undefined &&
      linked === undefined
    ) {
      return;
    }
    navigate({
      search: ({ connected: _c, authorized: _a, linked: _l, ...rest }) => rest,
      replace: true,
    });
  }, [outcome, authorized, linked, navigate]);
  const [search, setSearch] = React.useState("");
  const [show, setShow] = React.useState<ShowFilter>("all");
  const [directoryCategory, setDirectoryCategory] =
    React.useState<string>("popular");
  const me = useQuery(currentUserQueryOptions());
  const apps = useQuery(appsQueryOptions());
  const catalogue = useQuery(catalogueQueryOptions());
  const setup = useQuery(appSetupQueryOptions());
  /* The three reads the apps on this page come from, waited for and failed together. */
  const appReads = [apps, catalogue, setup];
  const appsError = appReads.find((read) => read.error)?.error ?? null;
  const appsFetching = appReads.some((read) => read.isFetching);
  const connections = useQuery(connectionsQueryOptions());

  /*
   * ONLY THE PERSON'S OWN. A Shared app's row is the deployment's, not this person's, and the
   * "Connected" badge this set feeds would otherwise tell them they hold an account they don't.
   */
  const connected = new Set(
    personalConnections(connections.data?.connections ?? []).map(
      (row) => row.serverId,
    ),
  );
  const added = new Set((apps.data ?? []).map((s) => s.id));
  const errored = new Set(
    (apps.data ?? [])
      .filter((s) => Boolean(s.lastError?.trim()))
      .map((s) => s.id),
  );

  /*
   * Brokered apps belong here for the same reason the OAuth ones do: they answer as you — except
   * the ones that need no account, which `serversListedFor` keeps out by their `connectsWith`.
   */
  const listed =
    apps.data && setup.data
      ? serversListedFor({
          servers: apps.data,
          directoryAvailable: setup.data.directoryAvailable,
          directoryProvider: directoryProvider(setup.data),
        })
      : [];
  /*
   * THE PERSONAL EDITION LISTS EVERY APP HERE, added or not, because the one person is the one who
   * adds it: a press adds the app and connects it in one go (`useConnectApp`).
   */
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  /** Undefined until it answers, and on a failed read: neither edition's guidance is assumed. */
  const edition = capabilities.data?.edition;
  const personal = edition === "personal";
  const canBrowseDirectory = personal || isOrganizationAdmin(me.data?.role);

  /*
   * Vendors reached in Team edition:
   * - `user-oauth`: enabled by an admin or one-step first-party OAuth (e.g. Treg, Monid).
   * - `deployment-bearer` / `none`: already added, OR visible to Team admins so searching for
   *   keyed variants (e.g. "Treg (API key)") finds and sets them up cleanly.
   */
  const yours = (catalogue.data ?? []).filter((entry) => {
    if (entry.key === ALWAYS_ON_APP) return false;
    if (entry.auth === "user-oauth") {
      return added.has(entry.key) || entry.oneStep;
    }
    return added.has(entry.key) || canBrowseDirectory;
  });

  const connectApp = useConnectApp();
  const paths = useManagePaths();
  const provider = directoryProvider(setup.data);
  const authorizationNotice = authorizationNoticeFor(
    arrival.authorized,
    paths.edition,
  );
  const query = search.trim().toLocaleLowerCase();
  const rows = personal
    ? personalConnectionRows({
        catalogue: catalogue.data ?? [],
        added,
        errored,
        brokered: brokeredAccountsListedOn(listed),
        byUrl: addedByUrlListedOn(listed),
        connected,
        links: links.data ?? [],
        providers: providers.data,
      })
    : connectionRows({
        catalogue: yours,
        added,
        errored,
        canAddCatalogue: canBrowseDirectory,
        brokered: brokeredAccountsListedOn(listed),
        shared: sharedAccountsListedOn(listed),
        byUrl: addedByUrlListedOn(listed),
        connected,
        links: links.data ?? [],
        providers: providers.data,
      });
  /*
   * THE API-KEY TWINS STAY OUT OF THE WAY. Parallel, Exa, Firecrawl and Treg each have a primary
   * entry and a "(API key)" one, and listing both side by side read as clutter. The keyed twin
   * shows once it is added, or when somebody searches for it; otherwise the primary entry speaks
   * for the vendor.
   */
  const shownRows = !query
    ? rows.filter((row) => !isKeyVariant(row) || isYours(row))
    : rows;
  const searched = shownRows.filter((row) =>
    `${row.title} ${row.summary}`.toLocaleLowerCase().includes(query),
  );
  /*
   * The team edition's one list, narrowed to what is in use or what is still to connect. Offered
   * only where both kinds exist: a filter with an empty side is a control that does nothing.
   */
  const inUse = searched.filter(isInUse);
  const filterable =
    !personal && rows.some(isInUse) && rows.some((row) => !isInUse(row));
  const filter = filterable ? show : "all";
  const matching =
    filter === "all"
      ? searched
      : filter === "connected"
        ? inUse
        : searched.filter((row) => !isInUse(row));
  /* The personal edition's two lists: what your Bots use, and what OpenBot has built in. */
  const yourApps = matching.filter(isYours);
  const builtIns = matching.filter((row) => !isYours(row));

  /*
   * THE BROKER'S DIRECTORY, ON THIS PAGE. Available to Personal owners and Team admins:
   * Popular apps (or filtered by category) with no search, and live search across all apps.
   * Non-admin Team members never hit the admin directory endpoint.
   */
  const directoryOn =
    canBrowseDirectory && setup.data?.directoryAvailable === true;
  const directory = useQuery({
    ...cachedDirectoryQueryOptions(),
    enabled: directoryOn,
  });
  React.useEffect(() => {
    if (directory.data && directory.isFetchedAfterMount)
      storeDirectory(directory.data, directory.dataUpdatedAt);
  }, [directory.data, directory.dataUpdatedAt, directory.isFetchedAfterMount]);
  const directoryAdd = useDirectoryAdd();
  /*
   * An app added since the directory was cached is known by the app list, which names the entry it
   * came from: the cached entry is patched rather than offered as addable a second time.
   */
  const addedFrom = new Map(
    (apps.data ?? []).flatMap((app) =>
      app.directoryEntryId ? [[app.directoryEntryId, app.id] as const] : [],
    ),
  );
  const listedNames = new Set(
    rows.flatMap((row) => [brandSlug(row.title), brandSlug(row.key)]),
  );
  const offered = directoryOn
    ? (directory.data ?? [])
        .map((entry) =>
          entry.appId === null && addedFrom.has(entry.id)
            ? { ...entry, appId: addedFrom.get(entry.id) ?? null }
            : entry,
        )
        // Added ones are already in Your apps, and a vendor listed above is not offered twice.
        .filter(
          (entry) =>
            entry.appId === null &&
            !listedNames.has(directorySlugOf(entry)) &&
            !listedNames.has(brandSlug(entry.title)),
        )
    : [];
  const popular = popularApps(offered);
  const directoryHits = searchDirectory(offered, query);
  const shownHits = directoryHits.slice(0, DIRECTORY_HITS);
  const directoryCategories = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of offered) {
      for (const raw of entry.categories ?? []) {
        const label = raw.trim();
        if (!label) continue;
        counts.set(label, (counts.get(label) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([name]) => name);
  }, [offered]);
  const activeDirectoryCategory =
    directoryCategory === "popular" ||
    directoryCategory === "all" ||
    directoryCategories.includes(directoryCategory)
      ? directoryCategory
      : "popular";
  const browseEntries =
    activeDirectoryCategory === "popular"
      ? popular.length > 0
        ? popular
        : offered.slice(0, DIRECTORY_HITS)
      : activeDirectoryCategory === "all"
        ? offered.slice(0, DIRECTORY_HITS)
        : offered
            .filter((entry) =>
              (entry.categories ?? []).some(
                (c) => c.trim() === activeDirectoryCategory,
              ),
            )
            .slice(0, DIRECTORY_HITS);
  const directoryLink = paths.brokerDirectory(provider);
  const directoryCount = directory.data?.length ?? 0;

  /*
   * The apps decide whether there is a list at all, and the account links only add to it: a failed
   * links read costs the GitHub and Slack rows and says so, not the whole page.
   */
  const loading =
    appReads.some((read) => read.isPending) ||
    connections.isPending ||
    links.isPending ||
    providers.isPending ||
    // Which rows there are depends on the edition, so the team list never flashes before the personal one.
    capabilities.isPending;
  const ready =
    !loading &&
    !appsError &&
    !connections.error &&
    (rows.length > 0 || directoryOn);
  const nothingFound =
    query !== "" &&
    matching.length === 0 &&
    (!directoryOn || (directoryHits.length === 0 && !directory.isPending));
  /* Composio isn't set up: one quiet card saying what it would add, in place of the grid. */
  const directoryOff =
    ready && canBrowseDirectory && setup.data?.directoryAvailable === false;
  /*
   * Set up, and the vendor refused the read — most often a key it no longer accepts. Said in the
   * setup card's calm voice with the vendor's own sentence under it, not as a red alert over a
   * grid that isn't there: nothing the person did failed.
   */
  const directoryBroken = directoryOn && directory.isError && !directory.data;
  const actionError = connectApp.error ?? directoryAdd.error;

  return (
    <PageShell
      /*
       * An MCP server OpenBot doesn't list, added by its address. Its own screen, because it takes a
       * name, an address and sometimes a key. A quiet glass pill: the page's presses are its apps.
       */
      action={
        <PrimaryButton asChild size="sm">
          <Link to="/connections/new">
            <IconPlus aria-hidden="true" className="size-3.5" />
            Add server
          </Link>
        </PrimaryButton>
      }
      className={cn("@container", CAPABILITIES_SHELL_CLASS)}
      description={
        personal
          ? "Add apps and connect your accounts so your Bots can use them."
          : "Connect your accounts so Bots can use apps on your behalf."
      }
      title="Connections"
      width="wide"
    >
      {/*
       * For `?connected=` only the failure is worth saying: a success is told by the row it came
       * back to, which now reads "Connected". `?linked=` says both outcomes, via `linkedNotice`.
       */}
      {arrival.outcome === "failed" ||
      notice ||
      authorizationNotice ||
      actionError ||
      directoryAdd.blockedUrl ? (
        <div className="flex flex-col gap-2">
          {arrival.outcome === "failed" ? (
            <InlineNotice>
              Couldn't connect that account. Nothing was saved. Try again.
            </InlineNotice>
          ) : null}
          {notice ? (
            notice.tone === "error" ? (
              <InlineNotice>{notice.text}</InlineNotice>
            ) : (
              <InlineNotice tone="success">{notice.text}</InlineNotice>
            )
          ) : null}
          {/* The brokered per-action verifier's own channel. */}
          {authorizationNotice ? (
            <InlineNotice>{authorizationNotice}</InlineNotice>
          ) : null}
          {actionError ? (
            <InlineNotice className="break-words">{actionError}</InlineNotice>
          ) : null}
          {directoryAdd.blockedUrl ? (
            <InlineNotice tone="info">
              This browser blocked the sign-in tab.{" "}
              <a
                className="liquid-focus rounded-xs underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
                href={directoryAdd.blockedUrl}
                rel="noreferrer"
                target="_blank"
              >
                Open it here
              </a>
              .
            </InlineNotice>
          ) : null}
        </div>
      ) : null}
      {/*
       * The first section has no heading: it holds the search, which filters every section under it,
       * the broker's directory included.
       */}
      <PageSection>
        {/*
         * BOTH APP READS DECIDE THIS. Apps beside a listConnections that failed would leave every
         * row asserting "Connect" over accounts somebody already has, so either failure is one
         * sentence: nothing is listed rather than a list that may be wrong.
         */}
        {loading ? (
          <ConnectionsLoading />
        ) : appsError || connections.error ? (
          <InlineNotice
            action={
              <>
                <Button
                  disabled={appsFetching || connections.isFetching}
                  onClick={() => {
                    for (const read of appReads)
                      if (read.error) void read.refetch();
                    if (connections.error) void connections.refetch();
                  }}
                  size="sm"
                  variant="secondary"
                >
                  {appsFetching || connections.isFetching
                    ? "Retrying…"
                    : "Retry"}
                </Button>
                {edition === "personal" ? (
                  <Button
                    render={<Link to="/settings/setup" />}
                    size="sm"
                    variant="ghost"
                  >
                    Open Setup
                  </Button>
                ) : null}
              </>
            }
          >
            {edition === "team"
              ? "Couldn't load your connections. Try again, or ask an admin if it keeps happening."
              : edition === "personal"
                ? "Couldn't load your connections. Try again, or check Setup if it keeps happening."
                : "Couldn't load your connections. Try again."}
          </InlineNotice>
        ) : rows.length === 0 && !directoryOn ? (
          <PageEmpty
            action={
              edition === "personal" ? (
                <Button
                  render={<Link to="/settings/setup" />}
                  size="sm"
                  variant="outline"
                >
                  Open Setup
                </Button>
              ) : undefined
            }
            icon={IconPlug}
            title="No apps yet"
          >
            {edition === "team"
              ? "Apps show up here once an admin turns them on."
              : edition === "personal"
                ? "Apps show up here once Supabots is set up to reach them."
                : "Apps show up here once they're turned on."}
          </PageEmpty>
        ) : (
          <>
            {/* The search, and beside it the filter, on one line; stacked on a phone. */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <SearchField
                aria-label="Search connections"
                className="sm:flex-1"
                onValueChange={setSearch}
                placeholder={
                  directoryOn
                    ? "Search your apps and the app directory"
                    : "Search connections"
                }
                value={search}
              />
              {filterable ? (
                <SegmentedTabs
                  aria-label="Show"
                  className="max-sm:w-full"
                  onValueChange={setShow}
                  options={[
                    { value: "all", label: "All", count: searched.length },
                    {
                      value: "connected",
                      label: "Connected",
                      count: inUse.length,
                    },
                    {
                      value: "available",
                      label: "Not connected",
                      count: searched.length - inUse.length,
                    },
                  ]}
                  size="sm"
                  value={filter}
                />
              ) : null}
            </div>
            {nothingFound ? (
              <PageEmpty icon={IconSearch} title="No matches">
                Nothing matches “{search.trim()}”.
              </PageEmpty>
            ) : !personal && matching.length === 0 && !directoryOn ? (
              <PageEmpty
                icon={IconPlug}
                title={
                  filter === "connected"
                    ? "Nothing connected"
                    : "Nothing left to connect"
                }
              >
                {filter === "connected"
                  ? "Apps you connect show up here."
                  : "Every app here is already connected."}
              </PageEmpty>
            ) : personal || matching.length === 0 ? null : (
              <ConnectionGrid connectApp={connectApp} rows={matching} />
            )}
          </>
        )}
        {links.error || providers.error ? (
          <InlineNotice
            className="mt-3"
            onRetry={() => {
              if (links.error) void links.refetch();
              if (providers.error) void providers.refetch();
            }}
            retrying={links.isFetching || providers.isFetching}
          >
            Couldn't load GitHub and Slack, so they aren't listed. Try again in
            a moment.
          </InlineNotice>
        ) : null}
      </PageSection>
      {ready && personal && yourApps.length > 0 ? (
        <PageSection title="Your apps">
          <ConnectionRows connectApp={connectApp} rows={yourApps} />
        </PageSection>
      ) : null}
      {ready && personal && builtIns.length > 0 ? (
        <PageSection title="Built in">
          <div className={GRID}>
            {builtIns.map((row) => (
              <BuiltInCard connectApp={connectApp} key={row.key} row={row} />
            ))}
          </div>
        </PageSection>
      ) : null}
      {ready &&
      directoryOn &&
      !directoryBroken &&
      (query ? shownHits.length > 0 : true) ? (
        <PageSection
          action={
            <Link
              className="liquid-focus inline-flex h-7 items-center gap-1 rounded-full bg-foreground px-3 font-medium text-[12px] text-background shadow-xs transition-[opacity,transform] duration-fast ease-out hover:opacity-90 active:scale-[0.97] motion-reduce:active:scale-100"
              {...directoryLink}
            >
              {query && directoryHits.length > shownHits.length
                ? `All ${directoryHits.length} matches`
                : directoryCount > 0
                  ? `Browse all ${directoryCount.toLocaleString()}`
                  : "Browse all"}
              <IconChevronRight
                aria-hidden="true"
                className="size-3.5"
                stroke={2}
              />
            </Link>
          }
          title={query ? "App directory" : "Apps marketplace"}
        >
          {!query && directoryCategories.length > 0 ? (
            <fieldset
              aria-label="Filter apps by category"
              className="m-0 mt-1.5 mb-4 flex flex-wrap items-center gap-1.5 border-0 p-0"
            >
              {["popular", "all", ...directoryCategories].map((cat) => {
                const active = activeDirectoryCategory === cat;
                return (
                  <button
                    aria-pressed={active}
                    className={cn(
                      "liquid-focus inline-flex h-7 cursor-pointer items-center rounded-full border px-3 font-medium text-xs transition-[background-color,color,border-color,transform] duration-fast ease-out active:scale-[0.97] motion-reduce:active:scale-100",
                      active
                        ? "border-transparent bg-foreground text-background shadow-xs"
                        : "border-border/50 bg-foreground/[0.04] text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground",
                    )}
                    key={cat}
                    onClick={() => setDirectoryCategory(cat)}
                    type="button"
                  >
                    {cat === "popular"
                      ? "Popular"
                      : cat === "all"
                        ? "All"
                        : cat}
                  </button>
                );
              })}
            </fieldset>
          ) : null}
          {directory.isPending ? (
            <DirectoryLoading />
          ) : (
            <div className={GRID}>
              {(query ? shownHits : browseEntries).map((entry) => (
                <DirectoryCard
                  add={directoryAdd}
                  entry={entry}
                  key={entry.id}
                />
              ))}
            </div>
          )}
        </PageSection>
      ) : null}
      {directoryOff && !query ? <DirectorySetupCard /> : null}
      {ready && directoryBroken && !query ? (
        <DirectorySetupCard
          detail={directory.error?.message}
          onRetry={() => void directory.refetch()}
          retrying={directory.isFetching}
        />
      ) : null}
      {/*
       * The rest of what a Bot signs in with. Saved logins and keys live in the Vault, under
       * Settings; this row is a way in from beside the apps that use them.
       */}
      {query ? null : (
        <PageSection title={personal ? "Logins and keys" : "Saved logins"}>
          <PageRows className="[&_[data-slot=item]]:rounded-none">
            <Item
              className={ROW}
              render={<Link to="/settings/vault" />}
              size="sm"
            >
              <AppIcon appKey="vault" name="Vault" />
              <ItemContent className="min-w-0 gap-0.5">
                <ItemTitle className={TITLE}>Vault</ItemTitle>
                <ItemDescription className={SUMMARY}>
                  {personal
                    ? "Your saved logins and the keys your apps and models use."
                    : "Website logins you saved when signing a Bot in."}
                </ItemDescription>
              </ItemContent>
              <Chevron />
            </Item>
          </PageRows>
        </PageSection>
      )}
      {directoryAdd.consentStep}
    </PageShell>
  );
}

/** How many directory matches the search shows here before pointing at Browse apps. */
const DIRECTORY_HITS = 12;

/** A keyed twin of a keyless built-in: `parallel-authenticated` beside `parallel`. */
const isKeyVariant = (row: ConnectionRow) => row.key.endsWith("-authenticated");

/** Added already: in use, or on and waiting for this person's own sign-in. */
const isYours = (row: ConnectionRow) =>
  row.state !== "available" || row.notConnected === true;

/** Two across once the page column is wide enough. */
const GRID = "mt-2 grid grid-cols-1 gap-2.5 @min-[34rem]:grid-cols-2";

/** Typography shared by rows and cards: System Settings' 13px label over an 11.5px caption. */
const TITLE =
  "block w-auto truncate font-medium text-[13px] leading-[18px] tracking-[-0.005em]";
const SUMMARY =
  "line-clamp-1 text-[11.5px] text-muted-foreground leading-[15px]";
/** The caption on a card, cut to one line so every card is the same height. */
const SUMMARY_LINE =
  "block truncate text-[11.5px] text-muted-foreground leading-[15px]";
const ROW = "min-h-[52px] gap-3 px-3 py-2 text-left max-md:min-h-14";

/**
 * One app card, two across: the same quiet plate a `PageRows` group sits on, so the cards and the
 * grouped lists read as one material.
 */
const CARD = cn(
  CRISP_CARD_SURFACE,
  "flex min-h-[56px] min-w-0 items-center gap-3 px-3 py-2",
);

/** The press on a card: a small glass pill, App Store's "Get", touch-friendly on phones. */
const CARD_BUTTON = "h-7 min-w-[60px] px-3 text-[12px] max-sm:h-8";

function Chevron() {
  return (
    <IconChevronRight
      aria-hidden="true"
      className="size-3.5 shrink-0 text-muted-foreground/60"
    />
  );
}

/** The host a server added by its address lives at, when its summary is one. */
const HOST = /^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?$/i;

/** A row's mark as an `AppIcon`: its logo, its vendor's mark, or the favicon of its host. */
function RowIcon({ row }: { row: ConnectionRow }) {
  const { mark } = row;
  if (mark.kind === "logo")
    return (
      <AppIcon
        appKey={row.key}
        host={HOST.test(row.summary) ? row.summary : null}
        logo={mark.logo}
        name={row.title}
      />
    );
  if (mark.kind === "provider")
    return (
      <AppIcon
        appKey={mark.provider}
        glyph={providerIcon(mark.provider)}
        name={row.title}
      />
    );
  return <AppIcon appKey={mark.key} name={row.title} />;
}

/**
 * Your apps, as System Settings lists them: one grouped card of rows, each opening its page. A row
 * added and not yet signed in to is the press that connects it, as its tile used to be.
 */
function ConnectionRows({
  rows,
  connectApp,
}: {
  rows: ConnectionRow[];
  connectApp: ReturnType<typeof useConnectApp>;
}) {
  return (
    <PageRows className="[&_[data-slot=item]:has([data-slot=app-icon])+[data-slot=separator][data-orientation=horizontal]]:ml-[60px]">
      {rows.map((row, index) => {
        const press =
          row.state === "available" && row.action === "connect"
            ? () => void connectApp.run(row.key, "connect")
            : undefined;
        const pending = connectApp.pending === row.key;
        return (
          <React.Fragment key={row.key}>
            {index > 0 ? <Separator /> : null}
            <Item
              className={ROW}
              data-testid={`account-${row.key}`}
              render={
                press ? (
                  <button disabled={pending} onClick={press} type="button" />
                ) : (
                  <Link params={{ key: row.key }} to="/connections/$key" />
                )
              }
              size="sm"
            >
              <RowIcon row={row} />
              <ItemContent className="min-w-0 gap-0.5">
                <ItemTitle className={TITLE} title={row.title}>
                  {row.title}
                </ItemTitle>
                {row.summary ? (
                  <ItemDescription className={SUMMARY} title={row.summary}>
                    {row.summary}
                  </ItemDescription>
                ) : null}
              </ItemContent>
              <ItemActions className="shrink-0 gap-2.5">
                <RowState pending={pending} row={row} />
                {press ? null : <Chevron />}
              </ItemActions>
            </Item>
          </React.Fragment>
        );
      })}
    </PageRows>
  );
}

/** Where a row stands, as a dot and a word, and a Connect pill where one press is left. */
function RowState({ row, pending }: { row: ConnectionRow; pending: boolean }) {
  if (row.state === "connected")
    return <StatusPill tone="success">Connected</StatusPill>;
  if (row.state === "team") return <StateText>Shared account</StateText>;
  if (row.state === "needs_reconnect")
    return <StateText tone="warning">Reconnect</StateText>;
  return (
    <span className="flex items-center gap-2.5">
      <StateText
        className="@max-[26rem]:sr-only"
        data-testid="tile-not-connected"
      >
        Not connected
      </StateText>
      <span className="liquid-btn-glass inline-flex h-7 items-center rounded-full px-3 font-medium text-[12px] text-foreground">
        {pending ? "Connecting…" : "Connect"}
      </span>
    </span>
  );
}

function StateText({
  children,
  className,
  tone = "neutral",
  ...props
}: {
  children: React.ReactNode;
  className?: string;
  tone?: PillTone;
} & Omit<React.ComponentProps<"span">, "children" | "className">) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap text-[11.5px] text-muted-foreground",
        className,
      )}
      data-tone={tone}
      {...props}
    >
      <StatusDot tone={tone} />
      {children}
    </span>
  );
}

/** A built-in OpenBot offers: one card, and the press that adds it or opens its setup. */
function BuiltInCard({
  row,
  connectApp,
}: {
  row: ConnectionRow;
  connectApp: ReturnType<typeof useConnectApp>;
}) {
  const pending = connectApp.pending === row.key;
  const action = row.action ?? "connect";
  return (
    <div className={CARD} data-testid={`account-${row.key}`}>
      <RowIcon row={row} />
      <Link
        className="liquid-focus min-w-0 flex-1 rounded-[6px]"
        params={{ key: row.key }}
        to="/connections/$key"
      >
        <span className={TITLE} title={row.title}>
          {row.title}
        </span>
        {row.summary ? (
          <span className={cn(SUMMARY_LINE)} title={row.summary}>
            {row.summary}
          </span>
        ) : null}
      </Link>
      {action === "setup" ? (
        <SecondaryGlassButton asChild className={CARD_BUTTON} size="sm">
          <Link params={{ key: row.key }} to="/connections/$key">
            Set up
          </Link>
        </SecondaryGlassButton>
      ) : (
        <SecondaryGlassButton
          aria-label={`${ACTION_LABEL[action]} ${row.title}`}
          className={CARD_BUTTON}
          disabled={pending}
          onClick={() => void connectApp.run(row.key, action)}
          size="sm"
        >
          {pending
            ? action === "add"
              ? "Adding…"
              : "Connecting…"
            : ACTION_LABEL[action]}
        </SecondaryGlassButton>
      )}
    </div>
  );
}

/** One app of the broker's directory, with its real logo and one press to add and connect it. */
function DirectoryCard({
  entry,
  add,
}: {
  entry: DirectoryApp;
  add: DirectoryAdd;
}) {
  const state = add.stateOf(entry);
  const adding = add.isAdding(entry);
  const signing = add.isSigningIn(entry);
  return (
    <div
      className={CARD}
      data-testid={`directory-${directorySlug(entry.id) ?? entry.id}`}
    >
      <AppIcon
        appKey={directorySlug(entry.id) ?? undefined}
        logo={entry.logo}
        name={entry.title}
      />
      <div className="min-w-0 flex-1">
        <span className={TITLE} title={entry.title}>
          {entry.title}
        </span>
        <span className={cn(SUMMARY_LINE)} title={entry.summary}>
          {entry.summary}
        </span>
      </div>
      {state.kind === "connected" ? (
        <StateText tone="success">Connected</StateText>
      ) : state.kind === "added" ? (
        <StateText>Added</StateText>
      ) : state.kind === "loading" ? (
        <ShimmerBar h={28} round w={60} />
      ) : (
        <SecondaryGlassButton
          aria-label={
            adding || signing
              ? undefined
              : `${state.kind === "addable" ? "Add" : "Connect"} ${entry.title}`
          }
          className={CARD_BUTTON}
          disabled={adding || signing}
          onClick={() =>
            state.kind === "addable"
              ? add.add(entry)
              : add.connect(entry, state.serverId)
          }
          size="sm"
        >
          {adding
            ? "Adding…"
            : signing
              ? "Waiting…"
              : state.kind === "addable"
                ? "Add"
                : "Connect"}
        </SecondaryGlassButton>
      )}
    </div>
  );
}

/** The directory's grid before it answers: cards as tall as real ones, so nothing moves. */
function DirectoryLoading() {
  return (
    <DelayedShimmer label="Loading popular apps" role="progressbar">
      <div className={GRID}>
        {[88, 120, 72, 104].map((width) => (
          <div className={CARD} key={width}>
            <ShimmerBar h={36} radius={10} w={36} />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <ShimmerBar h={11} w={width} />
              <ShimmerBar h={9} w="70%" />
            </div>
            <ShimmerBar h={28} round w={60} />
          </div>
        ))}
      </div>
    </DelayedShimmer>
  );
}

/** The apps the setup card shows it would unlock, as a fan of their marks. */
const TEASER_APPS = ["gmail", "slack", "github", "notion", "linear"];

/**
 * In place of Popular apps where no directory is set up: what it would add, in one quiet card,
 * and the one press that sets it up.
 */
function DirectorySetupCard({
  detail,
  onRetry,
  retrying = false,
}: {
  /** The vendor's own sentence, where it was set up and refused: the card then offers a retry. */
  detail?: string;
  onRetry?: () => void;
  retrying?: boolean;
} = {}) {
  const broken = onRetry !== undefined;
  return (
    <section className="mt-6">
      <SurfaceCard className="flex items-center gap-4 px-4 py-3.5 max-sm:flex-wrap">
        <div aria-hidden="true" className="flex shrink-0 -space-x-1.5">
          {TEASER_APPS.map((slug) => (
            <AppIcon
              appKey={slug}
              // Opaque plates here, so overlapping marks never show through one another.
              className="bg-white ring-2 ring-card dark:bg-white dark:ring-[color-mix(in_oklch,var(--background)_80%,white)]"
              key={slug}
              name={slug}
              size="sm"
            />
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-balance font-medium text-[13px] leading-[18px] tracking-[-0.005em]">
            {broken
              ? "Composio isn't answering"
              : "Connect Composio to browse 250+ apps with one-click OAuth"}
          </p>
          <p className="text-[11.5px] text-muted-foreground leading-[15px]">
            {broken
              ? `${detail ? `${detail.replace(/\.$/, "")}. ` : ""}Popular apps are hidden until it does. Check your key in Setup.`
              : "Gmail, Slack, GitHub, Notion, Linear and more, a press away. Add your Composio key in Setup."}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2 max-sm:ml-auto">
          {onRetry ? (
            <SecondaryGlassButton
              className={CARD_BUTTON}
              disabled={retrying}
              onClick={onRetry}
              size="sm"
            >
              {retrying ? "Trying…" : "Try again"}
            </SecondaryGlassButton>
          ) : null}
          <SecondaryGlassButton asChild className={CARD_BUTTON} size="sm">
            <Link to="/settings/setup">{broken ? "Open Setup" : "Set up"}</Link>
          </SecondaryGlassButton>
        </div>
      </SurfaceCard>
    </section>
  );
}

/**
 * The team edition's list: tiles two across, each opening its page. The personal edition draws
 * its sections with {@link ConnectionRows} and the cards above instead.
 */
function ConnectionGrid({
  rows,
  connectApp,
}: {
  rows: ConnectionRow[];
  connectApp: ReturnType<typeof useConnectApp>;
}) {
  return (
    <div className={cn(GRID, "mt-3")}>
      {rows.map((row) => (
        <ConnectionItem
          key={row.key}
          onPress={
            row.state === "available" &&
            (row.action === "connect" || row.action === "add")
              ? () =>
                  void connectApp.run(row.key, row.action as "connect" | "add")
              : undefined
          }
          pending={connectApp.pending === row.key}
          row={row}
        />
      ))}
    </div>
  );
}

/**
 * The page's shape before the apps and your accounts have both answered: the search box and a
 * grouped list as tall as the real one. Nothing says Connect or Connected until both reads are in.
 */
function ConnectionsLoading() {
  return (
    <DelayedShimmer label="Loading your connections">
      <div className="liquid-field h-10 md:h-9" />
      <PageRows className="mt-8">
        {[112, 84, 136].map((width, index) => (
          <React.Fragment key={width}>
            {index > 0 ? <Separator /> : null}
            <div className="flex min-h-[52px] items-center gap-3 px-3 py-2">
              <ShimmerBar h={36} radius={10} w={36} />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <ShimmerBar h={11} w={width} />
                <ShimmerBar h={9} w="60%" />
              </div>
            </div>
          </React.Fragment>
        ))}
      </PageRows>
    </DelayedShimmer>
  );
}

/** One team-edition tile: its mark, its name, one line, and where it stands. */
function ConnectionItem({
  row,
  onPress,
  pending = false,
}: {
  row: ConnectionRow;
  onPress?: () => void;
  pending?: boolean;
}) {
  return (
    <Item
      className={cn(
        CRISP_CARD_SURFACE,
        "liquid-press liquid-focus transition-[background-color,border-color,box-shadow] duration-fast ease-out hover:bg-surface-hover active:bg-surface-pressed",
        "@container/tile min-h-[56px] min-w-0 flex-nowrap gap-3 px-3 py-2 text-left",
      )}
      data-testid={`account-${row.key}`}
      render={
        onPress ? (
          <button disabled={pending} onClick={onPress} type="button" />
        ) : (
          <Link params={{ key: row.key }} to="/connections/$key" />
        )
      }
      size="sm"
    >
      <RowIcon row={row} />
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className={TITLE} title={row.title}>
          {row.title}
        </ItemTitle>
        {row.summary ? (
          <ItemDescription className={SUMMARY} title={row.summary}>
            {row.summary}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions className="shrink-0">
        <ConnectionStateLabel pending={pending} row={row} />
      </ItemActions>
    </Item>
  );
}

/** What the filter over the team edition's list shows. */
type ShowFilter = "all" | "connected" | "available";

/** In use already, as yourself or as the team's account: nothing on the tile is left to press. */
const isInUse = (row: ConnectionRow) =>
  row.state === "connected" || row.state === "team";

/** Where a tile stands, or the word for what pressing it does. */
const ACTION_LABEL = { connect: "Connect", add: "Add", setup: "Set up" };

function ConnectionStateLabel({
  row,
  pending,
}: {
  row: ConnectionRow;
  pending: boolean;
}) {
  const { state } = row;
  if (state === "connected") {
    return <StatusPill tone="success">Connected</StatusPill>;
  }
  if (state === "team") {
    return <StatusPill>Shared account</StatusPill>;
  }
  /*
   * What pressing the tile does, as a capsule: it is the tile that is pressed, so this is a label
   * that looks pressable and darkens with the tile's hover, not a second button.
   */
  const pill = (
    <span className="inline-flex h-7 items-center whitespace-nowrap rounded-full bg-inset px-3 font-medium text-foreground text-xs transition-colors duration-fast ease-out group-hover/item:bg-surface-pressed">
      {pending
        ? row.action === "add"
          ? "Adding…"
          : "Connecting…"
        : state === "needs_reconnect"
          ? "Reconnect"
          : ACTION_LABEL[row.action ?? "connect"]}
    </span>
  );
  // Added and not signed in to: said in words, beside the press that connects it.
  if (state === "available" && row.notConnected && !pending) {
    return (
      <span className="flex items-center gap-2">
        <StatusPill
          className="@max-[22rem]/tile:sr-only"
          data-testid="tile-not-connected"
        >
          Not connected
        </StatusPill>
        {pill}
      </span>
    );
  }
  return pill;
}
