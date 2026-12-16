import {
  IconApps,
  IconChevronRight,
  IconCircleCheck,
  IconPlug,
  IconSearch,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as React from "react";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { AppMark } from "@/components/manage/app-mark";
import {
  InlineNotice,
  StatusPill,
  surface,
} from "@/components/manage/liquid-parts";
import {
  AccessRequestsSection,
  usePendingRequestCounts,
} from "@/components/plugins/access-requests";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  appSetupQueryOptions,
  appsQueryOptions,
  catalogueQueryOptions,
} from "@/lib/apps/queries";
import { useManagePaths } from "@/lib/manage-paths";
import {
  directoryProvider,
  moreAppsRow,
  moreAppsSectionDescription,
} from "@/lib/plugins/provider-vocabulary";
import {
  type CatalogueItem,
  connectionsQueryOptions,
  type PluginServer,
  personalConnections,
} from "@/lib/plugins/queries";
import { toolsListError } from "@/lib/plugins/tools-error";
import { cn } from "@/lib/utils";

/**
 * What this deployment can reach, as one list per state.
 *
 * This screen used to be three tabs: a catalogue of what could be added, a second tab for what had
 * been, and skills. Answering one question about one vendor — is Drive available, and what can it
 * do — meant visiting two of them, and the third was a different kind of thing altogether. Two
 * lists say the same thing in one read: what is connected, and what else there is.
 *
 * Every row goes to that vendor's own page, because what a connector needs configured is not the
 * same from one vendor to the next. A token, an OAuth client, an instance hostname, and a grant per
 * tool per Bot do not fit on a row, and the previous screen's attempt to fit them made a page that
 * scrolled sideways.
 *
 * Drawn under Admin in the team edition and under Settings in the personal one: see `manage-paths`.
 */

/**
 * Where a row stands, at its end. One element at every width: beside the text from a tablet up, and
 * on a phone the row's last line, under the text and starting where the text starts (32px mark, 12px
 * gap), pulled up so it reads as that row's own line.
 */
const ROW_STANDING =
  "flex shrink-0 flex-row flex-wrap items-center gap-2 max-sm:order-last max-sm:-mt-1.5 max-sm:basis-full max-sm:pl-11";

/** Above this many apps the page offers a search, since nobody reads a list that long top to bottom. */
const SEARCH_FROM = 9;

/**
 * What a connected row says on the right.
 *
 * The current answer rather than the field's name, which is what the layout skill asks of a summary:
 * "4 tools · 2 Bots" tells an administrator where this vendor stands, and "Tools" would not.
 *
 * A vendor reached as the person asking is a special case worth its own words. It can be fully
 * configured — client registered, tools listed — and still answer nothing, because the thing that
 * reads anything is a grant belonging to whoever is asking. "Not connected" is about you, not about
 * the deployment.
 */
function summaryFor(
  server: PluginServer,
  /**
   * The vendor's auth kind, from the catalogue rather than the server record.
   *
   * A server row says what this deployment has stored; whose credential reaches it is a fact about
   * the vendor. Undefined for a server added by URL, which has no catalogue entry and is therefore
   * never reached as a person.
   */
  auth: CatalogueItem["auth"] | undefined,
  youConnected: boolean,
): string {
  if (auth === "user-oauth" && !youConnected) return "Not connected";
  if (server.tools.length === 0) return "No tools yet";

  const bots = new Set(server.tools.flatMap((tool) => tool.grantedTo)).size;
  const tools = `${server.tools.length} ${server.tools.length === 1 ? "tool" : "tools"}`;
  if (bots === 0) return `${tools} · no Bots`;
  return `${tools} · ${bots} ${bots === 1 ? "Bot" : "Bots"}`;
}

/**
 * `children` are sections only the team edition's Admin adds below the page's own (the admin's
 * controls for these). The personal edition's Settings renders this page with none.
 */
export function PluginsListPage({
  children,
}: {
  children?: React.ReactNode;
} = {}) {
  const paths = useManagePaths();
  const plugins = useQuery(appsQueryOptions());
  const catalogue = useQuery(catalogueQueryOptions());
  const setup = useQuery(appSetupQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  /*
   * Requests waiting per app, so an administrator sees which app somebody is asking about from the
   * list, without opening each one. Every request is also listed in full above the lists.
   */
  const requestCounts = usePendingRequestCounts();
  // A NAME for the "More apps" row, which cannot be read off a row that may not exist yet.
  const provider = directoryProvider(setup.data);
  const moreApps = moreAppsRow(
    provider,
    setup.data?.directoryAvailable ?? false,
  );

  /*
   * PERSONAL ONLY: a Shared app's connection is the deployment's standing account, not something
   * the signed-in admin connected themselves. Reading it into this set would mark that row "you
   * connected" on a deployment-wide list where nobody connected anything personally.
   */
  const connected = new Set(
    personalConnections(connections.data?.connections ?? []).map(
      (row) => row.serverId,
    ),
  );
  const added = new Set((plugins.data ?? []).map((s) => s.id));
  const explore = (catalogue.data ?? []).filter(
    (entry) => !added.has(entry.key),
  );
  /** Keyed by catalogue key, which is also the server id, so a row can ask how it is reached. */
  const authByKey = new Map(
    (catalogue.data ?? []).map((entry) => [entry.key, entry.auth]),
  );

  const servers = plugins.data ?? [];
  /*
   * Over names and the one line under them, on this page only: nothing is asked of the server, so
   * the same lists are narrowed in place. Offered once the two lists together are long.
   */
  const [search, setSearch] = React.useState("");
  const needle = search.trim().toLowerCase();
  const matches = (name: string, summary?: string | null) =>
    !needle ||
    name.toLowerCase().includes(needle) ||
    (summary ?? "").toLowerCase().includes(needle);
  const shownServers = servers.filter((server) =>
    matches(server.title, server.summary),
  );
  const shownExplore = explore.filter((entry) =>
    matches(entry.title, entry.summary),
  );
  const searchable = servers.length + explore.length >= SEARCH_FROM;

  return (
    <PageShell
      description="Connect services for your company, then choose which Bots can use each service’s tools."
      title="Apps"
    >
      {/* Pending, error, empty, rows. Pending draws the shape of the list and asserts nothing. */}
      {plugins.isPending || catalogue.isPending ? (
        <LoadingRows className="mt-8" label="Loading apps" rows={4} />
      ) : plugins.error || catalogue.error ? (
        <InlineNotice
          onRetry={() => {
            void plugins.refetch();
            void catalogue.refetch();
          }}
          retrying={plugins.isRefetching || catalogue.isRefetching}
        >
          Couldn't load apps. Try again in a moment.
        </InlineNotice>
      ) : (
        <>
          {/*
           * First, because each one is somebody waiting. All of them, not only those about an app
           * that is connected: an app nobody has switched on has no page of its own to list them on.
           */}
          <AccessRequestsSection />

          {searchable ? (
            <div className="relative mt-8">
              <IconSearch
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                aria-label="Search apps"
                className="pl-9"
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search apps"
                type="search"
                value={search}
              />
            </div>
          ) : null}

          {needle && shownServers.length === 0 && shownExplore.length === 0 ? (
            /* One answer for the whole page, not an empty box under each heading. */
            <PageEmpty icon={IconSearch} title="No matches">
              {`No app here matches "${search.trim()}".`}
            </PageEmpty>
          ) : (
            <>
              {/* The primary list: the card of rows, each with where that app stands. */}
              {needle && shownServers.length === 0 ? null : (
                <PageSection
                  className={searchable ? "mt-8" : undefined}
                  description="Added for everybody. Open one to set it up and choose which Bots get its tools."
                  title="Connected"
                >
                  {servers.length === 0 ? (
                    <PageEmpty icon={IconPlug} title="Nothing connected yet">
                      Pick one from the list below.
                    </PageEmpty>
                  ) : (
                    <PageRows>
                      {shownServers.map((server, index) => {
                        const failure = toolsListError(server.lastError, {
                          title: server.title,
                          personal: false,
                        });
                        const summary = summaryFor(
                          server,
                          authByKey.get(server.id),
                          connected.has(server.id),
                        );
                        const requests = requestCounts?.byApp[server.id] ?? 0;
                        return (
                          <React.Fragment key={server.id}>
                            {/*
                             * A real link with no children. `useRender` merges props, and children
                             * passed here replace the row's own: the media, content and actions all
                             * vanish and the row draws empty. Its accessible name comes from the
                             * title inside it.
                             */}
                            <Item
                              data-testid={`plugin-${server.id}`}
                              render={<Link {...paths.plugin(server.id)} />}
                              size="sm"
                            >
                              <ItemMedia>
                                <AppMark
                                  id={server.id}
                                  logo={server.logo}
                                  name={server.title}
                                />
                              </ItemMedia>
                              <ItemContent className="min-w-0">
                                <ItemTitle className="max-w-full">
                                  <span
                                    className="truncate"
                                    title={server.title}
                                  >
                                    {server.title}
                                  </span>
                                </ItemTitle>
                                {/*
                                 * The vendor's last failure takes the description's place when
                                 * there is one. A server with no tools and no explanation reads as
                                 * a server that offers nothing, which sends somebody looking in the
                                 * wrong place. No line at all for an app with neither, so its name
                                 * sits level with its mark.
                                 */}
                                {(failure ?? server.summary) ? (
                                  <ItemDescription
                                    className={
                                      failure ? "text-destructive" : undefined
                                    }
                                  >
                                    {failure ?? server.summary}
                                  </ItemDescription>
                                ) : null}
                              </ItemContent>
                              {/*
                               * One element, so the row says its standing once. On a phone it is
                               * the row's last line, tucked under the text and lined up with it,
                               * so it never squeezes the name.
                               */}
                              <div
                                className={cn(
                                  ROW_STANDING,
                                  // With no line under the name, the 32px mark sets the first line's height: tuck up past it.
                                  !(failure ?? server.summary) &&
                                    "max-sm:-mt-3.5",
                                )}
                              >
                                <PendingRequests count={requests} />
                                <Standing
                                  failed={failure != null}
                                  summary={summary}
                                />
                              </div>
                              <ItemActions>
                                <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                              </ItemActions>
                            </Item>
                            {index !== shownServers.length - 1 && <Separator />}
                          </React.Fragment>
                        );
                      })}
                    </PageRows>
                  )}
                </PageSection>
              )}

              {/*
               * What else there is, as small cards two across: lighter than the list above, because
               * none of these is in use yet. No status on them. Every one is "not added", and the
               * same two words on every card say nothing.
               */}
              {needle && shownExplore.length === 0 ? null : (
                <PageSection
                  description="Reviewed, first-party servers. Open one to add it."
                  title="Explore apps"
                >
                  {explore.length === 0 ? (
                    <PageEmpty icon={IconCircleCheck} title="All connected">
                      Every app in the catalogue is connected.
                    </PageEmpty>
                  ) : (
                    <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {shownExplore.map((entry: CatalogueItem) => {
                        const requests = requestCounts?.byApp[entry.key] ?? 0;
                        return (
                          <li className="flex" key={entry.key}>
                            <Link
                              {...paths.plugin(entry.key)}
                              className={cn(
                                surface.card,
                                surface.pressable,
                                "group/tile flex min-h-16 w-full flex-row items-start gap-3 p-3",
                              )}
                              data-testid={`plugin-${entry.key}`}
                            >
                              <AppMark id={entry.key} name={entry.title} />
                              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="flex flex-row items-center gap-2">
                                  <span
                                    className="truncate font-medium text-sm leading-snug"
                                    title={entry.title}
                                  >
                                    {entry.title}
                                  </span>
                                  <PendingRequests count={requests} />
                                </span>
                                <span className="line-clamp-2 text-pretty text-muted-foreground text-sm leading-snug sm:text-xs sm:leading-normal">
                                  {entry.summary}
                                </span>
                              </span>
                              {/* Says the tile opens, and wakes up with it: quiet until the pointer is on the card. */}
                              <IconChevronRight
                                aria-hidden="true"
                                className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-fast ease-out motion-reduce:transition-none [@media(hover:hover)]:group-hover/tile:translate-x-0.5"
                              />
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </PageSection>
              )}
            </>
          )}

          <PageSection
            description={moreAppsSectionDescription(provider)}
            title="More apps"
          >
            <PageRows>
              {/*
               * The row states the setting rather than hiding the feature. A deployment with no
               * Composio key still says that Composio is a thing this build can do and names the
               * variable that turns it on — a section that simply vanished would leave an
               * administrator with nothing to search for, and nothing to tell them the handful of
               * connectors above is not the whole story.
               */}
              {moreApps.linked ? (
                <Item
                  data-testid="plugin-directory"
                  /* The ACTIVE provider's own directory, by the provider rather than a path
                     written here: a hard-coded path is the lowercase spelling of a vendor name,
                     which is how this row pointed every Arcade deployment at a screen that
                     redirected it straight back. `brokerDirectory` names only routes the
                     generated route tree has, so a path no route answers does not compile. */
                  render={<Link {...paths.brokerDirectory(provider)} />}
                  size="sm"
                >
                  <ItemMedia variant="icon">
                    <IconApps />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{moreApps.title}</ItemTitle>
                    <ItemDescription>{moreApps.description}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </ItemActions>
                </Item>
              ) : (
                /* No chevron and no link: the row goes nowhere, because there is nowhere to go
                   until the key is set. */
                <Item data-testid="plugin-directory" size="sm">
                  <ItemMedia variant="icon">
                    <IconApps />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{moreApps.title}</ItemTitle>
                    <ItemDescription className="line-clamp-none">
                      {moreApps.description}
                    </ItemDescription>
                  </ItemContent>
                  <div className={ROW_STANDING}>
                    <StatusPill tone="warning">Needs setup</StatusPill>
                  </div>
                </Item>
              )}
            </PageRows>
          </PageSection>
        </>
      )}
      {children}
    </PageShell>
  );
}

/**
 * Where a connected app stands, on the right of its row.
 *
 * A pill only where the standing is something to act on: the vendor refused the last read, nobody
 * has connected, or it lists no tools. A count of tools and Bots is the ordinary case and stays
 * plain text, so the pills on the page are the rows worth opening.
 */
function Standing({ failed, summary }: { failed: boolean; summary: string }) {
  if (failed) return <StatusPill tone="danger">Needs attention</StatusPill>;
  // About the admin reading, not the deployment: said, without the colour of a fault.
  if (summary === "Not connected") return <StatusPill>{summary}</StatusPill>;
  if (summary === "No tools yet") {
    return <StatusPill tone="warning">{summary}</StatusPill>;
  }
  return (
    <span className="whitespace-nowrap text-muted-foreground text-xs tabular-nums max-sm:text-sm">
      {summary}
    </span>
  );
}

/**
 * "2 requests", beside a row's summary, in the accent pill so it is the first thing on the row that
 * reads as something to do. Nothing at zero: a count of nothing on every row is noise.
 */
function PendingRequests({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <StatusPill tone="accent">
      {count} {count === 1 ? "request" : "requests"}
    </StatusPill>
  );
}
