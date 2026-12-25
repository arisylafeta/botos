import {
  type Icon,
  IconBell,
  IconBrain,
  IconBuildingBank,
  IconCheck,
  IconChevronRight,
  IconFilter,
  IconFolder,
  IconHome,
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
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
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
import {
  botItemKey,
  SIDEBAR_ITEM_MIME,
  type SidebarFilter,
  type SidebarSection,
  useSidebarSections,
} from "@/lib/settings/sidebar-sections";
import { cn } from "@/lib/utils";
import { BotsNavBadge } from "../bot-profile/attention";
import { RecordingDot, useLiveRecording } from "../browser/browser-nav-item";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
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
 * Starts dragging a sidebar row: carries its section key under our own MIME type, so only the
 * sidebar's sections take the drop, and shows the whole row under the pointer.
 */
function startRowDrag(
  event: React.DragEvent<HTMLElement>,
  itemKey: string,
): void {
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData(SIDEBAR_ITEM_MIME, itemKey);
  event.dataTransfer.setData("text/plain", itemKey);
  const rect = event.currentTarget.getBoundingClientRect();
  event.dataTransfer.setDragImage(
    event.currentTarget,
    event.clientX - rect.left,
    event.clientY - rect.top,
  );
}

/** Whether a drag carries a sidebar row, as opposed to a file, a link or text from elsewhere. */
function isSidebarItemDrag(event: React.DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes(SIDEBAR_ITEM_MIME);
}

/**
 * The hover folder on a roster row: file it in a custom section or take it out of one. The label
 * sits in a `DropdownMenuGroup`, because Base UI's `Menu.GroupLabel` throws (error #31) outside one.
 */
export function ChannelSectionMenu({
  itemKey,
  currentSectionId,
  sections,
  onAssign,
  unfileLabel = "Move to Bots",
}: {
  itemKey: string;
  currentSectionId: string | null;
  sections: SidebarSection[];
  onAssign: (itemKey: string, sectionId: string | null) => void;
  /** What taking the row out of its section is called: where it goes back to. */
  unfileLabel?: string;
}) {
  if (sections.length === 0) {
    return null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label="Move to section"
            className="absolute top-1/2 right-1.5 z-10 -translate-y-1/2 rounded-full bg-sidebar/90 text-muted-foreground opacity-0 shadow-xs backdrop-blur-sm transition-opacity duration-fast hover:bg-surface-hover hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100 data-[popup-open]:opacity-100"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <IconFolder className="size-3.5" stroke={1.75} />
          </Button>
        }
      />
      <DropdownMenuContent
        align="end"
        className="w-44"
        side="right"
        sideOffset={6}
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>Move to section</DropdownMenuLabel>
          {sections.map((section) => {
            const isCurrent = currentSectionId === section.id;
            return (
              <DropdownMenuItem
                key={section.id}
                onClick={() => onAssign(itemKey, isCurrent ? null : section.id)}
              >
                <span className="min-w-0 flex-1 truncate">{section.name}</span>
                {isCurrent ? (
                  <IconCheck className="size-3.5 shrink-0" stroke={2} />
                ) : null}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuGroup>
        {currentSectionId !== null ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => onAssign(itemKey, null)}>
                {unfileLabel}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** How a roster row is filed: its section key, where it is now, and how to move it. */
type RowFiling = {
  itemKey: string;
  currentSectionId: string | null;
  sections: SidebarSection[];
  onAssign: (itemKey: string, sectionId: string | null) => void;
  unfileLabel: string;
};

/**
 * The draggable shell every fileable roster row sits in, with the hover folder over it. Without
 * `filing` it is a plain wrapper: search results, Pinned and Hidden rows are not moved by hand.
 */
function FileableRow({
  filing,
  children,
}: {
  filing?: RowFiling;
  children: React.ReactNode;
}) {
  const [dragging, setDragging] = useState(false);
  if (!filing) {
    return <div className="group/row relative">{children}</div>;
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dragging is a pointer shortcut; the folder menu is the keyboard path.
    <div
      className={cn(
        "group/row relative cursor-grab transition-opacity duration-fast ease-out active:cursor-grabbing",
        dragging && "opacity-50",
      )}
      draggable
      onDragEnd={() => setDragging(false)}
      onDragStart={(event) => {
        startRowDrag(event, filing.itemKey);
        setDragging(true);
      }}
    >
      {children}
      <ChannelSectionMenu
        currentSectionId={filing.currentSectionId}
        itemKey={filing.itemKey}
        onAssign={filing.onAssign}
        sections={filing.sections}
        unfileLabel={filing.unfileLabel}
      />
    </div>
  );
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
  filing,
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
  filing?: RowFiling;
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
      <FileableRow filing={filing}>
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
      </FileableRow>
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

function readAccordionStoredOpen(key: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return (
      window.localStorage.getItem(`${ACCORDION_STORAGE_PREFIX}${key}`) ===
      "open"
    );
  } catch {
    return false;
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
 * Collapsible sidebar navigation section (Capabilities, Settings): collapsed by default,
 * auto-expands whenever the current route lives inside it, and persists manual toggles in
 * localStorage.
 */
function useCollapsibleNavSection(
  key: string,
  routeMatches: boolean,
): [boolean, () => void] {
  const [open, setOpen] = useState<boolean>(
    () => routeMatches || readAccordionStoredOpen(key),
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
  "flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-[13px] text-foreground/80 outline-none transition-[background-color,color,scale] duration-fast ease-out select-none hover:bg-surface-hover hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.985] active:bg-surface-pressed active:duration-instant motion-reduce:active:scale-100 max-md:min-h-[40px]";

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

function isSettingsItemActive(
  item: SidebarSettingsItem,
  pathname: string,
  hash: string,
): boolean {
  const normalizedHash = hash.replace(/^#/, "");
  if (item.id === "theme") {
    return pathname === "/settings" && normalizedHash === "theme";
  }
  if (item.id === "general") {
    return pathname === "/settings" && normalizedHash !== "theme";
  }
  return isRouteMatch(pathname, item.to);
}

/** A conversation with more than one Bot in it. Those get their own Groups section. */
export function isGroupChannel(channel: ChannelSummary): boolean {
  return channel.agentIds.length > 1;
}

/**
 * The header's Filter button: which part of the roster the sidebar shows. One choice at a time,
 * remembered across reloads; anything but "All sections" puts a small dot on the button, so a
 * narrowed roster never reads as missing conversations.
 */
function SidebarFilterMenu({
  filter,
  sections,
  onFilterChange,
  onNewSection,
}: {
  filter: SidebarFilter;
  sections: SidebarSection[];
  onFilterChange: (filter: SidebarFilter) => void;
  onNewSection: () => void;
}) {
  const filtered = filter !== "all";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={
              filtered ? "Filter sections (filtered)" : "Filter sections"
            }
            className={cn(
              "relative rounded-full text-muted-foreground/70 hover:bg-surface-hover hover:text-foreground",
              filtered && "text-foreground",
            )}
            size="icon-xs"
            title="Filter sections"
            type="button"
            variant="ghost"
          >
            <IconFilter className="size-3" stroke={2} />
            {filtered ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0.5 right-0.5 size-1.5 rounded-full bg-[var(--ring)]"
              />
            ) : null}
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-48" sideOffset={8}>
        <DropdownMenuRadioGroup
          onValueChange={(value) => onFilterChange(value as SidebarFilter)}
          value={filter}
        >
          <DropdownMenuRadioItem closeOnClick value="all">
            All sections
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          <DropdownMenuRadioItem closeOnClick value="direct">
            Bots
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem closeOnClick value="groups">
            Groups
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem closeOnClick value="pinned">
            Pinned
          </DropdownMenuRadioItem>
          {sections.map((section) => (
            <DropdownMenuRadioItem
              closeOnClick
              key={section.id}
              value={`section:${section.id}`}
            >
              <span className="min-w-0 flex-1 truncate">{section.name}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onNewSection}>
          <IconPlus stroke={1.75} />
          New section…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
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
  filing,
  onOpen,
}: {
  agentId: string;
  name: string;
  active: boolean;
  canDeleteBot?: boolean;
  emphasis: MessageListEmphasis;
  filing?: RowFiling;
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
    return <FileableRow filing={filing}>{link}</FileableRow>;
  }

  return (
    <FileableRow filing={filing}>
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
    </FileableRow>
  );
}

function SectionAccordion({
  title,
  open,
  onToggle,
  onDelete,
  onDropItem,
  trailing,
  children,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  onDelete?: () => void;
  /** Makes the whole section a drop target for a dragged roster row, by its section key. */
  onDropItem?: (itemKey: string) => void;
  trailing?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [dropTarget, setDropTarget] = useState(false);
  const dropProps: React.HTMLAttributes<HTMLDivElement> = onDropItem
    ? {
        onDragOver: (event) => {
          if (!isSidebarItemDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          if (!dropTarget) setDropTarget(true);
        },
        onDragLeave: (event) => {
          // Moving between this section's own rows is not leaving it.
          if (event.currentTarget.contains(event.relatedTarget as Node | null))
            return;
          setDropTarget(false);
        },
        onDrop: (event) => {
          setDropTarget(false);
          const itemKey = event.dataTransfer.getData(SIDEBAR_ITEM_MIME);
          if (!itemKey) return;
          event.preventDefault();
          onDropItem(itemKey);
        },
      }
    : {};
  return (
    <div
      className={cn(
        "group/section flex flex-col rounded-[12px] ring-1 ring-transparent transition-[background-color,box-shadow] duration-fast ease-out",
        dropTarget && "bg-primary/[0.06] ring-primary/35",
      )}
      {...dropProps}
    >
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
        {onDelete ? (
          <Button
            aria-label={`Delete ${title} section`}
            className="rounded-full text-muted-foreground/70 opacity-0 transition-opacity duration-fast hover:bg-surface-hover hover:text-foreground focus-visible:opacity-100 group-hover/section:opacity-100"
            onClick={onDelete}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <IconX className="size-3" stroke={2} />
          </Button>
        ) : null}
        {trailing}
      </div>
      {open ? (
        <div className="mt-0.5 flex flex-col gap-0.5">{children}</div>
      ) : null}
    </div>
  );
}

/**
 * One fileable row of the roster: a Bot (with its conversation once it has one), a group, or a
 * conversation whose Bots have all left. `key` is what a custom section stores for it.
 */
export type RosterItem =
  | {
      kind: "bot";
      key: string;
      agentId: string;
      name: string;
      channel?: ChannelSummary;
    }
  | { kind: "group" | "botless"; key: string; channel: ChannelSummary };

/**
 * Which custom section each roster item is filed in, if any. A Bot is filed under `bot:<agentId>`;
 * one filed by its conversation id (before Bots had their own key) still counts.
 */
export function sectionOfItem(
  item: RosterItem,
  itemSection: ReadonlyMap<string, string>,
): string | undefined {
  const own = itemSection.get(item.key);
  if (own !== undefined || item.kind !== "bot" || !item.channel) return own;
  return itemSection.get(item.channel.id);
}

/** Other keys an item may be filed under, cleared whenever it is moved. */
export function aliasesOfItem(item: RosterItem | undefined): string[] {
  return item?.kind === "bot" && item.channel ? [item.channel.id] : [];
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
  const [creatingSection, setCreatingSection] = useState(false);
  const [newSectionName, setNewSectionName] = useState("");
  const newSectionInputRef = useRef<HTMLInputElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const debouncedSearch = useDebounced(search, SEARCH_DEBOUNCE_MS);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const term = normalizeChannelSearch(search);
  const debouncedTerm = normalizeChannelSearch(debouncedSearch);
  const searching = term.length > 0;
  const searchable = isChannelSearchable(term);
  const { isHidden } = useHiddenChannels();
  const {
    sections,
    collapsed,
    createSection,
    deleteSection,
    toggleSectionCollapsed,
    expandSection,
    assignChannelToSection,
    filter,
    setFilter,
  } = useSidebarSections();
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
        hash: state.location.hash,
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

  /*
   * EVERY FILEABLE ROW, ONCE. Bots (talked to or not), groups, and conversations with no Bot left.
   * A row that is pinned or hidden is listed there instead and is not fileable while it is.
   */
  const unfiledOut = (channel: ChannelSummary | undefined) =>
    channel !== undefined &&
    (pinnedIds.has(channel.id) || isHidden(channel.id));
  const botItems: RosterItem[] = botRoster(botList, [...canonical.values()])
    .filter((entry) => !unfiledOut(entry.channel))
    .map((entry) => ({
      kind: "bot",
      key: botItemKey(entry.agentId),
      agentId: entry.agentId,
      name: entry.name,
      ...(entry.channel ? { channel: entry.channel } : {}),
    }));
  const otherItems: RosterItem[] = visibleChannels
    .filter((channel) => !pinnedIds.has(channel.id))
    .flatMap((channel): RosterItem[] =>
      isGroupChannel(channel)
        ? [{ kind: "group", key: channel.id, channel }]
        : channel.agentIds.length === 0
          ? [{ kind: "botless", key: channel.id, channel }]
          : [],
    );
  const rosterItems = [...botItems, ...otherItems];
  const rosterByKey = new Map(rosterItems.map((item) => [item.key, item]));
  const itemSection = new Map<string, string>();
  for (const section of sections) {
    for (const key of section.channelIds) {
      itemSection.set(key, section.id);
    }
  }
  const filedIn = new Map(
    rosterItems.map((item) => [item.key, sectionOfItem(item, itemSection)]),
  );
  const customSectionRows = sections.map((section) => ({
    section,
    items: rosterItems.filter((item) => filedIn.get(item.key) === section.id),
  }));
  const unfiledBotItems = rosterItems.filter(
    (item) => item.kind !== "group" && filedIn.get(item.key) === undefined,
  );
  const unfiledGroupItems = rosterItems.filter(
    (item) => item.kind === "group" && filedIn.get(item.key) === undefined,
  );
  /** Files a row (or takes it out of its section), clearing any older key it was filed under. */
  const fileItem = (itemKey: string, sectionId: string | null) =>
    assignChannelToSection(
      itemKey,
      sectionId,
      aliasesOfItem(rosterByKey.get(itemKey)),
    );
  const dropIntoSection = (sectionId: string) => (itemKey: string) => {
    if (!rosterByKey.has(itemKey)) return;
    fileItem(itemKey, sectionId);
    expandSection(sectionId);
  };
  /** Dropped on Bots or Groups: out of its section, back to where its kind is listed. */
  const dropUnfile = (itemKey: string) => {
    if (!rosterByKey.has(itemKey)) return;
    fileItem(itemKey, null);
  };
  // Each section shows under "All sections" or its own filter, and nowhere else.
  const shows = (view: SidebarFilter) => filter === "all" || filter === view;

  const animateOrder = (channels.data?.length ?? 0) <= MAX_ANIMATED_ROWS;
  const navigation = useNavigationItems();
  const { setOpenMobile } = useSidebar();
  // Opened with Cmd/Ctrl+K over the phone sidebar, the menu closes it before it navigates.
  useBeforeCommandNavigate(() => setOpenMobile(false));

  const openingBotId =
    activeRouteInfo.pathname === "/bot"
      ? activeRouteInfo.searchAgent
      : undefined;

  const renderItem = (item: RosterItem, sectionId: string | null) => {
    const filing: RowFiling = {
      itemKey: item.key,
      currentSectionId: sectionId,
      sections,
      onAssign: fileItem,
      unfileLabel:
        item.kind === "group" ? "Remove from section" : "Move to Bots",
    };
    if (item.kind === "bot" && !item.channel) {
      return (
        <BotStartRow
          active={openingBotId === item.agentId}
          agentId={item.agentId}
          canDeleteBot={botById.get(item.agentId)?.canManage ?? false}
          emphasis={emphasis}
          filing={filing}
          key={item.key}
          name={item.name}
          onOpen={() => setOpenMobile(false)}
        />
      );
    }
    const channel = item.channel as ChannelSummary;
    return (
      <ChannelRow
        animateOrder={animateOrder}
        botName={
          item.kind === "bot" ? item.name : botNames.get(channel.agentIds[0])
        }
        canDeleteBot={botById.get(channel.agentIds[0])?.canManage ?? false}
        channel={channel}
        emphasis={emphasis}
        filing={filing}
        key={item.key}
      />
    );
  };

  const openNewSectionInput = () => {
    // A filtered roster hides the "All" section the new name appears above.
    setFilter("all");
    setCreatingSection(true);
    requestAnimationFrame(() => newSectionInputRef.current?.focus());
  };

  const submitNewSection = () => {
    const trimmed = newSectionName.trim();
    if (trimmed) {
      createSection(trimmed);
    }
    setNewSectionName("");
    setCreatingSection(false);
  };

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
  const settingsRouteActive = activeRouteInfo.pathname.startsWith("/settings");
  const [capabilitiesOpen, toggleCapabilities] = useCollapsibleNavSection(
    "capabilities",
    capabilitiesRouteActive,
  );
  const [settingsOpen, toggleSettings] = useCollapsibleNavSection(
    "settings",
    settingsRouteActive,
  );
  const searchVisible = searchOpen || searching;
  const pinnedOpen = !(collapsed.pinned ?? false);
  const chatsOpen = !(collapsed.chats ?? false);
  const groupsOpen = !(collapsed.groups ?? false);
  const hiddenOpen = !(collapsed.hidden ?? true);
  /** The `All` header's filter and new-section controls, the same while its rows load and after. */
  const allSectionTrailing = (
    <div className="flex items-center gap-1">
      <SidebarFilterMenu
        filter={filter}
        onFilterChange={setFilter}
        onNewSection={openNewSectionInput}
        sections={sections}
      />
      <Button
        aria-label="New section"
        className="rounded-full text-muted-foreground/70 hover:bg-surface-hover hover:text-foreground"
        onClick={openNewSectionInput}
        size="icon-xs"
        title="New section"
        type="button"
        variant="ghost"
      >
        <IconPlus className="size-3" stroke={2} />
      </Button>
    </div>
  );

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
                <Link
                  aria-current={homeActive ? "page" : undefined}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 font-medium text-[13.5px] text-foreground/80 outline-none transition-[background-color,color,scale] duration-fast ease-out select-none hover:bg-surface-hover hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.985] active:bg-surface-pressed active:duration-instant motion-reduce:active:scale-100 max-md:min-h-[44px]",
                    homeActive && COMPACT_NAV_ACTIVE_CLASS,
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
                {/*
                 * TWO DIFFERENT NOTHINGS, AND SAYING THE WRONG ONE IS ALARMING. A roster nobody
                 * has used yet needs telling how to start; a search that matches nothing says so
                 * and quotes it back (see SearchResults). Told "you don't have channels yet" while
                 * holding a typo, a person reads their conversations as gone.
                 */}
                {channels.isPending || agents.isPending ? (
                  /*
                   * The `All` section's header is drawn around the placeholder rows, so the rows
                   * that replace them land under a header that was already there, rather than the
                   * header arriving above them and pushing the list down.
                   */
                  shows("direct") ? (
                    <SectionAccordion
                      onToggle={() => toggleSectionCollapsed("chats")}
                      open={chatsOpen}
                      title="Bots"
                      trailing={allSectionTrailing}
                    >
                      <ChannelRowSkeleton label="Loading Bots" />
                    </SectionAccordion>
                  ) : (
                    <ChannelRowSkeleton />
                  )
                ) : (
                  <>
                    {shows("pinned") &&
                    (pinnedChannels.length > 0 || filter === "pinned") ? (
                      <SectionAccordion
                        onToggle={() => toggleSectionCollapsed("pinned")}
                        open={pinnedOpen}
                        title="Pinned"
                        trailing={
                          filter === "pinned" ? (
                            <SidebarFilterMenu
                              filter={filter}
                              onFilterChange={setFilter}
                              onNewSection={openNewSectionInput}
                              sections={sections}
                            />
                          ) : undefined
                        }
                      >
                        {pinnedChannels.length > 0 ? (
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
                        ) : (
                          <p className="px-2.5 py-1 text-muted-foreground/70 text-xs">
                            Pin a chat to keep it here
                          </p>
                        )}
                      </SectionAccordion>
                    ) : null}

                    {customSectionRows.map(({ section, items }) => {
                      if (!shows(`section:${section.id}`)) {
                        return null;
                      }
                      const isOpen = !(collapsed[section.id] ?? false);
                      return (
                        <SectionAccordion
                          key={section.id}
                          onDelete={() => deleteSection(section.id)}
                          onDropItem={dropIntoSection(section.id)}
                          onToggle={() => toggleSectionCollapsed(section.id)}
                          open={isOpen}
                          title={section.name}
                          trailing={
                            filter === `section:${section.id}` ? (
                              <SidebarFilterMenu
                                filter={filter}
                                onFilterChange={setFilter}
                                onNewSection={openNewSectionInput}
                                sections={sections}
                              />
                            ) : undefined
                          }
                        >
                          {items.length > 0 ? (
                            <AnimatePresence initial={false}>
                              {items.map((item) =>
                                renderItem(item, section.id),
                              )}
                            </AnimatePresence>
                          ) : (
                            <p className="px-2.5 py-1 text-muted-foreground/70 text-xs">
                              Drag a Bot or group here
                            </p>
                          )}
                        </SectionAccordion>
                      );
                    })}

                    {creatingSection ? (
                      <form
                        className="flex items-center gap-1 px-1.5 py-0.5"
                        onSubmit={(event) => {
                          event.preventDefault();
                          submitNewSection();
                        }}
                      >
                        <Input
                          aria-label="New section name"
                          className="h-7 min-w-0 flex-1 rounded-lg px-2 text-xs md:h-7 md:text-xs"
                          onBlur={submitNewSection}
                          onChange={(event) =>
                            setNewSectionName(event.target.value)
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              setNewSectionName("");
                              setCreatingSection(false);
                            }
                          }}
                          placeholder="Section name…"
                          ref={newSectionInputRef}
                          type="text"
                          value={newSectionName}
                        />
                      </form>
                    ) : null}

                    {shows("direct") ? (
                      <SectionAccordion
                        onDropItem={dropUnfile}
                        onToggle={() => toggleSectionCollapsed("chats")}
                        open={chatsOpen}
                        title="Bots"
                        trailing={allSectionTrailing}
                      >
                        {unfiledBotItems.length === 0 ? (
                          <div className="px-2.5 py-2">
                            <p className="font-medium text-sm">
                              {botList.length === 0
                                ? "No Bots yet"
                                : "All Bots are filed elsewhere"}
                            </p>
                            <p className="mt-0.5 text-pretty text-muted-foreground text-xs leading-relaxed">
                              {botList.length === 0
                                ? "Create a Bot with + and it shows up here."
                                : "Every Bot is pinned, in a section or hidden. Drag one here to bring it back."}
                            </p>
                          </div>
                        ) : (
                          <AnimatePresence initial={false}>
                            {unfiledBotItems.map((item) =>
                              renderItem(item, null),
                            )}
                          </AnimatePresence>
                        )}
                      </SectionAccordion>
                    ) : null}

                    {shows("groups") &&
                    (unfiledGroupItems.length > 0 ||
                      filter === "groups" ||
                      botList.length >= 2) ? (
                      <SectionAccordion
                        onDropItem={dropUnfile}
                        onToggle={() => toggleSectionCollapsed("groups")}
                        open={groupsOpen}
                        title="Groups"
                        trailing={
                          <div className="flex items-center gap-1">
                            {filter === "groups" ? (
                              <SidebarFilterMenu
                                filter={filter}
                                onFilterChange={setFilter}
                                onNewSection={openNewSectionInput}
                                sections={sections}
                              />
                            ) : null}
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
                          </div>
                        }
                      >
                        {unfiledGroupItems.length > 0 ? (
                          <AnimatePresence initial={false}>
                            {unfiledGroupItems.map((item) =>
                              renderItem(item, null),
                            )}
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

                    {filter === "all" && hiddenChannels.length > 0 ? (
                      <div className="pt-1">
                        <SectionAccordion
                          onToggle={() => toggleSectionCollapsed("hidden")}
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
                <div className="mt-2 flex flex-col gap-1 border-sidebar-border/45 border-t pt-2">
                  <SectionAccordion
                    onToggle={toggleCapabilities}
                    open={capabilitiesOpen}
                    title="Capabilities"
                    trailing={
                      !capabilitiesOpen && recording ? (
                        <span
                          aria-hidden="true"
                          className="mr-1 size-2 rounded-full bg-destructive"
                        />
                      ) : undefined
                    }
                  >
                    {capabilityItems.map((item) => {
                      const active = isRouteMatch(
                        activeRouteInfo.pathname,
                        item.to,
                      );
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
                              active
                                ? "text-foreground"
                                : "text-muted-foreground",
                            )}
                            stroke={1.75}
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {item.label}
                          </span>
                          {item.id === "skills" && recording ? (
                            <span className="ml-auto flex shrink-0 items-center">
                              <RecordingDot {...recording} />
                            </span>
                          ) : null}
                        </Link>
                      );
                    })}
                  </SectionAccordion>
                  <SectionAccordion
                    onToggle={toggleSettings}
                    open={settingsOpen}
                    title="Settings"
                  >
                    {visibleSettingsItems.map((item) => {
                      const active = isSettingsItemActive(
                        item,
                        activeRouteInfo.pathname,
                        activeRouteInfo.hash,
                      );
                      return (
                        <Link
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            COMPACT_NAV_ROW_CLASS,
                            active && COMPACT_NAV_ACTIVE_CLASS,
                          )}
                          hash={item.hash}
                          key={item.id}
                          onClick={() => setOpenMobile(false)}
                          to={item.to}
                        >
                          <item.icon
                            className={cn(
                              "size-4 shrink-0",
                              active
                                ? "text-foreground"
                                : "text-muted-foreground",
                            )}
                            stroke={1.75}
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {item.label}
                          </span>
                        </Link>
                      );
                    })}
                  </SectionAccordion>
                </div>
              </>
            )}
          </SidebarGroup>
        </SidebarMenu>
      </SidebarContent>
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
