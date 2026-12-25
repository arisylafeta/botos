import { IconKey, IconPlug, IconSearch } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions } from "@tanstack/react-router";
import * as React from "react";
import { AppIcon } from "@/components/connections/app-icon";
import {
  CAPABILITIES_SHELL_CLASS,
  CRISP_CARD_SURFACE,
  DelayedShimmer,
  InlineNotice,
  StatusPill,
} from "@/components/connections/liquid-parts";
import { useDirectoryAdd } from "@/components/connections/use-directory-add";
import {
  PageEmpty,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SearchField, ShimmerBar } from "@/components/liquid";
import { BrokerAppSheet } from "@/components/plugins/broker-app-sheet";
import { Button } from "@/components/ui/button";
import {
  appsQueryOptions,
  type DirectoryApp,
  directorySlug,
} from "@/lib/apps/queries";
import {
  cachedDirectoryQueryOptions,
  searchDirectory,
} from "@/lib/connections/directory-cache";
import { useManagePaths } from "@/lib/manage-paths";
import {
  type DirectoryAppState,
  directoryConnect,
} from "@/lib/plugins/directory-state";
import {
  consentBreadth,
  coverageWarning,
  keyNeededLine,
  matchingApps,
} from "@/lib/plugins/enablement-notes";
import {
  directoryDescriptions,
  directoryReadFailure,
  type PluginsProvider,
  providerVocabulary,
} from "@/lib/plugins/provider-vocabulary";
import { cn } from "@/lib/utils";

/** Number of cards rendered per chunk before showing "Load more". */
const PAGE_SIZE = 48;

/** Maximum number of category filter chips shown above the grid. */
const MAX_CATEGORIES = 10;

/** Placeholder card widths while the directory loads. */
const LOADING_CARDS = [96, 132, 84, 148, 108, 120];

type StatusFilter = "all" | "added" | "connected";
type ConnectFilter = "all" | "sign-in" | "key";

const CHIP_BASE =
  "liquid-focus inline-flex h-7 cursor-pointer items-center rounded-full border px-3 font-medium text-xs transition-[background-color,color,border-color,transform] duration-fast ease-out active:scale-[0.97] motion-reduce:active:scale-100 max-md:min-h-11";
const CHIP_ACTIVE =
  "border-transparent bg-primary text-primary-foreground shadow-xs";
const CHIP_IDLE =
  "border-border/50 bg-foreground/[0.04] text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground";

const CARD_GRID =
  "mt-3 grid grid-cols-1 gap-3 @min-[34rem]:grid-cols-2 @min-[56rem]:grid-cols-3";

/**
 * The active broker's directory, browsed as a fast full-width card grid over the 30-minute cached
 * catalogue with client-side search, category/connection/status filters, and a 2nd-layer detail
 * sheet.
 *
 * Every vendor word is read from {@link providerVocabulary}; nothing here branches on which broker
 * is active.
 */
export function BrokerDirectory({ provider }: { provider: PluginsProvider }) {
  const paths = useManagePaths();
  const { directoryLabel } = providerVocabulary(provider);
  const personal = paths.edition === "personal";

  const [search, setSearch] = React.useState("");
  const deferredSearch = React.useDeferredValue(search);
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("all");
  const [connectFilter, setConnectFilter] =
    React.useState<ConnectFilter>("all");
  const [categoryFilter, setCategoryFilter] = React.useState<string>("all");
  const [visibleCount, setVisibleCount] = React.useState(PAGE_SIZE);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [errorEntryId, setErrorEntryId] = React.useState<string | null>(null);

  const directory = useQuery(cachedDirectoryQueryOptions());

  const installedApps = useQuery(appsQueryOptions());
  const directoryAdd = useDirectoryAdd();

  /*
   * Reconcile cached directory entries in both directions once installed apps load so newly added
   * or removed apps are reflected immediately even while the 30-minute directory cache is warm.
   */
  const entries = React.useMemo(() => {
    const raw = directory.data ?? [];
    if (!installedApps.data) return raw;
    const addedFrom = new Map<string, string>();
    const installedIds = new Set<string>();
    for (const app of installedApps.data) {
      installedIds.add(app.id);
      if (app.directoryEntryId) {
        addedFrom.set(app.directoryEntryId, app.id);
      }
    }
    return raw.map((entry) => {
      const nextAppId =
        addedFrom.get(entry.id) ??
        (entry.appId && installedIds.has(entry.appId) ? entry.appId : null);
      return entry.appId === nextAppId ? entry : { ...entry, appId: nextAppId };
    });
  }, [directory.data, installedApps.data]);

  const categories = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      for (const raw of entry.categories ?? []) {
        const label = raw.trim();
        if (!label) continue;
        counts.set(label, (counts.get(label) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, MAX_CATEGORIES)
      .map(([name]) => name);
  }, [entries]);

  const activeCategory =
    categoryFilter === "all" || categories.includes(categoryFilter)
      ? categoryFilter
      : "all";

  const trimmedQuery = deferredSearch.trim();

  const filtered = React.useMemo(() => {
    const base = trimmedQuery
      ? searchDirectory(entries, trimmedQuery)
      : matchingApps(entries);

    return base.filter((entry) => {
      if (activeCategory !== "all") {
        const hasCat = (entry.categories ?? []).some(
          (c) => c.trim() === activeCategory,
        );
        if (!hasCat) return false;
      }

      if (connectFilter !== "all") {
        if (directoryConnect(entry) !== connectFilter) return false;
      }

      if (statusFilter !== "all") {
        const st = directoryAdd.stateOf(entry);
        if (statusFilter === "connected" && st.kind !== "connected") {
          return false;
        }
        if (
          statusFilter === "added" &&
          st.kind !== "added" &&
          st.kind !== "not_connected" &&
          st.kind !== "connected"
        ) {
          return false;
        }
      }

      return true;
    });
  }, [
    entries,
    trimmedQuery,
    activeCategory,
    connectFilter,
    statusFilter,
    directoryAdd.stateOf,
  ]);

  // Reset pagination whenever the search or any filter changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional reset on filter criteria change
  React.useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [trimmedQuery, activeCategory, connectFilter, statusFilter]);

  const visible = filtered.slice(0, visibleCount);
  const remaining = Math.max(0, filtered.length - visible.length);

  const hasActiveFilters =
    trimmedQuery !== "" ||
    statusFilter !== "all" ||
    connectFilter !== "all" ||
    activeCategory !== "all";

  const clearFilters = () => {
    setSearch("");
    setStatusFilter("all");
    setConnectFilter("all");
    setCategoryFilter("all");
  };

  /*
   * In the personal edition, Add adds the app and immediately starts sign-in / opens the key form.
   * In the team edition, Add stays the admin's act for everybody and does not start a personal
   * sign-in flow.
   */
  const handleAdd = (entry: DirectoryApp) => {
    setErrorEntryId(entry.id);
    directoryAdd.add(personal ? entry : { ...entry, connectsWith: "nothing" });
  };

  const handleConnect = (entry: DirectoryApp, serverId: string) => {
    setErrorEntryId(entry.id);
    directoryAdd.connect(entry, serverId);
  };

  const connectLinkFor = (
    entry: DirectoryApp,
    state: DirectoryAppState,
  ): LinkOptions | null => {
    if (directoryConnect(entry) !== "key" || state.kind !== "not_connected") {
      return null;
    }
    return personal
      ? {
          to: "/connections/$key",
          params: { key: state.serverId },
          search: { connect: true },
        }
      : paths.plugin(state.serverId);
  };

  const manageLinkFor = (
    entry: DirectoryApp,
    state: DirectoryAppState,
  ): LinkOptions | null => {
    const serverId =
      state.kind === "connected" || state.kind === "not_connected"
        ? state.serverId
        : entry.appId;
    if (!serverId) return null;
    return personal
      ? { to: "/connections/$key", params: { key: serverId } }
      : paths.plugin(serverId);
  };

  const selectedEntry = selectedId
    ? (entries.find((e) => e.id === selectedId) ?? null)
    : null;
  const selectedState = selectedEntry
    ? directoryAdd.stateOf(selectedEntry)
    : null;

  const signingInEntry = directoryAdd.signingIn
    ? (entries.find((e) => e.id === directoryAdd.signingIn) ?? null)
    : null;

  const activeErrorEntryId = directoryAdd.error
    ? (errorEntryId ?? directoryAdd.signingIn)
    : null;

  return (
    <PageShell
      backButton={{ label: paths.pluginsLabel, linkProps: paths.plugins() }}
      className={cn("@container", CAPABILITIES_SHELL_CLASS)}
      description={directoryDescriptions(paths.edition).page}
      descriptionAsTooltip
      title={directoryLabel}
      width="wide"
    >
      <PageSection title="Apps">
        {directoryAdd.error ? (
          <InlineNotice className="mt-3 break-words">
            {directoryAdd.error}
          </InlineNotice>
        ) : null}

        {directoryAdd.blockedUrl && signingInEntry ? (
          <InlineNotice className="mt-3" tone="warning">
            This browser blocked the tab.{" "}
            <a
              className="liquid-focus rounded-xs underline decoration-foreground/30 underline-offset-2 transition-colors duration-fast ease-out hover:decoration-foreground"
              href={directoryAdd.blockedUrl}
              rel="noreferrer"
              target="_blank"
            >
              Open {signingInEntry.title}'s sign-in
            </a>
            .
          </InlineNotice>
        ) : null}

        <div className="mt-3 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <SearchField
              aria-label="Search apps"
              className="min-w-[14rem] flex-1"
              onValueChange={setSearch}
              placeholder="Search apps by name or description"
              value={search}
            />

            <fieldset
              aria-label="Filter by install status"
              className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            >
              {(
                [
                  ["all", "All"],
                  ["added", "Added"],
                  ["connected", "Connected"],
                ] as const
              ).map(([value, label]) => {
                const active = statusFilter === value;
                return (
                  <button
                    aria-pressed={active}
                    className={cn(CHIP_BASE, active ? CHIP_ACTIVE : CHIP_IDLE)}
                    key={value}
                    onClick={() => setStatusFilter(value)}
                    type="button"
                  >
                    {label}
                  </button>
                );
              })}
            </fieldset>

            <fieldset
              aria-label="Filter by connection method"
              className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            >
              {(
                [
                  ["all", "Any auth"],
                  ["sign-in", "Sign-in"],
                  ["key", "API key"],
                ] as const
              ).map(([value, label]) => {
                const active = connectFilter === value;
                return (
                  <button
                    aria-pressed={active}
                    className={cn(CHIP_BASE, active ? CHIP_ACTIVE : CHIP_IDLE)}
                    key={value}
                    onClick={() => setConnectFilter(value)}
                    type="button"
                  >
                    {label}
                  </button>
                );
              })}
            </fieldset>
          </div>

          {categories.length > 0 ? (
            <fieldset
              aria-label="Filter apps by category"
              className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0"
            >
              {["all", ...categories].map((cat) => {
                const active = activeCategory === cat;
                return (
                  <button
                    aria-pressed={active}
                    className={cn(CHIP_BASE, active ? CHIP_ACTIVE : CHIP_IDLE)}
                    key={cat}
                    onClick={() => setCategoryFilter(cat)}
                    type="button"
                  >
                    {cat === "all" ? "All categories" : cat}
                  </button>
                );
              })}
            </fieldset>
          ) : null}
        </div>

        {directory.error && directory.data ? (
          <InlineNotice
            className="mt-3"
            onRetry={() => void directory.refetch()}
            quiet
            retrying={directory.isFetching}
          >
            {directory.error.message || directoryReadFailure(provider)}
          </InlineNotice>
        ) : null}

        {directory.isPending && !directory.data ? (
          <DelayedShimmer label="Loading apps">
            <div className="mt-3 flex h-4 items-center px-0.5">
              <ShimmerBar h={10} w={168} />
            </div>
            <div className={CARD_GRID}>
              {LOADING_CARDS.map((width) => (
                <div
                  className={cn(
                    CRISP_CARD_SURFACE,
                    "flex flex-col gap-3 p-3.5",
                  )}
                  key={width}
                >
                  <div className="flex items-center gap-3">
                    <ShimmerBar h={36} radius={10} w={36} />
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <ShimmerBar h={12} w={width} />
                      <ShimmerBar h={10} w="40%" />
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <ShimmerBar h={10} w="92%" />
                    <ShimmerBar h={10} w="68%" />
                  </div>
                  <div className="mt-auto flex items-center justify-between pt-1">
                    <ShimmerBar h={20} round w={64} />
                    <ShimmerBar h={28} round w={60} />
                  </div>
                </div>
              ))}
            </div>
          </DelayedShimmer>
        ) : directory.error && !directory.data ? (
          <InlineNotice
            className="mt-3"
            onRetry={() => void directory.refetch()}
            retrying={directory.isFetching}
          >
            {directory.error.message || directoryReadFailure(provider)}
          </InlineNotice>
        ) : filtered.length === 0 ? (
          <PageEmpty
            action={
              hasActiveFilters ? (
                <Button onClick={clearFilters} size="sm" variant="secondary">
                  Clear filters
                </Button>
              ) : undefined
            }
            icon={hasActiveFilters ? IconSearch : IconPlug}
            title={hasActiveFilters ? "No matches" : "No apps"}
          >
            {trimmedQuery
              ? `No app matches "${trimmedQuery}" with the current filters.`
              : hasActiveFilters
                ? "No apps match the selected filters."
                : "No apps to show yet. Try again in a moment."}
          </PageEmpty>
        ) : (
          <>
            <div className="mt-3 flex items-center justify-between gap-2 px-0.5">
              <p className="text-muted-foreground text-xs tabular-nums">
                {hasActiveFilters
                  ? `${filtered.length.toLocaleString()} ${filtered.length === 1 ? "match" : "matches"}`
                  : `${filtered.length.toLocaleString()} apps`}
                {visible.length < filtered.length
                  ? ` · Showing ${visible.length.toLocaleString()}`
                  : ""}
              </p>
              {hasActiveFilters ? (
                <button
                  className="liquid-focus cursor-pointer rounded-xs font-medium text-muted-foreground text-xs transition-colors hover:text-foreground"
                  onClick={clearFilters}
                  type="button"
                >
                  Clear filters
                </button>
              ) : null}
            </div>

            <div className={CARD_GRID}>
              {visible.map((entry) => {
                const state = directoryAdd.stateOf(entry);
                return (
                  <DirectoryGridCard
                    connectLink={connectLinkFor(entry, state)}
                    entry={entry}
                    isAdding={directoryAdd.isAdding(entry)}
                    isSigningIn={directoryAdd.isSigningIn(entry)}
                    key={entry.id}
                    onAdd={() => handleAdd(entry)}
                    onConnect={
                      state.kind === "not_connected"
                        ? () => handleConnect(entry, state.serverId)
                        : undefined
                    }
                    onSelect={() => setSelectedId(entry.id)}
                    personal={personal}
                    state={state}
                  />
                );
              })}
            </div>

            {remaining > 0 ? (
              <div className="mt-5 flex justify-center">
                <Button
                  onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  Load more ({remaining.toLocaleString()} remaining)
                </Button>
              </div>
            ) : null}
          </>
        )}
      </PageSection>

      <BrokerAppSheet
        blockedUrl={
          selectedEntry && directoryAdd.signingIn === selectedEntry.id
            ? directoryAdd.blockedUrl
            : null
        }
        connectLink={
          selectedEntry && selectedState
            ? connectLinkFor(selectedEntry, selectedState)
            : null
        }
        entry={selectedEntry}
        error={
          selectedEntry && activeErrorEntryId === selectedEntry.id
            ? directoryAdd.error
            : null
        }
        isAdding={selectedEntry ? directoryAdd.isAdding(selectedEntry) : false}
        isSigningIn={
          selectedEntry ? directoryAdd.isSigningIn(selectedEntry) : false
        }
        manageLink={
          selectedEntry && selectedState
            ? manageLinkFor(selectedEntry, selectedState)
            : null
        }
        onAdd={handleAdd}
        onConnect={handleConnect}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null);
        }}
        open={selectedEntry !== null}
        personal={personal}
        state={selectedState}
      />

      {directoryAdd.consentStep}
    </PageShell>
  );
}

/**
 * Minimal Surface B card for one directory app: brand logo, title, 2-line summary,
 * 1 compact status/category badge, and 1 flat h-7 action button.
 */
function DirectoryGridCard({
  entry,
  state,
  personal,
  isAdding,
  isSigningIn,
  connectLink,
  onAdd,
  onConnect,
  onSelect,
}: {
  entry: DirectoryApp;
  state: DirectoryAppState;
  personal: boolean;
  isAdding: boolean;
  isSigningIn: boolean;
  connectLink: LinkOptions | null;
  onAdd: () => void;
  onConnect: (() => void) | undefined;
  onSelect: () => void;
}) {
  const firstCategory = (entry.categories ?? [])
    .map((c) => c.trim())
    .find(Boolean);
  const how = directoryConnect(entry);

  return (
    <div
      className={cn(
        CRISP_CARD_SURFACE,
        "group relative flex min-w-0 flex-col gap-2.5 p-3.5 transition-[background-color,border-color] duration-fast ease-out hover:border-foreground/15 hover:bg-[color-mix(in_oklab,var(--card)_97%,var(--foreground))]",
      )}
      data-testid={`directory-${directorySlug(entry.id) ?? entry.id}`}
    >
      <button
        className="liquid-focus flex min-w-0 flex-1 cursor-pointer flex-col gap-2.5 rounded-[8px] text-left"
        onClick={onSelect}
        type="button"
      >
        <div className="flex min-w-0 items-center gap-3">
          <AppIcon
            appKey={directorySlug(entry.id) ?? undefined}
            logo={entry.logo}
            name={entry.title}
          />
          <div className="min-w-0 flex-1">
            <p
              className="truncate font-medium text-[13.5px] text-foreground leading-[18px] tracking-[-0.005em]"
              title={entry.title}
            >
              {entry.title}
            </p>
            <p className="text-[11px] text-muted-foreground tabular-nums leading-[15px]">
              {entry.actionCount}{" "}
              {entry.actionCount === 1 ? "action" : "actions"}
            </p>
          </div>
        </div>

        <p className="line-clamp-2 min-h-[2.25rem] text-[12px] text-muted-foreground leading-[1.5]">
          {entry.summary || `${entry.title} integration.`}
        </p>
      </button>

      <div className="mt-auto flex items-center justify-between gap-2 pt-0.5">
        <div className="min-w-0 truncate">
          {state.kind === "connected" ? (
            <StatusPill dot tone="success">
              Connected
            </StatusPill>
          ) : state.kind === "not_connected" ? (
            <StatusPill data-testid="directory-not-connected">
              {personal ? "Not connected" : "Added, not connected"}
            </StatusPill>
          ) : state.kind === "added" ? (
            <StatusPill>Added</StatusPill>
          ) : firstCategory ? (
            <StatusPill className="max-w-full truncate">
              {firstCategory}
            </StatusPill>
          ) : how === "key" ? (
            <StatusPill>API key</StatusPill>
          ) : null}
        </div>

        <div className="shrink-0">
          {state.kind === "loading" ? (
            <ShimmerBar h={28} round w={60} />
          ) : state.kind === "addable" ? (
            <Button
              className="h-7 min-w-[60px] px-3 text-[12px] max-md:min-h-11"
              disabled={isAdding || isSigningIn}
              onClick={onAdd}
              size="sm"
              type="button"
              variant="secondary"
            >
              {isAdding ? "Adding…" : "Add"}
            </Button>
          ) : state.kind === "not_connected" ? (
            connectLink ? (
              <Button
                aria-label={`Connect ${entry.title}`}
                className="h-7 min-w-[60px] px-3 text-[12px] max-md:min-h-11"
                render={<Link {...connectLink} />}
                size="sm"
                variant="secondary"
              >
                Connect
              </Button>
            ) : (
              <Button
                aria-label={isSigningIn ? undefined : `Connect ${entry.title}`}
                className="h-7 min-w-[60px] px-3 text-[12px] max-md:min-h-11"
                disabled={isSigningIn}
                onClick={onConnect}
                size="sm"
                type="button"
                variant="secondary"
              >
                {isSigningIn ? `Waiting for ${entry.title}…` : "Connect"}
              </Button>
            )
          ) : (
            <Button
              className="h-7 px-2.5 text-[12px] text-muted-foreground hover:text-foreground max-md:min-h-11"
              onClick={onSelect}
              size="sm"
              type="button"
              variant="ghost"
            >
              Details
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * "Needs a key from 1Password" on an app that takes a key typed in, so nobody who expected a
 * sign-in is surprised at Connect. Drawn inside the detail sheet whether or not the app is added.
 */
export function KeyNeededNote({ app }: { app: DirectoryApp }) {
  const line = keyNeededLine(app);
  if (!line) return null;
  return (
    <p
      className="flex items-center gap-1.5 text-muted-foreground text-xs"
      data-testid="key-needed"
    >
      <IconKey aria-hidden="true" className="size-3.5 shrink-0" />
      {line}
    </p>
  );
}

/** The coverage warning shown in the detail sheet before Add is pressed. Draws nothing when none. */
export function CoverageNote({ app }: { app: DirectoryApp }) {
  const warning = coverageWarning(app);
  if (!warning) return null;
  return (
    <p className="text-muted-foreground text-xs" data-testid="coverage-warning">
      {warning}
    </p>
  );
}

/** The breadth line shown in the detail sheet before Add is pressed. Draws nothing when none. */
export function BreadthNote({ app }: { app: DirectoryApp }) {
  const breadth = consentBreadth(app);
  if (!breadth) return null;
  return (
    <p className="text-muted-foreground text-xs" data-testid="breadth-note">
      {breadth}
    </p>
  );
}
