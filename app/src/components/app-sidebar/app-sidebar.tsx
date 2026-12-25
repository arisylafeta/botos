import {
  type Icon,
  IconBell,
  IconBrain,
  IconBuildingBank,
  IconChevronRight,
  IconHome,
  IconLayoutGrid,
  IconLogout,
  IconPalette,
  IconPlus,
  IconSearch,
  IconSettings,
  IconShieldCheck,
  IconTrash,
  IconUsers,
  IconX,
} from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  Link,
  type LinkOptions,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type * as React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";
import {
  BgStatusDot,
  SidebarBackgroundActivityPillView,
} from "@/components/background-agents";
import { SupabotsMark } from "@/components/brand/supabots-mark";
import { DeleteBotDialog } from "@/components/channels/delete-bot-dialog";
import { NewGroupDialog } from "@/components/channels/new-group-dialog";
import { BrandName } from "@/components/edition/brand-name";
import {
  GlassIconButton,
  Loading,
  SearchField,
  ShimmerBar,
  ShimmerText,
} from "@/components/liquid";
import { useBeforeCommandNavigate } from "@/components/navigation/command-menu";
import { openNewOrganization } from "@/components/organizations/new-organization-dialog";
import { OrganizationMenuItems } from "@/components/organizations/organization-menu";
import { useSwitchOrganization } from "@/components/organizations/use-switch-organization";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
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
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import {
  isActiveBackgroundSession,
  useBackgroundAgentSessions,
} from "@/lib/background-agents";
import {
  chosenGroupName,
  conversationTitle,
  groupName,
  lastMessagePreviewOf,
} from "@/lib/channels/label";
import { useLocalChannelBusy } from "@/lib/channels/local-busy";
import {
  type ChannelSummary,
  channelListQueryOptions,
  channelSearchInfiniteQueryOptions,
  isChannelSearchable,
  normalizeChannelSearch,
} from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";
import { EASE_OUT, ENTRANCE_SECONDS } from "@/lib/motion";
import { type NavigationItem, useNavigationItems } from "@/lib/navigation";
import {
  useOrganizationChoices,
  useWaitingInvitationCount,
} from "@/lib/organizations/queries";
import { primitive, VAULT } from "@/lib/primitives";
import { relativeTimeShort } from "@/lib/relative-time";
import { useHiddenChannels } from "@/lib/settings/hidden-channels";
import {
  type MessageListEmphasis,
  useMessageListEmphasis,
} from "@/lib/settings/message-list";
import { cn } from "@/lib/utils";
import { BotsNavBadge } from "../bot-profile/attention";
import { RecordingDot, useLiveRecording } from "../browser/browser-nav-item";
import { Button } from "../ui/button";
import { AccountMenu, accountMenuClassName } from "./account-label";
import {
  Channel,
  ROSTER_ROW_CLASS,
  ROSTER_ROW_SELECTED_CLASS,
} from "./channel";
import { ChannelItemContent } from "./channel-item-content";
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

/** A conversation with one Bot that is not a task's own: a candidate for that Bot's one thread. */
export function isDirectChannel(channel: ChannelSummary): boolean {
  return channel.agentIds.length === 1 && channel.task !== true;
}

/** When a conversation was last used, or made: what "most recent" means in the roster. */
function activityOf(channel: ChannelSummary): string {
  return channel.lastMessageAt ?? channel.createdAt;
}

/**
 * Each Bot's one conversation, by Bot id: the most recently used of its direct conversations.
 *
 * A Bot has a single thread, the way a contact does in a messaging app. Somebody who talked to a Bot
 * before that may have several; the newest stands for the Bot and the others leave the roster (they
 * stay reachable from search). ISO-8601 strings compare correctly as strings.
 */
export function canonicalDirectChannels(
  channels: readonly ChannelSummary[],
): Map<string, ChannelSummary> {
  const byBot = new Map<string, ChannelSummary>();
  for (const channel of channels) {
    // Deleted Bots leave the active roster (search still finds archived transcripts).
    if (!isDirectChannel(channel) || !channel.active) continue;
    const agentId = channel.agentIds[0];
    const held = byBot.get(agentId);
    if (!held || activityOf(channel) > activityOf(held)) {
      byBot.set(agentId, channel);
    }
  }
  return byBot;
}

/** One Bot in the roster, with its conversation once it has one. */
export type BotRosterEntry = {
  agentId: string;
  name: string;
  channel?: ChannelSummary;
};

/**
 * Every Bot once: those with a conversation first, most recently used first, then the Bots nobody
 * has talked to yet, in the order the Bot list gives them. Deleted Bots (`channel.active === false`)
 * are filtered out by `canonicalDirectChannels` so they leave the active roster (search still finds
 * archived transcripts).
 */
export function botRoster(
  bots: readonly { id: string; name: string }[],
  channels: readonly ChannelSummary[],
): BotRosterEntry[] {
  const canonical = canonicalDirectChannels(channels);
  const names = new Map(bots.map((bot) => [bot.id, bot.name]));
  const talked = [...canonical.values()]
    .sort((a, b) => activityOf(b).localeCompare(activityOf(a)))
    .map((channel) => ({
      agentId: channel.agentIds[0],
      name: names.get(channel.agentIds[0]) ?? channel.name,
      channel,
    }));
  const untalked = bots
    .filter((bot) => !canonical.has(bot.id))
    .map((bot) => ({ agentId: bot.id, name: bot.name }));
  return [...talked, ...untalked];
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
  botName,
  canDeleteBot = false,
}: {
  channel: ChannelSummary;
  /** The Bot's name as the Bot list has it, which is fresher than the conversation's copy. */
  botName?: string;
  /** Whether this person may delete the Bot this direct row represents. */
  canDeleteBot?: boolean;
  animateOrder: boolean;
  emphasis: MessageListEmphasis;
}) {
  const shouldReduceMotion = useReducedMotion();
  const group = isGroupChannel(channel);
  const locallyBusy = useLocalChannelBusy(
    channel.id,
    isDirectChannel(channel) ? channel.agentIds[0] : undefined,
  );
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
        name={group ? groupName(channel) : (botName ?? channel.name)}
        preview={lastMessagePreviewOf(channel)}
        title={group ? groupName(channel) : conversationTitle(channel)}
        {...(group ? { chosenName: chosenGroupName(channel) } : {})}
        lastMessageAt={
          channel.lastMessageAt
            ? relativeTimeShort(channel.lastMessageAt)
            : undefined
        }
        pinned={channel.pinned}
        canRename={channel.canRename ?? false}
        canDeleteBot={canDeleteBot}
        unread={unread}
        // A turn running, or work the conversation waits on between turns: a hop, a routine.
        busy={
          locallyBusy ||
          (channel.busy ?? false) ||
          (channel.work?.length ?? 0) > 0
        }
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
const CHANNEL_SKELETON_ROWS = [
  { id: "row-1", title: "62%", preview: "84%" },
  { id: "row-2", title: "48%", preview: "72%" },
  { id: "row-3", title: "70%", preview: "60%" },
  { id: "row-4", title: "54%", preview: "78%" },
  { id: "row-5", title: "66%", preview: "68%" },
] as const;

function ChannelRowSkeleton({
  label = "Loading conversations",
  rows = CHANNEL_SKELETON_ROWS,
}: {
  label?: string;
  rows?: readonly (typeof CHANNEL_SKELETON_ROWS)[number][];
}) {
  return (
    <Loading className="flex flex-col gap-0.5" label={label}>
      {rows.map((row) => (
        <div
          className="flex w-full flex-row items-center gap-2 rounded-[12px] border border-transparent px-2.5 py-2 max-md:min-h-[52px]"
          key={row.id}
        >
          {/* Mirrors ROSTER_ROW_CLASS + ChannelItemContent: gap-3, 32px avatar, 18px + 1px + 16px lines. */}
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <ShimmerBar h={32} round w={32} />
            <div className="flex min-w-0 flex-1 flex-col gap-px">
              <span className="flex h-[18px] items-center">
                <ShimmerText h={11} lineHeight={18} w={row.title} />
              </span>
              <span className="flex h-4 items-center">
                <ShimmerText h={9} lineHeight={16} w={row.preview} />
              </span>
            </div>
          </div>
        </div>
      ))}
    </Loading>
  );
}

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
    return <ChannelRowSkeleton label="Searching conversations" />;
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

const ACCORDION_STORAGE_PREFIX = "supabots.sidebar.accordion.";

function readAccordionStoredOpen(key: string, defaultOpen: boolean): boolean {
  if (typeof window === "undefined") return defaultOpen;
  try {
    const stored = window.localStorage.getItem(
      `${ACCORDION_STORAGE_PREFIX}${key}`,
    );
    if (stored === "open") return true;
    if (stored === "closed") return false;
    return defaultOpen;
  } catch {
    return defaultOpen;
  }
}

function writeAccordionStoredOpen(key: string, open: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      `${ACCORDION_STORAGE_PREFIX}${key}`,
      open ? "open" : "closed",
    );
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

/**
 * Collapsible sidebar section: auto-expands whenever the current route lives inside it, and
 * persists manual toggles in localStorage.
 */
function useCollapsibleNavSection(
  key: string,
  routeMatches: boolean,
  defaultOpen = false,
): [boolean, () => void] {
  const [open, setOpen] = useState<boolean>(
    () => routeMatches || readAccordionStoredOpen(key, defaultOpen),
  );

  useEffect(() => {
    if (routeMatches) {
      setOpen(true);
    }
  }, [routeMatches]);

  const toggle = () => {
    setOpen((prev) => {
      const next = !prev;
      writeAccordionStoredOpen(key, next);
      return next;
    });
  };

  return [open, toggle];
}

const COMPACT_NAV_ROW_CLASS =
  "flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-[13px] text-foreground/80 outline-none transition-[background-color,color,scale] duration-fast ease-out select-none hover:bg-surface-hover hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.985] active:bg-surface-pressed active:duration-instant motion-reduce:active:scale-100 max-md:min-h-[40px]";

const COMPACT_NAV_ACTIVE_CLASS =
  "bg-sidebar-accent/80 font-medium text-foreground hover:bg-sidebar-accent/80";

type SidebarSettingsItem = {
  id: string;
  label: string;
  icon: Icon;
  to:
    | "/settings"
    | "/settings/notifications"
    | "/settings/vault"
    | "/settings/models"
    | "/settings/computer"
    | "/settings/approvals"
    | "/settings/activity";
  hash?: string;
  personalOrAdmin?: boolean;
};

const SIDEBAR_SETTINGS_ITEMS: readonly SidebarSettingsItem[] = [
  { id: "general", label: "General", icon: IconSettings, to: "/settings" },
  {
    id: "theme",
    label: "Theme",
    icon: IconPalette,
    to: "/settings",
    hash: "theme",
  },
  {
    id: "notifications",
    label: "Notifications",
    icon: IconBell,
    to: "/settings/notifications",
  },
  { id: "vault", label: VAULT.label, icon: VAULT.icon, to: "/settings/vault" },
  {
    id: "models",
    label: "AI & Models",
    icon: IconBrain,
    to: "/settings/models",
  },
  {
    id: "computer",
    label: primitive("computer").label,
    icon: primitive("computer").icon,
    to: "/settings/computer",
  },
  {
    id: "approvals",
    label: primitive("approvals").label,
    icon: primitive("approvals").icon,
    to: "/settings/approvals",
  },
  {
    id: "activity",
    label: "Activity & Audit",
    icon: primitive("activity").icon,
    to: "/settings/activity",
    personalOrAdmin: true,
  },
];

function isRouteMatch(pathname: string, to: string): boolean {
  return pathname === to || pathname.startsWith(`${to}/`);
}

/** A conversation with more than one Bot in it. Those get their own Groups section. */
export function isGroupChannel(channel: ChannelSummary): boolean {
  return channel.agentIds.length > 1;
}

/**
 * A Bot nobody has talked to yet. Same row as a conversation, so the roster reads as one list of
 * Bots; opening it goes to the Bot's own chat, which opens (or makes) its one conversation.
 */
function BotStartRow({
  agentId,
  name,
  active,
  canDeleteBot = false,
  emphasis,
  onOpen,
}: {
  agentId: string;
  name: string;
  active: boolean;
  canDeleteBot?: boolean;
  emphasis: MessageListEmphasis;
  onOpen: () => void;
}) {
  const navigate = useNavigate();
  const locallyBusy = useLocalChannelBusy(undefined, agentId);
  const [confirming, setConfirming] = useState(false);
  const link = (
    <Link
      aria-current={active ? "page" : undefined}
      className={cn(ROSTER_ROW_CLASS, active && ROSTER_ROW_SELECTED_CLASS)}
      onClick={onOpen}
      search={{ agent: agentId }}
      to="/bot"
    >
      <ChannelItemContent
        busy={locallyBusy}
        emphasis={emphasis}
        name={name}
        participantIds={[agentId]}
        preview={null}
      />
    </Link>
  );

  if (!canDeleteBot) {
    return link;
  }

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger>{link}</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem
            variant="destructive"
            onClick={() => setConfirming(true)}
          >
            <IconTrash />
            Delete Bot…
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <DeleteBotDialog
        agentId={agentId}
        leave={active ? () => navigate({ to: "/" }) : undefined}
        name={name}
        onOpenChange={setConfirming}
        open={confirming}
      />
    </>
  );
}

function SectionAccordion({
  title,
  open,
  onToggle,
  trailing,
  children,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  trailing?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-0.5 pr-1">
        <button
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-full px-2 py-1 text-left font-medium text-[11px] text-muted-foreground/75 leading-[15px] transition-colors duration-fast ease-out hover:text-foreground"
          onClick={onToggle}
          type="button"
        >
          <IconChevronRight
            className={cn(
              "size-3 shrink-0 transition-transform duration-fast ease-out",
              open ? "rotate-90" : "rotate-0",
            )}
            stroke={2}
          />
          <span className="min-w-0 truncate">{title}</span>
        </button>
        {trailing}
      </div>
      {open ? (
        <div className="mt-0.5 flex flex-col gap-0.5">{children}</div>
      ) : null}
    </div>
  );
}

/**
 * Elevated top-level navigation accordion (Capabilities, Settings) matching the visual weight of
 * Home, with a crisp monochrome icon, right-aligned rotating chevron, and a subtle vertical tree
 * guide on expanded child items.
 */
function NavAccordion({
  title,
  icon: IconComponent,
  open,
  onToggle,
  indicator,
  children,
}: {
  title: string;
  icon: Icon;
  open: boolean;
  onToggle: () => void;
  indicator?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col">
      <button
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left font-medium text-[13.5px] text-foreground/90 outline-none transition-[background-color,color,scale] duration-fast ease-out select-none hover:bg-surface-hover hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.985] active:bg-surface-pressed active:duration-instant motion-reduce:active:scale-100 max-md:min-h-[44px]"
        onClick={onToggle}
        type="button"
      >
        <IconComponent
          className="size-4 shrink-0 text-muted-foreground"
          stroke={1.75}
        />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {indicator}
        <IconChevronRight
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-fast ease-out",
            open ? "rotate-90" : "rotate-0",
          )}
          stroke={2}
        />
      </button>
      {open ? (
        <div className="mt-0.5 ml-[17px] flex flex-col gap-0.5 border-sidebar-border/60 border-l pl-2.5">
          {children}
        </div>
      ) : null}
    </div>
  );
}

export function AppSidebar({
  className,
  ...props
}: React.ComponentProps<typeof Sidebar>) {
  const emphasis = useMessageListEmphasis();
  const signOut = useSignOut();
  const signOutOffered = useSignOutOffered();
  // Where this deployment lists no organizations, the menu has none at all.
  const organizationChoices = useOrganizationChoices();
  const invitationsWaiting = useWaitingInvitationCount();
  const switchOrganization = useSwitchOrganization();
  const navigate = useNavigate();
  const channels = useInfiniteQuery(channelListQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const bgSessionsQuery = useBackgroundAgentSessions({
    refetchInterval: 20_000,
  });
  const bgSessions = bgSessionsQuery.data?.sessions ?? [];
  const hasActiveBgRuns = bgSessions.some((session) =>
    isActiveBackgroundSession(session),
  );
  const currentUser = useQuery(currentUserQueryOptions()).data;
  const deploymentCapabilities = useQuery(
    deploymentCapabilitiesQueryOptions(),
  ).data;
  const isAdmin = isOrganizationAdmin(currentUser?.role);
  const edition = deploymentCapabilities?.edition ?? "team";
  const recording = useLiveRecording();
  // One socket for the app, opened where the roster is kept live.
  useChannelEvents();
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchOverflowVisible, setSearchOverflowVisible] = useState(false);
  const [creatingBot, setCreatingBot] = useState(false);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const debouncedSearch = useDebounced(search, SEARCH_DEBOUNCE_MS);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const term = normalizeChannelSearch(search);
  const debouncedTerm = normalizeChannelSearch(debouncedSearch);
  const searching = term.length > 0;
  const searchable = isChannelSearchable(term);
  const { isHidden } = useHiddenChannels();
  const activeRouteInfo = useRouterState({
    select: (state) => {
      const searchObj = state.location.search as Record<string, unknown>;
      const searchAgent =
        typeof searchObj.agent === "string"
          ? searchObj.agent
          : typeof searchObj.agentId === "string"
            ? searchObj.agentId
            : undefined;
      return {
        pathname: state.location.pathname,
        searchAgent,
      };
    },
  });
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
  const botList = agents.data ?? [];
  /*
   * ONE ROW PER BOT. Each Bot's newest direct conversation stands for it; older duplicates and a
   * task's own conversation leave the roster (search still finds them). Groups are all kept.
   */
  const canonical = canonicalDirectChannels(channels.data ?? []);
  const allChannels = pinnedFirst(
    (channels.data ?? []).filter(
      (channel) =>
        channel.agentIds.length !== 1 ||
        canonical.get(channel.agentIds[0])?.id === channel.id,
    ),
  );
  const botById = new Map(botList.map((bot) => [bot.id, bot]));
  const botNames = new Map(botList.map((bot) => [bot.id, bot.name]));
  const visibleChannels = allChannels.filter(
    (channel) => !isHidden(channel.id),
  );
  const hiddenChannels = allChannels.filter((channel) => isHidden(channel.id));
  const pinnedChannels = visibleChannels.filter((channel) => channel.pinned);
  const pinnedIds = new Set(pinnedChannels.map((channel) => channel.id));

  const isExcludedFromBots = (channel: ChannelSummary | undefined) =>
    channel !== undefined &&
    (pinnedIds.has(channel.id) || isHidden(channel.id));
  const directBotEntries = botRoster(botList, [...canonical.values()]).filter(
    (entry) => !isExcludedFromBots(entry.channel),
  );
  const botlessChannels = visibleChannels.filter(
    (channel) => !pinnedIds.has(channel.id) && channel.agentIds.length === 0,
  );
  const groupChannels = visibleChannels.filter(
    (channel) => !pinnedIds.has(channel.id) && isGroupChannel(channel),
  );

  const animateOrder = (channels.data?.length ?? 0) <= MAX_ANIMATED_ROWS;
  const navigation = useNavigationItems();
  const { setOpenMobile } = useSidebar();
  // Opened with Cmd/Ctrl+K over the phone sidebar, the menu closes it before it navigates.
  useBeforeCommandNavigate(() => setOpenMobile(false));

  const openingBotId =
    activeRouteInfo.pathname === "/bot"
      ? activeRouteInfo.searchAgent
      : undefined;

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

  const primaryNavigation = navigation.filter(
    (item) => item.section === "primary",
  );
  const capabilityItems: readonly NavigationItem[] = primaryNavigation.filter(
    (item) => item.id !== "board",
  );
  const visibleSettingsItems = SIDEBAR_SETTINGS_ITEMS.filter(
    (item) => !item.personalOrAdmin || edition === "personal" || isAdmin,
  );
  const homeActive =
    activeRouteInfo.pathname === "/" ||
    isRouteMatch(activeRouteInfo.pathname, "/board");
  const capabilitiesRouteActive = capabilityItems.some((item) =>
    isRouteMatch(activeRouteInfo.pathname, item.to),
  );
  const [capabilitiesOpen, toggleCapabilities] = useCollapsibleNavSection(
    "capabilities",
    capabilitiesRouteActive,
  );
  // Settings renders its own SettingsSidebar on /settings*, so these rows are launch entries.
  const [settingsOpen, toggleSettings] = useCollapsibleNavSection(
    "settings",
    false,
  );
  const [pinnedOpen, togglePinned] = useCollapsibleNavSection(
    "pinned",
    false,
    true,
  );
  const [botsOpen, toggleBots] = useCollapsibleNavSection("bots", false, true);
  const [groupsOpen, toggleGroups] = useCollapsibleNavSection(
    "groups",
    false,
    true,
  );
  const [hiddenOpen, toggleHidden] = useCollapsibleNavSection(
    "hidden",
    false,
    false,
  );
  const searchVisible = searchOpen || searching;

  return (
    <Sidebar
      className={cn(
        "[&_[data-slot=sidebar-inner]]:bg-sidebar/[0.93] [&_[data-slot=sidebar-inner]]:backdrop-blur-xl",
        className,
      )}
      variant="sidebar"
      {...props}
    >
      <SidebarHeader className="gap-0 px-2 py-1.5">
        <SidebarMenu>
          <SidebarMenuItem className="flex h-9 flex-row items-center gap-1.5">
            {/* Compact top bar: quiet brand mark on the left, circular search & new actions on the right. */}
            <SidebarMenuButton
              className="h-8 font-semibold text-sm leading-tight tracking-[-0.02em]"
              render={(props) => (
                <Link {...appLinkOptions} {...props}>
                  <SupabotsMark className="size-[22px]! shrink-0" size={22} />
                  <BrandName>{appConfig.brand.productName}</BrandName>
                </Link>
              )}
            />
            <GlassIconButton
              aria-expanded={searchVisible}
              aria-label="Search conversations"
              className={searchVisible ? "text-foreground" : undefined}
              icon={
                searchVisible ? (
                  <IconX className="size-4" stroke={1.75} />
                ) : (
                  <IconSearch className="size-4" stroke={1.75} />
                )
              }
              onClick={toggleSearch}
            />
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <GlassIconButton
                    aria-label="New"
                    icon={<IconPlus className="size-4" stroke={1.75} />}
                    title="New"
                  />
                }
              />
              <DropdownMenuContent align="end" className="w-44" sideOffset={8}>
                <DropdownMenuGroup>
                  <DropdownMenuLabel>New</DropdownMenuLabel>
                  <DropdownMenuItem
                    className={userMenuItemClassName}
                    onClick={() => setCreatingBot(true)}
                  >
                    <IconPlus className="size-4 shrink-0" stroke={1.75} />
                    New Bot
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className={userMenuItemClassName}
                    onClick={() => setCreatingGroup(true)}
                  >
                    <IconUsers className="size-4 shrink-0" stroke={1.75} />
                    New Group
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
        {/*
         * Search lives in SidebarHeader (outside SidebarContent's scroll/layout group) so expanding
         * it shifts the entire clipped list down in lockstep with zero row overlap. Clip only while
         * height animates so the search capsule's focus ring and shadow render unclipped once open.
         */}
        <AnimatePresence initial={false}>
          {searchVisible ? (
            <motion.div
              animate={{ height: "auto", opacity: 1 }}
              className={
                searchOverflowVisible ? "overflow-visible" : "overflow-hidden"
              }
              exit={{ height: 0, opacity: 0 }}
              initial={{ height: 0, opacity: 0 }}
              onAnimationComplete={() => {
                if (searchVisible) {
                  setSearchOverflowVisible(true);
                }
              }}
              onAnimationStart={() => setSearchOverflowVisible(false)}
              transition={{ duration: 0.16, ease: EASE_OUT }}
            >
              <div className="px-0.5 pt-2 pb-3" ref={searchWrapRef}>
                <SearchField
                  aria-describedby={
                    searching ? "conversation-search-scope" : undefined
                  }
                  aria-label="Search conversations"
                  className="w-full"
                  clearLabel="Clear filter"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setSearchOpen(false);
                      changeSearch("");
                    }
                  }}
                  onValueChange={(value) => changeSearch(value)}
                  placeholder="Filter bots & chats…"
                  value={search}
                />
              </div>
              {searching ? (
                <p
                  id="conversation-search-scope"
                  className="px-2 pb-1 text-muted-foreground text-xs"
                >
                  {searchable ? SEARCH_SCOPE : SEARCH_HINT}
                </p>
              ) : null}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </SidebarHeader>
      <NewBotSheet
        onClose={() => setCreatingBot(false)}
        onCreated={(agentId) => {
          setCreatingBot(false);
          setOpenMobile(false);
          // A new Bot's one conversation, opened (and made) by its own chat.
          void navigate({ to: "/bot", search: { agent: agentId } });
        }}
        open={creatingBot}
      />
      <NewGroupDialog
        onCreated={() => setOpenMobile(false)}
        onOpenChange={setCreatingGroup}
        open={creatingGroup}
      />
      <SidebarContent
        /*
         * The list dissolves into the navigation under it instead of being cut by it. `contain`: the
         * roster bounces at its own ends and never drags the sheet or the page behind it.
         */
        className="overscroll-y-contain pt-1.5 [mask-image:linear-gradient(to_bottom,black_calc(100%-1.75rem),transparent)] pb-3"
        ref={scrollRoot}
      >
        <SidebarMenu>
          <SidebarGroup className="gap-2 py-0">
            {/* Keep Home (and BotsNavBadge's notification listeners) mounted while searching. */}
            <Link
              aria-current={homeActive ? "page" : undefined}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 font-medium text-[13.5px] text-foreground/80 outline-none transition-[background-color,color,scale] duration-fast ease-out select-none hover:bg-surface-hover hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.985] active:bg-surface-pressed active:duration-instant motion-reduce:active:scale-100 max-md:min-h-[44px]",
                homeActive && COMPACT_NAV_ACTIVE_CLASS,
                searching && "hidden",
              )}
              onClick={() => setOpenMobile(false)}
              to="/board"
            >
              <IconHome
                className={cn(
                  "size-4 shrink-0",
                  homeActive ? "text-foreground" : "text-muted-foreground",
                )}
                stroke={1.75}
              />
              <span className="min-w-0 flex-1 truncate">Home</span>
              <BotsNavBadge />
            </Link>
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
                {channels.isPending || agents.isPending ? (
                  /*
                   * The `Bots` section's header is drawn around the placeholder rows, so the rows
                   * that replace them land under a header that was already there, rather than the
                   * header arriving above them and pushing the list down.
                   */
                  <SectionAccordion
                    onToggle={toggleBots}
                    open={botsOpen}
                    title="Bots"
                  >
                    <ChannelRowSkeleton label="Loading Bots" />
                  </SectionAccordion>
                ) : (
                  <>
                    {pinnedChannels.length > 0 ? (
                      <SectionAccordion
                        onToggle={togglePinned}
                        open={pinnedOpen}
                        title="Pinned"
                      >
                        <AnimatePresence initial={false}>
                          {pinnedChannels.map((channel) => (
                            <ChannelRow
                              animateOrder={animateOrder}
                              botName={botNames.get(channel.agentIds[0])}
                              canDeleteBot={
                                botById.get(channel.agentIds[0])?.canManage ??
                                false
                              }
                              channel={channel}
                              emphasis={emphasis}
                              key={channel.id}
                            />
                          ))}
                        </AnimatePresence>
                      </SectionAccordion>
                    ) : null}

                    <SectionAccordion
                      onToggle={toggleBots}
                      open={botsOpen}
                      title="Bots"
                    >
                      {directBotEntries.length === 0 &&
                      botlessChannels.length === 0 ? (
                        <div className="px-2.5 py-2">
                          <p className="font-medium text-sm">
                            {botList.length === 0
                              ? "No Bots yet"
                              : "All Bots are pinned or hidden"}
                          </p>
                          <p className="mt-0.5 text-pretty text-muted-foreground text-xs leading-relaxed">
                            {botList.length === 0
                              ? "Create a Bot with + and it shows up here."
                              : "Unpin or unhide a Bot to see it here."}
                          </p>
                        </div>
                      ) : (
                        <AnimatePresence initial={false}>
                          {directBotEntries.map((entry) =>
                            entry.channel ? (
                              <ChannelRow
                                animateOrder={animateOrder}
                                botName={entry.name}
                                canDeleteBot={
                                  botById.get(entry.agentId)?.canManage ?? false
                                }
                                channel={entry.channel}
                                emphasis={emphasis}
                                key={`bot:${entry.agentId}`}
                              />
                            ) : (
                              <BotStartRow
                                active={openingBotId === entry.agentId}
                                agentId={entry.agentId}
                                canDeleteBot={
                                  botById.get(entry.agentId)?.canManage ?? false
                                }
                                emphasis={emphasis}
                                key={`bot:${entry.agentId}`}
                                name={entry.name}
                                onOpen={() => setOpenMobile(false)}
                              />
                            ),
                          )}
                          {botlessChannels.map((channel) => (
                            <ChannelRow
                              animateOrder={animateOrder}
                              channel={channel}
                              emphasis={emphasis}
                              key={channel.id}
                            />
                          ))}
                        </AnimatePresence>
                      )}
                    </SectionAccordion>

                    {groupChannels.length > 0 || botList.length >= 2 ? (
                      <SectionAccordion
                        onToggle={toggleGroups}
                        open={groupsOpen}
                        title="Groups"
                        trailing={
                          <Button
                            aria-label="New group"
                            className="rounded-full text-muted-foreground/70 hover:bg-surface-hover hover:text-foreground"
                            onClick={() => setCreatingGroup(true)}
                            size="icon-xs"
                            title="New group"
                            type="button"
                            variant="ghost"
                          >
                            <IconPlus className="size-3" stroke={2} />
                          </Button>
                        }
                      >
                        {groupChannels.length > 0 ? (
                          <AnimatePresence initial={false}>
                            {groupChannels.map((channel) => (
                              <ChannelRow
                                animateOrder={animateOrder}
                                channel={channel}
                                emphasis={emphasis}
                                key={channel.id}
                              />
                            ))}
                          </AnimatePresence>
                        ) : (
                          <button
                            className="mx-1 rounded-full px-1.5 py-1 text-left text-muted-foreground/70 text-xs transition-colors duration-fast ease-out hover:text-foreground"
                            onClick={() => setCreatingGroup(true)}
                            type="button"
                          >
                            No groups yet. Start one…
                          </button>
                        )}
                      </SectionAccordion>
                    ) : null}

                    {hiddenChannels.length > 0 ? (
                      <div className="pt-1">
                        <SectionAccordion
                          onToggle={toggleHidden}
                          open={hiddenOpen}
                          title="Hidden Bots"
                        >
                          {hiddenChannels.map((channel) => (
                            <ChannelRow
                              animateOrder={false}
                              botName={botNames.get(channel.agentIds[0])}
                              canDeleteBot={
                                botById.get(channel.agentIds[0])?.canManage ??
                                false
                              }
                              channel={channel}
                              emphasis={emphasis}
                              key={channel.id}
                            />
                          ))}
                        </SectionAccordion>
                      </div>
                    ) : null}
                  </>
                )}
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
      <SidebarBackgroundActivityPillView
        onNavigate={() => setOpenMobile(false)}
        sessions={bgSessions}
      />
      <nav
        aria-label="Workspace navigation"
        className="flex max-h-[45%] shrink-0 flex-col gap-0.5 overflow-y-auto overscroll-y-contain border-sidebar-border/45 border-t px-2 py-2"
      >
        <NavAccordion
          icon={IconLayoutGrid}
          indicator={
            !capabilitiesOpen && recording ? (
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full bg-destructive"
              />
            ) : !capabilitiesOpen && hasActiveBgRuns ? (
              <BgStatusDot pulse tone="accent" />
            ) : undefined
          }
          onToggle={toggleCapabilities}
          open={capabilitiesOpen}
          title="Capabilities"
        >
          {capabilityItems.map((item) => {
            const active = isRouteMatch(activeRouteInfo.pathname, item.to);
            return (
              <Link
                aria-current={active ? "page" : undefined}
                className={cn(
                  COMPACT_NAV_ROW_CLASS,
                  active && COMPACT_NAV_ACTIVE_CLASS,
                )}
                key={item.id}
                onClick={() => setOpenMobile(false)}
                to={item.to}
              >
                <item.icon
                  className={cn(
                    "size-4 shrink-0",
                    active ? "text-foreground" : "text-muted-foreground",
                  )}
                  stroke={1.75}
                />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.id === "background-agents" && hasActiveBgRuns ? (
                  <span className="ml-auto flex shrink-0 items-center">
                    <BgStatusDot pulse tone="accent" />
                  </span>
                ) : null}
                {item.id === "skills" && recording ? (
                  <span className="ml-auto flex shrink-0 items-center">
                    <RecordingDot {...recording} />
                  </span>
                ) : null}
              </Link>
            );
          })}
        </NavAccordion>
        <NavAccordion
          icon={IconSettings}
          onToggle={toggleSettings}
          open={settingsOpen}
          title="Settings"
        >
          {visibleSettingsItems.map((item) => (
            <Link
              className={COMPACT_NAV_ROW_CLASS}
              hash={item.hash}
              key={item.id}
              onClick={() => setOpenMobile(false)}
              to={item.to}
            >
              <item.icon
                className="size-4 shrink-0 text-muted-foreground"
                stroke={1.75}
              />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
            </Link>
          ))}
        </NavAccordion>
      </nav>
      <SidebarFooter className="border-sidebar-border/45 border-t px-2 py-2">
        <SidebarMenu>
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
                {isAdmin ? (
                  <>
                    <DropdownMenuGroup>
                      <DropdownMenuLabel className="px-2">
                        Workspace
                      </DropdownMenuLabel>
                      <DropdownMenuItem
                        className={userMenuItemClassName}
                        nativeButton={false}
                        onClick={() => setOpenMobile(false)}
                        render={<Link to="/settings/people" />}
                      >
                        <IconUsers className="size-4 shrink-0" stroke={1.75} />
                        People
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className={userMenuItemClassName}
                        nativeButton={false}
                        onClick={() => setOpenMobile(false)}
                        render={<Link to="/settings/boundaries" />}
                      >
                        <IconShieldCheck
                          className="size-4 shrink-0"
                          stroke={1.75}
                        />
                        Boundaries &amp; Permissions
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className={userMenuItemClassName}
                        nativeButton={false}
                        onClick={() => setOpenMobile(false)}
                        render={<Link to="/settings/sso" />}
                      >
                        <IconBuildingBank
                          className="size-4 shrink-0"
                          stroke={1.75}
                        />
                        Identity Providers
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                    {signOutOffered ? <DropdownMenuSeparator /> : null}
                  </>
                ) : null}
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
