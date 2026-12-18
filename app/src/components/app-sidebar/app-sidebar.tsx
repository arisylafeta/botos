import {
  IconChevronDown,
  IconLogout,
  IconPlus,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  Link,
  type LinkOptions,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type * as React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BrandName } from "@/components/edition/brand-name";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { useBeforeCommandNavigate } from "@/components/navigation/command-menu";
import { openNewOrganization } from "@/components/organizations/new-organization-dialog";
import { OrganizationMenuItems } from "@/components/organizations/organization-menu";
import { useSwitchOrganization } from "@/components/organizations/use-switch-organization";
import {
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { untitledLine } from "@/lib/channels/label";
import {
  type ChannelSummary,
  channelListQueryOptions,
  channelSearchInfiniteQueryOptions,
  isChannelSearchable,
  normalizeChannelSearch,
} from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { appConfig } from "@/lib/generated/application-config";
import { EASE_OUT, ENTRANCE_SECONDS } from "@/lib/motion";
import { type NavigationItem, useNavigationItems } from "@/lib/navigation";
import {
  useOrganizationChoices,
  useWaitingInvitationCount,
} from "@/lib/organizations/queries";
import { relativeTimeShort } from "@/lib/relative-time";
import { useHiddenChannels } from "@/lib/settings/hidden-channels";
import {
  type MessageListEmphasis,
  useMessageListEmphasis,
} from "@/lib/settings/message-list";
import { BotsNavBadge } from "../bot-profile/attention";
import {
  RecordingDot,
  recordingTooltip,
  useLiveRecording,
} from "../browser/browser-nav-item";
import { Button } from "../ui/button";
import { AccountMenu, accountMenuClassName } from "./account-label";
import { Channel } from "./channel";
import { ChannelPagination } from "./channel-pagination";
import { useSignOut } from "./use-sign-out";

const appLinkOptions = { to: "/" } satisfies LinkOptions;

const userMenuItemClassName = "gap-2.5";

/**
 * Cap layout animation because `layout` measures every animated row on each reorder.
 */
const MAX_ANIMATED_ROWS = 60;

/**
 * The loaded roster, narrowed to what the person typed.
 *
 * Matches the channel's name, its summary, its opening and the last message, because those are the
 * things the row can actually show — searching against something invisible returns results a person
 * cannot account for. The opening and the last message are included because one of them is what the
 * second line draws until the conversation has been named.
 *
 * Only what is loaded. This sidebar asks the server instead (see `SearchResults`), which searches
 * the whole history; the alternate skins' rosters still narrow their loaded rows with this.
 *
 * An empty query returns the input array unchanged rather than a copy, so typing and clearing does
 * not hand `AnimatePresence` a new array identity and restage the whole list.
 */
export function matchingChannels(
  channels: ChannelSummary[] | undefined,
  query: string,
): ChannelSummary[] {
  if (!channels) {
    return [];
  }
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return channels;
  }
  return channels.filter((channel) =>
    [channel.name, channel.summary, channel.opening, channel.lastMessage].some(
      (field) => field?.toLowerCase().includes(needle),
    ),
  );
}

/** How long typing has to pause before the box is searched. */
export const SEARCH_DEBOUNCE_MS = 250;

/** What the search box searches, said where the person types. Not every word of every message. */
export const SEARCH_SCOPE = "Search conversation names and recent messages";
export const SEARCH_HINT = "Type at least 2 characters to search history";

/**
 * `value`, once it has stopped changing for `delay`. Each search is a request, so one per pause in
 * typing rather than one per keystroke.
 */
function useDebounced(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/**
 * Pinned channels first, everything else after, newest activity first within each group.
 *
 * The mirror of a server rule, not the rule itself: the roster query orders pinned-first and its
 * cursor carries the pin, so a pinned channel arrives on page one however long ago it was last
 * spoken in. Sorting here as well is for what happens between refetches — the socket patches a pin
 * onto a loaded row without moving it, and re-sorts a page by recency alone — which is the same
 * reason `byRecency` in use-channel-events.ts mirrors the recency rule. A stable partition, so the
 * recency order inside each group is whatever arrived.
 */
export function pinnedFirst(channels: ChannelSummary[]): ChannelSummary[] {
  return [...channels].sort((a, b) => Number(b.pinned) - Number(a.pinned));
}

/**
 * Whether a Bot has said something this member has not had on screen yet.
 *
 * A Bot's message, and only a Bot's: your own message carries a null agent id and reading your own
 * words needs no marker. ISO-8601 strings compare correctly as strings, which is the same bet the
 * server's recency sort already makes.
 */
export function hasUnseenActivity(channel: ChannelSummary): boolean {
  if (channel.lastMessageAgentId === null || channel.lastMessageAt === null) {
    return false;
  }
  return (
    channel.lastReadAt === null || channel.lastMessageAt > channel.lastReadAt
  );
}

/** Unseen activity somewhere you are not looking. The open channel never shows the dot. */
export function isUnread(
  channel: ChannelSummary,
  openChannelId: string | undefined,
): boolean {
  return channel.id !== openChannelId && hasUnseenActivity(channel);
}

/**
 * A roster row that can animate.
 *
 * Two movements only: a channel that did not exist fades in, and a channel that was just spoken in
 * moves to the top. Nothing else animates, a roster that reacts to being read is a roster that
 * moves under the cursor.
 */
function ChannelRow({
  channel,
  animateOrder,
  emphasis,
}: {
  channel: ChannelSummary;
  animateOrder: boolean;
  emphasis: MessageListEmphasis;
}) {
  const shouldReduceMotion = useReducedMotion();
  // Whether this row is unread, as a boolean, for the same reason `Channel` computes `isOpen`
  // that way: navigating re-renders the rows whose answer changed, not the whole roster.
  const unread = useParams({
    strict: false,
    select: (params) =>
      isUnread(channel, (params as { channelId?: string }).channelId),
  });
  return (
    <motion.div
      animate={{ opacity: 1, transform: "translateY(0px)" }}
      initial={{
        opacity: 0,
        transform: shouldReduceMotion ? "none" : "translateY(-8px)",
      }}
      exit={{ opacity: 0 }}
      layout={animateOrder && !shouldReduceMotion ? "position" : false}
      transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
    >
      <Channel
        emphasis={emphasis}
        channelId={channel.id}
        participantIds={channel.agentIds}
        name={channel.name}
        summary={channel.summary ?? undefined}
        untitled={untitledLine(channel)}
        lastMessageAt={
          channel.lastMessageAt
            ? relativeTimeShort(channel.lastMessageAt)
            : undefined
        }
        pinned={channel.pinned}
        canRename={channel.canRename ?? false}
        unread={unread}
        // A turn running, or work the conversation waits on between turns: a hop, a routine.
        busy={(channel.busy ?? false) || (channel.work?.length ?? 0) > 0}
      />
    </motion.div>
  );
}

/**
 * What the server found for the search box, a page at a time.
 *
 * The answer is for the text in the box or it is not shown: while the box is still settling, or the
 * first page is on its way, this says it is searching. A list left over from what was typed a
 * moment ago would answer a question nobody is asking any more, and an empty one would say there
 * is nothing to find. A failure says so and offers Retry. It is never shown as no matches.
 *
 * FILTERING DOES NOT ANIMATE. The rows are drawn without the roster's order animation: results
 * replace each other as somebody types, and a list that moves under them is the very thing they
 * are trying to read.
 */
function SearchResults({
  term,
  settled,
  emphasis,
}: {
  /** The search as it was when typing last paused, normalised. This is what is asked for. */
  term: string;
  /** Whether that is still what is in the box. */
  settled: boolean;
  emphasis: MessageListEmphasis;
}) {
  const results = useInfiniteQuery(channelSearchInfiniteQueryOptions(term));

  if (!settled || results.isPending) {
    return (
      <p className="px-2.5 py-2 text-xs" role="status">
        <span className="liquid-shimmer-text">Searching…</span>
      </p>
    );
  }
  if (!results.data) {
    return (
      <div className="flex flex-col items-start gap-2 px-2.5 py-2">
        <p
          className="text-muted-foreground text-xs leading-relaxed"
          role="alert"
        >
          {results.error?.message || "Couldn't search your conversations."}
        </p>
        <Button
          variant="secondary"
          size="sm"
          disabled={results.isFetching}
          onClick={() => void results.refetch()}
        >
          Retry
        </Button>
      </div>
    );
  }
  if (results.data.length === 0) {
    return (
      <div className="px-2.5 py-2">
        <p className="font-medium text-sm">
          No conversations match your search
        </p>
        <p className="mt-0.5 text-pretty text-muted-foreground text-xs leading-relaxed">
          {`No conversation has “${term}” in its name or recent messages.`}
        </p>
      </div>
    );
  }
  return (
    <>
      {/* Mounted with its first rows, so they appear without the entrance a new channel gets. */}
      <AnimatePresence initial={false}>
        {results.data.map((channel) => (
          <ChannelRow
            emphasis={emphasis}
            key={channel.id}
            animateOrder={false}
            channel={channel}
          />
        ))}
      </AnimatePresence>
      {results.hasNextPage ? (
        <div className="px-2 py-3 text-center">
          {results.isFetchNextPageError ? (
            <p role="alert" className="mb-2 text-xs text-muted-foreground">
              Couldn't load more results.
            </p>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            className="w-full text-xs"
            disabled={results.isFetching}
            onClick={() => void results.fetchNextPage({ cancelRefetch: false })}
          >
            {results.isFetchingNextPage
              ? "Loading more results…"
              : results.isFetchNextPageError
                ? "Retry"
                : "Load more results"}
          </Button>
        </div>
      ) : null}
    </>
  );
}

/**
 * Whether the pointer has stayed where it was since the page last changed.
 *
 * The account menu opens upwards, over the rows above it, and Invitations sits right over Bots. Chosen
 * from there, the menu goes and leaves the pointer resting on Bots, which took its hover fill: the
 * same fill the open page's row has, so on /invitations Bots read as the page that was open. Until
 * the pointer moves, a row it happens to be over is not filled. A browser can tell the page what is
 * under a pointer that did not move, with no distance moved; only a real move counts.
 */
function usePointerRestingSinceNavigation(): boolean {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const [movedOn, setMovedOn] = useState<string | null>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const moved = (event: PointerEvent) => {
      // By the distance the event reports, or, where a browser reports none, by where it lands.
      const before = last.current;
      last.current = { x: event.clientX, y: event.clientY };
      if (
        event.movementX !== 0 ||
        event.movementY !== 0 ||
        (before !== null &&
          (before.x !== event.clientX || before.y !== event.clientY))
      )
        setMovedOn(pathname);
    };
    window.addEventListener("pointermove", moved);
    return () => window.removeEventListener("pointermove", moved);
  }, [pathname]);
  return movedOn !== pathname;
}

/** One of the main menu's own destinations, in the sidebar's footer, with what goes at the end of its row. */
function PrimaryNavItem({
  item,
  tooltip,
  children,
}: {
  item: NavigationItem;
  tooltip?: React.ComponentProps<typeof SidebarMenuButton>["tooltip"];
  children?: React.ReactNode;
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        // No hover fill under a pointer that has not moved since the page changed (see
        // usePointerRestingSinceNavigation); the open page's row keeps its own.
        className="h-9 gap-2.5 text-sidebar-foreground/85 max-md:h-11 group-data-[pointer-resting]/footer-menu:hover:bg-transparent group-data-[pointer-resting]/footer-menu:data-[status=active]:hover:bg-surface-selected"
        render={(props) => (
          <Link
            {...props}
            to={item.to}
            activeProps={{
              className:
                "bg-surface-selected font-medium text-foreground hover:bg-surface-selected [&_[data-nav-icon]]:text-foreground",
            }}
          />
        )}
        tooltip={tooltip}
      >
        <div
          className="flex size-7 items-center justify-center text-muted-foreground transition-colors duration-fast group-hover/menu-button:text-foreground [&_svg]:size-5! [&_svg]:stroke-[1.75]"
          data-nav-icon
        >
          <item.icon />
        </div>
        <span className="text-sm">{item.label}</span>
        {/*
         * What the row carries at its end (a count, a dot), centred on the label's line: a count
         * is a 20px capsule with its digit dead centre, whatever line-height it arrived with.
         */}
        {children ? (
          <span className="ml-auto flex shrink-0 items-center *:ml-0 [&>.tabular-nums]:grid [&>.tabular-nums]:h-5 [&>.tabular-nums]:min-w-5 [&>.tabular-nums]:place-items-center [&>.tabular-nums]:leading-none">
            {children}
          </span>
        ) : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/**
 * The Skills entry. While any of the person's Recorders records, it carries a red dot named for the recording, and a
 * tooltip saying the same, as the Teach a Bot entry once did. Nothing extra otherwise.
 */
function SkillsNavItem({ item }: { item: NavigationItem }) {
  const recording = useLiveRecording();
  return (
    <PrimaryNavItem
      item={item}
      tooltip={recordingTooltip(recording, item.label)}
    >
      {recording ? <RecordingDot {...recording} /> : null}
    </PrimaryNavItem>
  );
}

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const emphasis = useMessageListEmphasis();
  const signOut = useSignOut();
  const signOutOffered = useSignOutOffered();
  // Where OpenBot lists no organizations, the menu has none at all.
  const organizationChoices = useOrganizationChoices();
  const invitationsWaiting = useWaitingInvitationCount();
  const switchOrganization = useSwitchOrganization();
  const pointerResting = usePointerRestingSinceNavigation();
  const channels = useInfiniteQuery(channelListQueryOptions());
  // One socket for the app, opened where the roster is kept live.
  useChannelEvents();
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [hiddenExpanded, setHiddenExpanded] = useState(false);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const glassTheme = useGlassTheme();
  const debouncedSearch = useDebounced(search, SEARCH_DEBOUNCE_MS);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const term = normalizeChannelSearch(search);
  const debouncedTerm = normalizeChannelSearch(debouncedSearch);
  const searching = term.length > 0;
  const searchable = isChannelSearchable(term);
  const { isHidden } = useHiddenChannels();
  /*
   * WHILE SEARCHING, THE ROSTER IS NOT ON SCREEN. Its rows and its pagination unmount, so nothing
   * pages through recent history looking for a match: the server searches all of it. Clearing the
   * box puts the roster back as it was, scrolled where it was.
   */
  const rosterScroll = useRef<number | null>(null);
  const changeSearch = (value: string) => {
    if (!searching && normalizeChannelSearch(value)) {
      rosterScroll.current = scrollRoot.current?.scrollTop ?? 0;
    }
    setSearch(value);
  };
  useLayoutEffect(() => {
    if (searching || rosterScroll.current === null || !scrollRoot.current) {
      return;
    }
    scrollRoot.current.scrollTop = rosterScroll.current;
    rosterScroll.current = null;
  }, [searching]);
  const allChannels = pinnedFirst(channels.data ?? []);
  const visibleChannels = allChannels.filter(
    (channel) => !isHidden(channel.id),
  );
  const hiddenChannels = allChannels.filter((channel) => isHidden(channel.id));
  const animateOrder = (channels.data?.length ?? 0) <= MAX_ANIMATED_ROWS;
  const navigation = useNavigationItems();
  const { setOpenMobile } = useSidebar();
  // Opened with Cmd/Ctrl+K over the phone sidebar, the menu closes it before it navigates.
  useBeforeCommandNavigate(() => setOpenMobile(false));

  const toggleSearch = () => {
    setSearchOpen((prev) => {
      const next = !prev;
      if (next) {
        requestAnimationFrame(() =>
          searchWrapRef.current?.querySelector("input")?.focus(),
        );
      } else {
        changeSearch("");
      }
      return next;
    });
  };

  return (
    <Sidebar variant="inset" {...props}>
      <SidebarHeader className="gap-0 px-2 py-1.5">
        <SidebarMenu>
          <SidebarMenuItem className="flex h-9 flex-row items-center gap-1.5">
            {/* Compact top bar: quiet brand mark on the left, circular filter & new-chat actions on the right. */}
            <SidebarMenuButton
              className="h-8 font-semibold text-sm leading-tight tracking-[-0.02em]"
              render={(props) => (
                <Link {...appLinkOptions} {...props}>
                  <BrandName>{appConfig.brand.productName}</BrandName>
                </Link>
              )}
            />
            <Button
              aria-expanded={searchOpen || searching}
              aria-label="Filter conversations"
              className="size-8 rounded-full text-muted-foreground hover:text-foreground"
              onClick={toggleSearch}
              size="icon-sm"
              variant={searchOpen || searching ? "secondary" : "ghost"}
            >
              {searchOpen || searching ? (
                <IconX className="size-4" stroke={1.75} />
              ) : (
                <IconSearch className="size-4" stroke={1.75} />
              )}
            </Button>
            <Button
              aria-label="New conversation"
              className="size-8 rounded-full text-muted-foreground hover:text-foreground"
              size="icon-sm"
              variant="ghost"
              render={(props) => (
                <Link
                  {...props}
                  to="/channel/new"
                  activeProps={{
                    className: "bg-surface-selected text-foreground",
                  }}
                />
              )}
            >
              <IconPlus className="size-4" stroke={1.75} />
            </Button>
          </SidebarMenuItem>
        </SidebarMenu>
        {/*
         * Search lives in SidebarHeader (outside SidebarContent's scroll/layout group) so expanding
         * it shifts the entire clipped list down in lockstep with zero row overlap.
         */}
        <AnimatePresence initial={false}>
          {searchOpen || searching ? (
            <motion.div
              animate={{ height: "auto", opacity: 1 }}
              className="overflow-hidden"
              exit={{ height: 0, opacity: 0 }}
              initial={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.16, ease: EASE_OUT }}
            >
              <div className="pt-2 pb-0.5" ref={searchWrapRef}>
                <GlassInput
                  aria-describedby={
                    searching ? "conversation-search-scope" : undefined
                  }
                  aria-label="Search conversations"
                  className="w-full"
                  clearLabel="Clear filter"
                  key={glassTheme}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setSearchOpen(false);
                      changeSearch("");
                    }
                  }}
                  onValueChange={(value) => changeSearch(value)}
                  placeholder="Filter bots & chats…"
                  size="sm"
                  start={<IconSearch />}
                  value={search}
                />
              </div>
              {searching ? (
                <p
                  id="conversation-search-scope"
                  className="px-2 pt-1.5 text-muted-foreground text-xs"
                >
                  {searchable ? SEARCH_SCOPE : SEARCH_HINT}
                </p>
              ) : null}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </SidebarHeader>
      <SidebarContent
        // The list dissolves into the navigation under it instead of being cut by it.
        className="[mask-image:linear-gradient(to_bottom,black_calc(100%-1.75rem),transparent)] pb-3"
        ref={scrollRoot}
      >
        <SidebarMenu>
          <SidebarGroup className="gap-0.5 py-0">
            <div className="w-full h-1" />
            {searching ? (
              searchable ? (
                <SearchResults
                  emphasis={emphasis}
                  settled={debouncedTerm === term}
                  term={debouncedTerm}
                />
              ) : null
            ) : (
              <>
                {/*
                 * TWO DIFFERENT NOTHINGS, AND SAYING THE WRONG ONE IS ALARMING. A roster nobody
                 * has used yet needs telling how to start; a search that matches nothing says so
                 * and quotes it back (see SearchResults). Told "you don't have channels yet" while
                 * holding a typo, a person reads their conversations as gone.
                 */}
                {channels.data?.length === 0 ? (
                  /*
                   * One quiet line where the rows will be, no box: an empty list is not a thing
                   * that failed, and a tall placeholder pushed the navigation off its place.
                   */
                  <div className="px-2.5 py-2">
                    <p className="font-medium text-sm">No conversations yet</p>
                    <p className="mt-0.5 text-pretty text-muted-foreground text-xs leading-relaxed">
                      Start a conversation with a Bot and it shows up here.
                    </p>
                  </div>
                ) : null}
                <AnimatePresence initial={false}>
                  {visibleChannels.map((channel) => (
                    <ChannelRow
                      emphasis={emphasis}
                      key={channel.id}
                      animateOrder={animateOrder}
                      channel={channel}
                    />
                  ))}
                </AnimatePresence>
                {hiddenChannels.length > 0 ? (
                  <div className="mt-2 pt-1">
                    <button
                      aria-expanded={hiddenExpanded}
                      className="flex w-full items-center justify-between rounded-full px-2.5 py-1.5 text-muted-foreground text-xs transition-colors duration-fast ease-out hover:bg-surface-hover hover:text-foreground"
                      onClick={() => setHiddenExpanded((prev) => !prev)}
                      type="button"
                    >
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <IconChevronDown
                          className={`size-3.5 transition-transform duration-fast ${hiddenExpanded ? "rotate-0" : "-rotate-90"}`}
                        />
                        Hidden Bots
                      </span>
                      <span className="tabular-nums">
                        {hiddenChannels.length}
                      </span>
                    </button>
                    {hiddenExpanded ? (
                      <div className="mt-0.5 flex flex-col gap-0.5">
                        {hiddenChannels.map((channel) => (
                          <ChannelRow
                            emphasis={emphasis}
                            key={channel.id}
                            animateOrder={false}
                            channel={channel}
                          />
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {/* Never searching here: a search unmounts the roster, this with it. */}
                <ChannelPagination
                  query={channels}
                  scrollRoot={scrollRoot}
                  searching={false}
                />
              </>
            )}
          </SidebarGroup>
        </SidebarMenu>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu
          className="group/footer-menu gap-0.5"
          data-pointer-resting={pointerResting || undefined}
        >
          {navigation
            .filter((item) => item.section === "primary")
            .map((item) =>
              // Skills says when a recording is live: teaching a Bot a task is how a skill is recorded.
              item.id === "skills" ? (
                <SkillsNavItem item={item} key={item.id} />
              ) : (
                <PrimaryNavItem item={item} key={item.id}>
                  {/* What waits on you across every Bot; Bots lists them first. */}
                  {item.id === "bots" ? <BotsNavBadge /> : null}
                </PrimaryNavItem>
              ),
            )}
          <SidebarMenuItem>
            <AccountMenu>
              <DropdownMenuContent
                align="start"
                className={accountMenuClassName}
                side="top"
                sideOffset={8}
              >
                {organizationChoices ? (
                  <OrganizationMenuItems
                    choices={organizationChoices}
                    invitationsWaiting={invitationsWaiting}
                    itemClassName={userMenuItemClassName}
                    onNew={() => {
                      // A narrow window's sheet would wait behind the dialog.
                      setOpenMobile(false);
                      openNewOrganization();
                    }}
                    switching={switchOrganization}
                  />
                ) : null}
                {navigation
                  .filter((item) => item.section === "account")
                  .map((item) => (
                    <DropdownMenuItem
                      className={userMenuItemClassName}
                      key={item.id}
                      // A link closes a narrow window's sheet as it is followed.
                      render={<Link to={item.to} />}
                    >
                      <item.icon />
                      <BrandName>{item.label}</BrandName>
                    </DropdownMenuItem>
                  ))}
                {signOutOffered ? (
                  <DropdownMenuItem
                    className={userMenuItemClassName}
                    disabled={signOut.pending}
                    onClick={signOut.run}
                    variant="destructive"
                  >
                    <IconLogout />
                    Sign out
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </AccountMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
