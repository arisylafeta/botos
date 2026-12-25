import {
  type Icon,
  IconArrowsMaximize,
  IconArrowsMinimize,
  IconChevronDown,
  IconHome,
  IconLock,
  IconPin,
  IconPinnedOff,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconTerminal2,
  IconUsers,
  IconWorld,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { IconWaveform } from "@/components/icons/waveform";
import { ShimmerBar } from "@/components/liquid";
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover";
import { toast } from "@/components/ui/toast";
import {
  type ArtifactSummary,
  type ArtifactSyncMetadata,
  type ArtifactVisibility,
  artifactDetailQueryOptions,
  artifactKeys,
  pinArtifact,
  unpinArtifact,
  updateArtifactMetadata,
  workspaceArtifactsQueryOptions,
} from "@/lib/artifacts";
import { artifactKindLabel } from "@/lib/artifacts/kind-label";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { ArtifactLinkProvider } from "@/lib/markdown";
import { primitive } from "@/lib/primitives";
import { cn } from "@/lib/utils";
import { ArtifactIcon } from "./artifact-icon";
import { ArtifactWidgetFrame } from "./artifact-widget-frame";
import { ArtifactRendererHost } from "./renderers/artifact-renderer-host";
import type { SendToChannelFn } from "./widget-bridge";

/** Shared detail-pane sizing constants for the Computer view and unified Artifact Pane. */
export const SCREEN_PANEL_WIDTH = 360;
export const ARTIFACT_PANEL_DEFAULT_WIDTH = 520;
export const ARTIFACT_PANEL_MIN_WIDTH = 380;
export const ARTIFACT_PANEL_MAX_WIDTH = 820;
export const ARTIFACT_PANEL_WIDTH_STORAGE_KEY = "supabots.artifactPane.width";

/** Maximum number of recently visited artifact tabs kept mounted per channel. */
export const MAX_KEPT_ALIVE_ARTIFACTS = 6;

/** Touch hold duration (ms) to open the tab inspector popover on mobile/touch devices. */
export const TAB_LONG_PRESS_MS = 450;
const TAB_LONG_PRESS_MOVE_PX = 8;

const TAB_INSPECT_HINT =
  "Double-click or right-click for version, sharing & refresh";

export type ArtifactPaneActiveTab =
  | { kind: "launcher" }
  | { kind: "browser" }
  | { kind: "terminal" }
  | { kind: "artifact"; artifactId: string };

export type ArtifactPaneProps = {
  channelId: string;
  channelName?: string;
  agentId?: string;
  pinnedArtifacts: readonly ArtifactSummary[];
  activeTab: ArtifactPaneActiveTab;
  onSelectBrowser: () => void;
  onSelectTerminal: () => void;
  onSelectArtifact: (artifactId: string) => void;
  onSelectLauncher?: () => void;
  onClose: () => void;
  maximized?: boolean;
  onToggleMaximize?: () => void;
  sendToChannel?: SendToChannelFn;
};

type ComputerTabKind = "browser" | "terminal";

const QUIET_ICON_BUTTON_CLASS =
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:opacity-40";

const POPOVER_ROW_CLASS =
  "flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[13px] font-normal text-foreground outline-none transition-colors hover:bg-foreground/[0.07] active:bg-foreground/[0.10] focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:opacity-50";

const LAUNCHER_QUICK_ACTION_CLASS =
  "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-medium text-[13px] text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:min-h-11 motion-reduce:transition-none";

const LAUNCHER_SECTION_BAR_CLASS =
  "flex w-full cursor-pointer items-center gap-1.5 rounded-lg bg-foreground/[0.04] px-2.5 py-1.5 font-medium text-[12px] text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:min-h-11 motion-reduce:transition-none";

const LAUNCHER_LIST_ROW_CLASS =
  "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left outline-none transition-colors hover:bg-foreground/[0.05] active:bg-foreground/[0.08] focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) max-md:min-h-[44px] motion-reduce:transition-none";

type LauncherDestination = {
  id: "routines" | "skills" | "connections" | "memory" | "voice-chats";
  label: string;
  to: "/routines" | "/skills" | "/connections" | "/memory" | "/voice-chats";
  icon: Icon;
};

const LAUNCHER_MORE_ITEMS: readonly LauncherDestination[] = [
  {
    id: "routines",
    label: primitive("routines").label,
    to: "/routines",
    icon: primitive("routines").icon,
  },
  {
    id: "skills",
    label: primitive("skills").label,
    to: "/skills",
    icon: primitive("skills").icon,
  },
  {
    id: "connections",
    label: "Connections",
    to: "/connections",
    icon: primitive("apps").icon,
  },
  {
    id: "memory",
    label: primitive("memory").label,
    to: "/memory",
    icon: primitive("memory").icon,
  },
  {
    id: "voice-chats",
    label: "Voice chats",
    to: "/voice-chats",
    icon: IconWaveform,
  },
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function mergeAvailableArtifacts(
  availableArtifacts: readonly ArtifactSummary[] | undefined,
  tabs: readonly ArtifactSummary[],
): ArtifactSummary[] {
  const seen = new Set<string>();
  const list: ArtifactSummary[] = [];
  for (const item of availableArtifacts ?? tabs) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    list.push(item);
  }
  for (const item of tabs) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    list.push(item);
  }
  return list;
}

type KeptAliveEntry = {
  id: string;
  lastUsedSeq: number;
};

type KeptAlivePool = {
  channelId: string;
  seq: number;
  entries: KeptAliveEntry[];
};

type PerChannelArtifactState = {
  channelId: string;
  versionPicks: Record<string, number>;
  liveVersionBumps: Record<string, number>;
  reloadCounts: Record<string, number>;
};

const EMPTY_PER_CHANNEL_STATE = (
  channelId: string,
): PerChannelArtifactState => ({
  channelId,
  versionPicks: {},
  liveVersionBumps: {},
  reloadCounts: {},
});

/**
 * Updates the bounded MRU keep-alive pool while preserving stable array/DOM order
 * so surviving `<iframe>` nodes are never reordered or reloaded by the browser.
 */
function touchKeptAlivePool(
  pool: KeptAlivePool,
  channelId: string,
  activeArtifactId: string | null,
  maxEntries = MAX_KEPT_ALIVE_ARTIFACTS,
): KeptAlivePool {
  if (pool.channelId !== channelId) {
    if (!activeArtifactId) {
      return { channelId, seq: 0, entries: [] };
    }
    return {
      channelId,
      seq: 1,
      entries: [{ id: activeArtifactId, lastUsedSeq: 1 }],
    };
  }

  if (!activeArtifactId) {
    return pool;
  }

  const existingIndex = pool.entries.findIndex(
    (entry) => entry.id === activeArtifactId,
  );
  if (existingIndex >= 0) {
    const existing = pool.entries[existingIndex];
    if (existing && existing.lastUsedSeq === pool.seq) {
      return pool;
    }
    const nextSeq = pool.seq + 1;
    const nextEntries = pool.entries.map((entry, idx) =>
      idx === existingIndex ? { ...entry, lastUsedSeq: nextSeq } : entry,
    );
    return { channelId, seq: nextSeq, entries: nextEntries };
  }

  const nextSeq = pool.seq + 1;
  let remaining = pool.entries;
  if (remaining.length >= maxEntries) {
    let lruIndex = 0;
    for (let i = 1; i < remaining.length; i += 1) {
      const current = remaining[i];
      const lru = remaining[lruIndex];
      if (current && lru && current.lastUsedSeq < lru.lastUsedSeq) {
        lruIndex = i;
      }
    }
    remaining = remaining.filter((_, idx) => idx !== lruIndex);
  }

  return {
    channelId,
    seq: nextSeq,
    entries: [...remaining, { id: activeArtifactId, lastUsedSeq: nextSeq }],
  };
}

function evictKeptAliveIds(
  pool: KeptAlivePool,
  removeIds: ReadonlySet<string>,
): KeptAlivePool {
  if (removeIds.size === 0) return pool;
  const nextEntries = pool.entries.filter((entry) => !removeIds.has(entry.id));
  if (nextEntries.length === pool.entries.length) return pool;
  return { ...pool, entries: nextEntries };
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

/**
 * Individual artifact tab pill with single-click selection and desktop/mobile
 * inspector triggers (double-click, right-click, and 450ms touch long-press).
 */
function ArtifactTabButton({
  item,
  selected,
  inspected,
  isPinned = true,
  canClose = false,
  unpinning = false,
  onSelect,
  onInspect,
  onCloseOrUnpin,
}: {
  item: ArtifactSummary;
  selected: boolean;
  inspected: boolean;
  isPinned?: boolean;
  canClose?: boolean;
  unpinning?: boolean;
  onSelect: (artifactId: string) => void;
  onInspect?: (
    artifactId: string,
    anchor: HTMLElement,
    options?: { viaLongPress?: boolean },
  ) => void;
  onCloseOrUnpin?: (artifactId: string) => void;
}) {
  const longPressTimerRef = useRef<number | null>(null);
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextClickRef = useRef(false);

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pointerStartRef.current = null;
  }, []);

  useEffect(() => cancelLongPress, [cancelLongPress]);

  const showClose = canClose && Boolean(onCloseOrUnpin);
  const closeLabel = isPinned ? `Unpin ${item.title}` : `Close ${item.title}`;

  return (
    <div
      className={cn(
        "group/tab relative inline-flex max-w-[12.5rem] shrink-0 items-center rounded-full transition-colors motion-reduce:transition-none",
        selected
          ? "bg-foreground/[0.11] text-foreground"
          : "text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground/90",
      )}
      data-slot="artifact-tab-pill"
    >
      <button
        aria-expanded={onInspect && inspected ? true : undefined}
        aria-haspopup={onInspect ? "dialog" : undefined}
        aria-selected={selected}
        className={cn(
          "inline-flex min-w-0 flex-1 cursor-pointer select-none items-center gap-1.5 rounded-full py-1 text-[13px] leading-5 outline-none transition-colors [-webkit-touch-callout:none] focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) focus-visible:ring-inset motion-reduce:transition-none",
          selected ? "pl-3 font-medium text-foreground" : "pl-2.5 font-normal",
          showClose ? "pr-1.5" : selected ? "pr-3" : "pr-2.5",
        )}
        onClick={(event) => {
          if (suppressNextClickRef.current) {
            suppressNextClickRef.current = false;
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          onSelect(item.id);
        }}
        onContextMenu={(event) => {
          if (!onInspect) return;
          event.preventDefault();
          cancelLongPress();
          onInspect(item.id, event.currentTarget);
        }}
        onDoubleClick={(event) => {
          if (!onInspect) return;
          cancelLongPress();
          onInspect(item.id, event.currentTarget);
        }}
        onPointerCancel={cancelLongPress}
        onPointerDown={(event) => {
          suppressNextClickRef.current = false;
          if (!onInspect) return;
          // Desktop mouse uses double-click / right-click; long-press is for touch / pen.
          if (event.pointerType === "mouse") return;
          if (event.button !== undefined && event.button !== 0) return;

          const anchor = event.currentTarget;
          cancelLongPress();
          pointerStartRef.current = { x: event.clientX, y: event.clientY };
          longPressTimerRef.current = window.setTimeout(() => {
            longPressTimerRef.current = null;
            pointerStartRef.current = null;
            suppressNextClickRef.current = true;
            onInspect(item.id, anchor, { viaLongPress: true });
          }, TAB_LONG_PRESS_MS);
        }}
        onPointerLeave={cancelLongPress}
        onPointerMove={(event) => {
          const start = pointerStartRef.current;
          if (!start || longPressTimerRef.current === null) return;
          const distance = Math.hypot(
            event.clientX - start.x,
            event.clientY - start.y,
          );
          if (distance > TAB_LONG_PRESS_MOVE_PX) {
            cancelLongPress();
          }
        }}
        onPointerUp={cancelLongPress}
        role="tab"
        title={`${item.title} — ${TAB_INSPECT_HINT}`}
        type="button"
      >
        <ArtifactIcon
          className="size-[15px] shrink-0"
          icon={item.icon}
          kind={item.kind}
          stroke={1.75}
        />
        <span className="truncate">{item.title}</span>
      </button>

      {showClose ? (
        <button
          aria-label={closeLabel}
          className={cn(
            "relative mr-1 inline-flex size-[18px] shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-foreground/[0.10] hover:text-foreground focus-visible:opacity-100 focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:opacity-40 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 max-md:size-6 max-md:after:absolute max-md:after:-inset-2.5 max-md:after:content-[''] motion-reduce:transition-none",
            selected
              ? "[@media(hover:none)]:opacity-70"
              : "[@media(hover:none)]:hidden",
          )}
          data-slot={isPinned ? "artifact-tab-unpin" : "artifact-tab-close"}
          disabled={unpinning}
          onClick={() => onCloseOrUnpin?.(item.id)}
          title={closeLabel}
          type="button"
        >
          <IconX aria-hidden="true" className="size-3" stroke={2} />
        </button>
      ) : null}
    </div>
  );
}

/**
 * Computer tab pill (`Browser` or `Terminal`) matching artifact tabs with a
 * non-nested hover close (`×`) sibling button and mobile touch ergonomics.
 */
function ComputerTabButton({
  label,
  icon,
  selected,
  onSelect,
  onClose,
}: {
  label: "Browser" | "Terminal";
  icon: ReactNode;
  selected: boolean;
  onSelect: () => void;
  onClose?: () => void;
}) {
  const showClose = Boolean(onClose);

  return (
    <div
      className={cn(
        "group/tab relative inline-flex max-w-[12.5rem] shrink-0 items-center rounded-full transition-colors motion-reduce:transition-none",
        selected
          ? "bg-foreground/[0.11] text-foreground"
          : "text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground/90",
      )}
      data-slot="computer-tab-pill"
    >
      <button
        aria-selected={selected}
        className={cn(
          "inline-flex min-w-0 flex-1 cursor-pointer select-none items-center gap-1.5 rounded-full py-1 text-[13px] leading-5 outline-none transition-colors [-webkit-touch-callout:none] focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) focus-visible:ring-inset motion-reduce:transition-none",
          selected ? "pl-3 font-medium text-foreground" : "pl-2.5 font-normal",
          showClose ? "pr-1.5" : selected ? "pr-3" : "pr-2.5",
        )}
        onClick={onSelect}
        role="tab"
        type="button"
      >
        {icon}
        <span>{label}</span>
      </button>

      {showClose ? (
        <button
          aria-label={`Close ${label}`}
          className={cn(
            "relative mr-1 inline-flex size-[18px] shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-foreground/[0.10] hover:text-foreground focus-visible:opacity-100 focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 max-md:size-6 max-md:after:absolute max-md:after:-inset-2.5 max-md:after:content-[''] motion-reduce:transition-none",
            selected
              ? "[@media(hover:none)]:opacity-70"
              : "[@media(hover:none)]:hidden",
          )}
          data-slot="computer-tab-close"
          onClick={onClose}
          title={`Close ${label}`}
          type="button"
        >
          <IconX aria-hidden="true" className="size-3" stroke={2} />
        </button>
      ) : null}
    </div>
  );
}

/**
 * Top tab strip for the unified Artifact Pane:
 * - Shows Browser (when the channel has a Bot and it has not been dismissed), plus Terminal once opened.
 * - Lists every artifact pinned to the current channel plus any open unpinned artifacts.
 * - Renders a real closable `New tab` pill whenever `showBlankTab` is true (active or inactive).
 * - Offers a clean flat `+` button to open a blank launcher tab without clobbering existing open tabs.
 * - Close button sits cleanly on the right edge of the single header bar.
 */
export function ArtifactPaneHeader({
  hasComputer,
  showBrowserTab = true,
  showTerminalTab,
  showBlankTab,
  tabs,
  pinnedArtifactIds,
  unpinningArtifactId,
  activeTab,
  onNewTab,
  onSelectBlankTab,
  onCloseBlankTab,
  onSelectBrowser,
  onSelectTerminal,
  onSelectArtifact,
  onCloseBrowser,
  onCloseTerminal,
  onUnpinArtifact,
  onCloseUnpinnedArtifact,
  onClose,
  maximized = false,
  onToggleMaximize,
  onInspectArtifact,
  inspectedArtifactId,
}: {
  hasComputer: boolean;
  showBrowserTab?: boolean;
  showTerminalTab?: boolean;
  showBlankTab?: boolean;
  tabs: readonly ArtifactSummary[];
  pinnedArtifactIds?: ReadonlySet<string>;
  unpinningArtifactId?: string | null;
  activeTab: ArtifactPaneActiveTab;
  onNewTab?: () => void;
  onSelectBlankTab?: () => void;
  onCloseBlankTab?: () => void;
  onSelectBrowser: () => void;
  onSelectTerminal: () => void;
  onSelectArtifact: (artifactId: string) => void;
  onCloseBrowser?: () => void;
  onCloseTerminal?: () => void;
  onUnpinArtifact?: (artifactId: string) => void;
  onCloseUnpinnedArtifact?: (artifactId: string) => void;
  onClose: () => void;
  maximized?: boolean;
  onToggleMaximize?: () => void;
  onInspectArtifact?: (
    artifactId: string,
    anchor: HTMLElement,
    options?: { viaLongPress?: boolean },
  ) => void;
  inspectedArtifactId?: string | null;
}) {
  const showBrowser = hasComputer && showBrowserTab;
  const showTerminal =
    hasComputer && (showTerminalTab ?? activeTab.kind === "terminal");
  const isLauncherSelected = activeTab.kind === "launcher";
  const showBlank = showBlankTab ?? isLauncherSelected;

  return (
    <div
      className="flex h-11 shrink-0 items-center justify-between gap-2 border-sidebar-border/60 border-b pr-2 pl-2.5"
      data-slot="detail-pane-header"
    >
      <div
        aria-label="Artifact pane tabs"
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1 max-md:py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-slot="detail-pane-title"
        role="tablist"
      >
        {!showBrowser && !showTerminal && tabs.length === 0 && !showBlank ? (
          <span className="px-2 font-medium text-[13px] text-muted-foreground">
            Artifacts
          </span>
        ) : null}
        {showBrowser ? (
          <ComputerTabButton
            icon={
              <IconWorld
                aria-hidden="true"
                className="size-[15px] shrink-0"
                stroke={1.75}
              />
            }
            label="Browser"
            onClose={onCloseBrowser}
            onSelect={onSelectBrowser}
            selected={activeTab.kind === "browser"}
          />
        ) : null}

        {showTerminal ? (
          <ComputerTabButton
            icon={
              <IconTerminal2
                aria-hidden="true"
                className="size-[15px] shrink-0"
                stroke={1.75}
              />
            }
            label="Terminal"
            onClose={onCloseTerminal}
            onSelect={onSelectTerminal}
            selected={activeTab.kind === "terminal"}
          />
        ) : null}

        {tabs.map((item) => {
          const selected =
            activeTab.kind === "artifact" && activeTab.artifactId === item.id;
          const isPinned = !pinnedArtifactIds || pinnedArtifactIds.has(item.id);
          const closeHandler = isPinned
            ? onUnpinArtifact
            : onCloseUnpinnedArtifact;
          return (
            <ArtifactTabButton
              canClose={Boolean(closeHandler)}
              inspected={inspectedArtifactId === item.id}
              isPinned={isPinned}
              item={item}
              key={item.id}
              onCloseOrUnpin={closeHandler}
              onInspect={onInspectArtifact}
              onSelect={onSelectArtifact}
              selected={selected}
              unpinning={isPinned && unpinningArtifactId === item.id}
            />
          );
        })}

        {showBlank ? (
          <div
            className={cn(
              "group/tab relative inline-flex max-w-[12.5rem] shrink-0 items-center rounded-full transition-colors motion-reduce:transition-none",
              isLauncherSelected
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground/90",
            )}
            data-slot="launcher-tab-pill"
          >
            <button
              aria-selected={isLauncherSelected}
              className={cn(
                "inline-flex min-w-0 flex-1 cursor-pointer select-none items-center gap-1.5 rounded-full py-1 text-[13px] leading-5 outline-none transition-colors [-webkit-touch-callout:none] focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) focus-visible:ring-inset motion-reduce:transition-none",
                isLauncherSelected
                  ? "pl-3 font-medium text-primary-foreground"
                  : "pl-2.5 font-normal",
                onCloseBlankTab
                  ? "pr-1.5"
                  : isLauncherSelected
                    ? "pr-3"
                    : "pr-2.5",
              )}
              onClick={onSelectBlankTab}
              role="tab"
              type="button"
            >
              <IconPlus
                aria-hidden="true"
                className="size-[15px] shrink-0"
                stroke={1.75}
              />
              <span className="truncate">New tab</span>
            </button>

            {onCloseBlankTab ? (
              <button
                aria-label="Close New tab"
                className={cn(
                  "relative mr-1 inline-flex size-[18px] shrink-0 cursor-pointer items-center justify-center rounded-full opacity-0 outline-none transition-opacity focus-visible:opacity-100 focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 max-md:size-6 max-md:after:absolute max-md:after:-inset-2.5 max-md:after:content-[''] motion-reduce:transition-none",
                  isLauncherSelected
                    ? "text-primary-foreground/80 hover:bg-primary-foreground/15 hover:text-primary-foreground [@media(hover:none)]:opacity-70"
                    : "text-muted-foreground hover:bg-foreground/[0.10] hover:text-foreground [@media(hover:none)]:hidden",
                )}
                data-slot="launcher-tab-close"
                onClick={onCloseBlankTab}
                title="Close New tab"
                type="button"
              >
                <IconX aria-hidden="true" className="size-3" stroke={2} />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          aria-label="New tab"
          className={QUIET_ICON_BUTTON_CLASS}
          onClick={onNewTab}
          title="New tab"
          type="button"
        >
          <IconPlus aria-hidden="true" className="size-4" stroke={1.75} />
        </button>

        {onToggleMaximize ? (
          <button
            aria-label={
              maximized ? "Restore artifact pane" : "Maximize artifact pane"
            }
            aria-pressed={maximized}
            className={QUIET_ICON_BUTTON_CLASS}
            onClick={onToggleMaximize}
            title={maximized ? "Restore width" : "Expand pane"}
            type="button"
          >
            {maximized ? (
              <IconArrowsMinimize
                aria-hidden="true"
                className="size-4"
                stroke={1.75}
              />
            ) : (
              <IconArrowsMaximize
                aria-hidden="true"
                className="size-4"
                stroke={1.75}
              />
            )}
          </button>
        ) : null}

        <button
          aria-label="Close artifact pane"
          className={QUIET_ICON_BUTTON_CLASS}
          onClick={onClose}
          type="button"
        >
          <IconX aria-hidden="true" className="size-4" stroke={1.75} />
        </button>
      </div>
    </div>
  );
}

/**
 * Capy-inspired New Tab / Pages launcher shown when `activeTab.kind === "launcher"`.
 * Combines live search, an inline quick-action strip, collapsible workspace Pages,
 * and collapsible More workspace destinations without stacked card chrome.
 */
function ArtifactPaneLauncher({
  hasComputer,
  artifacts,
  loadingArtifacts,
  artifactsError = false,
  retryingArtifacts = false,
  onRetryArtifacts,
  onSelectBrowser,
  onSelectTerminal,
  onSelectArtifact,
}: {
  hasComputer: boolean;
  artifacts: readonly ArtifactSummary[];
  loadingArtifacts: boolean;
  artifactsError?: boolean;
  retryingArtifacts?: boolean;
  onRetryArtifacts?: () => void;
  onSelectBrowser: () => void;
  onSelectTerminal: () => void;
  onSelectArtifact: (artifactId: string) => void;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [pagesOpen, setPagesOpen] = useState(true);
  const [moreOpen, setMoreOpen] = useState(true);
  const launcherRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const container = launcherRef.current;
    if (!container) return;
    if (window.matchMedia?.("(pointer: fine)")?.matches) {
      container.focus({ preventScroll: true });
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "/" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !isEditableTarget(event.target)
      ) {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    container.addEventListener("keydown", handleKeyDown);
    return () => {
      container.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredArtifacts = useMemo(() => {
    if (!normalizedQuery) return artifacts;
    return artifacts.filter((item) => {
      const kindLabel = artifactKindLabel(item.kind).toLowerCase();
      return (
        item.title.toLowerCase().includes(normalizedQuery) ||
        item.kind.toLowerCase().includes(normalizedQuery) ||
        kindLabel.includes(normalizedQuery)
      );
    });
  }, [artifacts, normalizedQuery]);

  const filteredMoreItems = useMemo(() => {
    if (!normalizedQuery) return LAUNCHER_MORE_ITEMS;
    return LAUNCHER_MORE_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(normalizedQuery) ||
        item.id.toLowerCase().includes(normalizedQuery),
    );
  }, [normalizedQuery]);

  const SkillsIcon = primitive("skills").icon;
  const ConnectionsIcon = primitive("apps").icon;
  const RoutinesIcon = primitive("routines").icon;

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-4 py-4 outline-none sm:px-5 md:px-6 md:py-5"
      data-slot="artifact-pane-launcher"
      ref={launcherRef}
      tabIndex={-1}
    >
      <div className="flex w-full max-w-xl flex-col gap-3">
        {/* Search bar */}
        <div className="liquid-field flex h-9 w-full items-center gap-2 rounded-lg border border-hairline bg-foreground/[0.04] px-2.5 transition-colors focus-within:bg-foreground/[0.06] focus-within:ring-2 focus-within:ring-(--focus-ring) max-md:h-11 motion-reduce:transition-none">
          <IconSearch
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
            stroke={1.75}
          />
          <input
            aria-label="Search pages, tools, and tabs"
            className="min-w-0 flex-1 bg-transparent text-[13.5px] text-foreground outline-none placeholder:text-muted-foreground/75 max-md:text-base"
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && searchQuery) {
                event.preventDefault();
                setSearchQuery("");
              }
            }}
            placeholder="Search pages, tools, and tabs"
            ref={searchInputRef}
            type="text"
            value={searchQuery}
          />
          {searchQuery ? (
            <button
              aria-label="Clear search"
              className="relative inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:after:absolute max-md:after:-inset-2 max-md:after:content-['']"
              onClick={() => {
                setSearchQuery("");
                searchInputRef.current?.focus();
              }}
              type="button"
            >
              <IconX aria-hidden="true" className="size-3.5" stroke={2} />
            </button>
          ) : (
            <kbd className="pointer-events-none shrink-0 rounded border border-hairline px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground leading-none">
              /
            </kbd>
          )}
        </div>

        {/* Inline horizontal quick-action strip */}
        <div
          className="flex flex-wrap items-center gap-1 px-1"
          data-slot="launcher-quick-actions"
        >
          {hasComputer ? (
            <>
              <button
                className={LAUNCHER_QUICK_ACTION_CLASS}
                onClick={onSelectBrowser}
                type="button"
              >
                <IconWorld
                  aria-hidden="true"
                  className="size-4 shrink-0"
                  stroke={1.75}
                />
                <span>Browser</span>
              </button>
              <button
                className={LAUNCHER_QUICK_ACTION_CLASS}
                onClick={onSelectTerminal}
                type="button"
              >
                <IconTerminal2
                  aria-hidden="true"
                  className="size-4 shrink-0"
                  stroke={1.75}
                />
                <span>Terminal</span>
              </button>
            </>
          ) : null}

          <Link className={LAUNCHER_QUICK_ACTION_CLASS} to="/board">
            <IconHome
              aria-hidden="true"
              className="size-4 shrink-0"
              stroke={1.75}
            />
            <span>Home</span>
          </Link>

          <Link className={LAUNCHER_QUICK_ACTION_CLASS} to="/skills">
            <SkillsIcon
              aria-hidden="true"
              className="size-4 shrink-0"
              stroke={1.75}
            />
            <span>{primitive("skills").label}</span>
          </Link>

          <Link className={LAUNCHER_QUICK_ACTION_CLASS} to="/connections">
            <ConnectionsIcon
              aria-hidden="true"
              className="size-4 shrink-0"
              stroke={1.75}
            />
            <span>Connections</span>
          </Link>

          {!hasComputer ? (
            <Link className={LAUNCHER_QUICK_ACTION_CLASS} to="/routines">
              <RoutinesIcon
                aria-hidden="true"
                className="size-4 shrink-0"
                stroke={1.75}
              />
              <span>{primitive("routines").label}</span>
            </Link>
          ) : null}
        </div>

        {/* Collapsible Pages section */}
        <section
          aria-label="Pages"
          className="flex flex-col gap-1"
          data-slot="launcher-pages-section"
        >
          <button
            aria-expanded={pagesOpen}
            className={LAUNCHER_SECTION_BAR_CLASS}
            onClick={() => setPagesOpen((open) => !open)}
            type="button"
          >
            <span>Pages</span>
            <span
              className="text-muted-foreground/75 tabular-nums"
              data-slot="launcher-pages-count"
            >
              {filteredArtifacts.length}
            </span>
            <IconChevronDown
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                !pagesOpen && "-rotate-90",
              )}
              stroke={1.75}
            />
          </button>

          {pagesOpen ? (
            <div className="flex flex-col gap-0.5">
              {artifactsError ? (
                <div
                  className="flex items-center justify-between gap-3 rounded-lg bg-foreground/[0.04] px-3 py-2 text-xs"
                  role="alert"
                >
                  <span className="text-muted-foreground">
                    Couldn't load pages.
                  </span>
                  {onRetryArtifacts ? (
                    <button
                      className="inline-flex min-h-7 shrink-0 cursor-pointer items-center rounded-full bg-foreground/[0.08] px-3 font-medium text-foreground text-xs outline-none transition-colors hover:bg-foreground/[0.12] focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:opacity-50"
                      disabled={retryingArtifacts}
                      onClick={onRetryArtifacts}
                      type="button"
                    >
                      {retryingArtifacts ? "Retrying…" : "Retry"}
                    </button>
                  ) : null}
                </div>
              ) : null}

              {loadingArtifacts && artifacts.length === 0 ? (
                <div className="flex flex-col gap-1.5 px-1 py-1">
                  <ShimmerBar h={36} round w="100%" />
                  <ShimmerBar h={36} round w="82%" />
                </div>
              ) : artifacts.length === 0 && !artifactsError ? (
                <p className="px-2.5 py-2.5 text-[12.5px] text-muted-foreground">
                  No pages yet — ask a Bot to create a doc, sheet, CRM, or
                  dashboard.
                </p>
              ) : filteredArtifacts.length === 0 && !artifactsError ? (
                <p className="px-2.5 py-2 text-[12.5px] text-muted-foreground">
                  No matching pages.
                </p>
              ) : (
                filteredArtifacts.map((item) => (
                  <button
                    className={LAUNCHER_LIST_ROW_CLASS}
                    key={item.id}
                    onClick={() => onSelectArtifact(item.id)}
                    type="button"
                  >
                    <ArtifactIcon
                      className="size-4 shrink-0 text-muted-foreground"
                      icon={item.icon}
                      kind={item.kind}
                      stroke={1.75}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-[13.5px] text-foreground leading-5">
                        {item.title}
                      </span>
                      <span className="block truncate text-[12px] text-muted-foreground leading-4 tabular-nums">
                        {artifactKindLabel(item.kind)} · v{item.latestVersion}
                      </span>
                    </span>
                  </button>
                ))
              )}
            </div>
          ) : null}
        </section>

        {/* Collapsible More section */}
        {!normalizedQuery || filteredMoreItems.length > 0 ? (
          <section
            aria-label="More"
            className="flex flex-col gap-1"
            data-slot="launcher-more-section"
          >
            <button
              aria-expanded={moreOpen}
              className={LAUNCHER_SECTION_BAR_CLASS}
              onClick={() => setMoreOpen((open) => !open)}
              type="button"
            >
              <span>More</span>
              <IconChevronDown
                aria-hidden="true"
                className={cn(
                  "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                  !moreOpen && "-rotate-90",
                )}
                stroke={1.75}
              />
            </button>

            {moreOpen ? (
              <div className="flex flex-col gap-0.5">
                {filteredMoreItems.map((item) => {
                  const ItemIcon = item.icon;
                  return (
                    <Link
                      className={cn(
                        LAUNCHER_LIST_ROW_CLASS,
                        "text-[13.5px] text-foreground",
                      )}
                      key={item.id}
                      to={item.to}
                    >
                      <ItemIcon
                        aria-hidden="true"
                        className="size-4 shrink-0 text-muted-foreground"
                        stroke={1.75}
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {item.label}
                      </span>
                    </Link>
                  );
                })}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Isolated per-artifact mounted instance kept alive across tab switches.
 * Preserves B1 cross-tab isolation: each artifact owns its own query,
 * `useArtifactSync(artifactId)` controller, `frameSession`, and `mountNonce`.
 */
function ArtifactTabInstance({
  artifactId,
  channelId,
  isActive,
  pinnedVersion,
  reloadKey,
  sendToChannel,
  onVersionBump,
  onMetadataUpdated,
  onDeleted,
}: {
  artifactId: string;
  channelId: string;
  isActive: boolean;
  pinnedVersion?: number;
  reloadKey: number;
  sendToChannel?: SendToChannelFn;
  onVersionBump: (artifactId: string, nextVersion: number) => void;
  onMetadataUpdated: (artifactId: string, meta: ArtifactSyncMetadata) => void;
  onDeleted: (artifactId: string) => void;
}) {
  const artifactQuery = useQuery(
    artifactDetailQueryOptions(artifactId, pinnedVersion),
  );
  const snapshot = artifactQuery.data;

  const handleVersionBump = useCallback(
    (nextVersion: number) => {
      onVersionBump(artifactId, nextVersion);
    },
    [artifactId, onVersionBump],
  );

  const handleMetadataUpdated = useCallback(
    (meta: ArtifactSyncMetadata) => {
      onMetadataUpdated(artifactId, meta);
    },
    [artifactId, onMetadataUpdated],
  );

  const handleDeleted = useCallback(() => {
    onDeleted(artifactId);
  }, [artifactId, onDeleted]);

  return (
    <div
      aria-hidden={!isActive}
      className={isActive ? "flex h-full min-h-0 flex-1 flex-col" : "hidden"}
      data-artifact-instance={artifactId}
      data-slot="artifact-tab-instance"
    >
      {artifactQuery.isPending && !snapshot ? (
        <div className="flex flex-1 flex-col gap-3 p-5">
          <ShimmerBar h={18} round w="40%" />
          <ShimmerBar h={180} round w="100%" />
        </div>
      ) : artifactQuery.isError && !snapshot ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <p className="text-muted-foreground text-sm">
            {artifactQuery.error instanceof Error
              ? artifactQuery.error.message
              : "Couldn't load this artifact."}
          </p>
        </div>
      ) : snapshot && snapshot.kind === "widget" ? (
        <ArtifactWidgetFrame
          artifactId={snapshot.id}
          channelId={channelId || undefined}
          key={snapshot.id}
          onDeleted={handleDeleted}
          onMetadataUpdated={handleMetadataUpdated}
          onVersionBump={handleVersionBump}
          pinnedVersion={pinnedVersion}
          reloadKey={reloadKey}
          sendToChannel={sendToChannel}
          snapshot={snapshot}
          title={snapshot.title}
        />
      ) : snapshot ? (
        <ArtifactRendererHost reloadKey={reloadKey} snapshot={snapshot} />
      ) : null}
    </div>
  );
}

/**
 * Unified tabbed Artifact Pane hosting both the native Computer/Browser view and
 * persistent workspace Artifacts (hardened sandboxed HTML Widgets, plus Doc/Sheet previews).
 *
 * - Single sleek top tab strip; per-tab controls (Version, Visibility, Refresh, Pin/Unpin)
 *   live in a Liquid Glass Tab Inspector Popover opened via double-click, right-click,
 *   or touch long-press.
 * - Recently opened artifacts stay mounted in isolated `<ArtifactTabInstance>` containers
 *   (bounded MRU per channel) so switching tabs is instant with zero iframe reloads.
 */
const openUnpinnedByChannel = new Map<string, ArtifactSummary[]>();

/** Clear persisted unpinned tabs between isolated unit tests. */
export function clearArtifactPaneTabCache() {
  openUnpinnedByChannel.clear();
}

export function ArtifactPane({
  channelId,
  channelName,
  agentId,
  pinnedArtifacts,
  activeTab,
  onSelectBrowser,
  onSelectTerminal,
  onSelectArtifact,
  onSelectLauncher,
  onClose,
  maximized,
  onToggleMaximize,
  sendToChannel,
}: ArtifactPaneProps) {
  const queryClient = useQueryClient();
  const { data: currentUser } = useQuery(currentUserQueryOptions());
  const noComputers = useNoBotComputers() === true;
  const hasComputer = Boolean(agentId) && !noComputers;

  const [blankTabState, setBlankTabState] = useState<{
    channelId: string;
    open: boolean;
    localActive?: boolean;
  }>(() => ({
    channelId,
    open: activeTab.kind === "launcher",
  }));
  const [openUnpinnedState, setOpenUnpinnedState] = useState<{
    channelId: string;
    items: ArtifactSummary[];
  }>(() => ({
    channelId,
    items: openUnpinnedByChannel.get(channelId) ?? [],
  }));
  useEffect(() => {
    if (openUnpinnedState.channelId === channelId) {
      openUnpinnedByChannel.set(channelId, openUnpinnedState.items);
    } else {
      setOpenUnpinnedState({
        channelId,
        items: openUnpinnedByChannel.get(channelId) ?? [],
      });
    }
  }, [channelId, openUnpinnedState.channelId, openUnpinnedState.items]);
  const [openedTerminalChannel, setOpenedTerminalChannel] = useState<
    string | null
  >(() => (activeTab.kind === "terminal" ? channelId : null));
  if (activeTab.kind === "terminal" && openedTerminalChannel !== channelId) {
    setOpenedTerminalChannel(channelId);
  }
  const [hiddenComputerTabsState, setHiddenComputerTabsState] = useState<{
    channelId: string;
    hidden: ReadonlySet<ComputerTabKind>;
  }>(() => ({ channelId, hidden: new Set<ComputerTabKind>() }));

  const effectiveHiddenComputerTabs = useMemo(
    () =>
      hiddenComputerTabsState.channelId === channelId
        ? hiddenComputerTabsState.hidden
        : new Set<ComputerTabKind>(),
    [hiddenComputerTabsState, channelId],
  );

  const isBlankTabOpen =
    blankTabState.channelId === channelId && blankTabState.open;
  const isLocalBlankActive =
    isBlankTabOpen && Boolean(blankTabState.localActive);
  const isLauncherActive = activeTab.kind === "launcher" || isLocalBlankActive;
  const showBlankTab = isLauncherActive || isBlankTabOpen;
  const effectiveActiveTab: ArtifactPaneActiveTab = isLauncherActive
    ? { kind: "launcher" }
    : activeTab;

  const activeArtifactId =
    activeTab.kind === "artifact" ? activeTab.artifactId : null;
  const effectiveActiveArtifactId =
    effectiveActiveTab.kind === "artifact"
      ? effectiveActiveTab.artifactId
      : null;

  // Automatically sync Computer tab visibility and blank launcher state on external tab transitions.
  const prevActiveTabRef = useRef<{
    channelId: string;
    kind: ArtifactPaneActiveTab["kind"];
    artifactId: string | null;
  }>({ channelId, kind: activeTab.kind, artifactId: activeArtifactId });
  useEffect(() => {
    const prev = prevActiveTabRef.current;
    prevActiveTabRef.current = {
      channelId,
      kind: activeTab.kind,
      artifactId: activeArtifactId,
    };
    const channelChanged = prev.channelId !== channelId;
    const tabChanged =
      channelChanged ||
      prev.kind !== activeTab.kind ||
      prev.artifactId !== activeArtifactId;

    if (
      (activeTab.kind === "browser" || activeTab.kind === "terminal") &&
      (channelChanged || prev.kind !== activeTab.kind)
    ) {
      const target = activeTab.kind;
      setHiddenComputerTabsState((curr) => {
        if (curr.channelId !== channelId) {
          return { channelId, hidden: new Set<ComputerTabKind>() };
        }
        if (!curr.hidden.has(target)) return curr;
        const next = new Set(curr.hidden);
        next.delete(target);
        return { channelId, hidden: next };
      });
    }

    if (
      activeTab.kind === "launcher" &&
      (channelChanged || prev.kind !== "launcher")
    ) {
      setBlankTabState({ channelId, open: true });
    } else if (tabChanged) {
      setBlankTabState((curr) => {
        if (curr.channelId !== channelId) {
          return { channelId, open: false };
        }
        if (!curr.localActive) return curr;
        return { channelId, open: curr.open, localActive: false };
      });
    }
  }, [channelId, activeTab.kind, activeArtifactId]);

  const clearLocalBlankActive = useCallback(() => {
    setBlankTabState((prev) => {
      if (prev.channelId !== channelId) {
        return { channelId, open: false };
      }
      if (!prev.localActive) return prev;
      return { channelId, open: prev.open, localActive: false };
    });
  }, [channelId]);

  const unhideComputerTab = useCallback(
    (kind: ComputerTabKind) => {
      setHiddenComputerTabsState((prev) => {
        if (prev.channelId !== channelId) {
          return { channelId, hidden: new Set<ComputerTabKind>() };
        }
        if (!prev.hidden.has(kind)) return prev;
        const next = new Set(prev.hidden);
        next.delete(kind);
        return { channelId, hidden: next };
      });
    },
    [channelId],
  );

  const handleNewTab = useCallback(() => {
    if (onSelectLauncher) {
      setBlankTabState({ channelId, open: true });
      onSelectLauncher();
    } else {
      setBlankTabState({ channelId, open: true, localActive: true });
    }
  }, [channelId, onSelectLauncher]);

  const handleSelectBrowser = useCallback(() => {
    clearLocalBlankActive();
    unhideComputerTab("browser");
    onSelectBrowser();
  }, [clearLocalBlankActive, onSelectBrowser, unhideComputerTab]);

  const handleSelectTerminal = useCallback(() => {
    clearLocalBlankActive();
    setOpenedTerminalChannel(channelId);
    unhideComputerTab("terminal");
    onSelectTerminal();
  }, [channelId, clearLocalBlankActive, onSelectTerminal, unhideComputerTab]);

  const handleSelectArtifactTab = useCallback(
    (artifactId: string) => {
      clearLocalBlankActive();
      onSelectArtifact(artifactId);
    },
    [clearLocalBlankActive, onSelectArtifact],
  );

  const handleLauncherSelectBrowser = useCallback(() => {
    setBlankTabState({ channelId, open: false, localActive: false });
    unhideComputerTab("browser");
    onSelectBrowser();
  }, [channelId, onSelectBrowser, unhideComputerTab]);

  const handleLauncherSelectTerminal = useCallback(() => {
    setBlankTabState({ channelId, open: false, localActive: false });
    setOpenedTerminalChannel(channelId);
    unhideComputerTab("terminal");
    onSelectTerminal();
  }, [channelId, onSelectTerminal, unhideComputerTab]);

  const showBrowserTab = !effectiveHiddenComputerTabs.has("browser");
  const showTerminalTab =
    openedTerminalChannel === channelId &&
    !effectiveHiddenComputerTabs.has("terminal");

  const workspaceArtifactsQuery = useQuery({
    ...workspaceArtifactsQueryOptions(),
    enabled: isLauncherActive,
  });

  // Per-channel keep-alive pool and per-artifact controls state (resets cleanly on channelId change).
  const [keptAlivePool, setKeptAlivePool] = useState<KeptAlivePool>(() =>
    touchKeptAlivePool(
      { channelId, seq: 0, entries: [] },
      channelId,
      activeArtifactId,
    ),
  );
  const [perChannelState, setPerChannelState] =
    useState<PerChannelArtifactState>(() => EMPTY_PER_CHANNEL_STATE(channelId));
  const [inspectorState, setInspectorState] = useState<{
    channelId: string;
    artifactId: string;
    anchor: HTMLElement;
  } | null>(null);
  const [evictedActive, setEvictedActive] = useState<{
    channelId: string;
    artifactId: string;
  } | null>(null);

  const effectivePerChannel =
    perChannelState.channelId === channelId
      ? perChannelState
      : EMPTY_PER_CHANNEL_STATE(channelId);

  const isActiveEvicted =
    evictedActive !== null &&
    evictedActive.channelId === channelId &&
    evictedActive.artifactId === activeArtifactId;

  const poolActiveArtifactId = isActiveEvicted ? null : activeArtifactId;

  const syncedPool = useMemo(
    () => touchKeptAlivePool(keptAlivePool, channelId, poolActiveArtifactId),
    [keptAlivePool, channelId, poolActiveArtifactId],
  );

  useEffect(() => {
    if (syncedPool !== keptAlivePool) {
      setKeptAlivePool(syncedPool);
    }
  }, [syncedPool, keptAlivePool]);

  useEffect(() => {
    if (
      evictedActive &&
      (evictedActive.channelId !== channelId ||
        evictedActive.artifactId !== activeArtifactId)
    ) {
      setEvictedActive(null);
    }
  }, [evictedActive, channelId, activeArtifactId]);

  const evictArtifact = useCallback(
    (targetArtifactId: string) => {
      if (targetArtifactId === activeArtifactId) {
        setEvictedActive({ channelId, artifactId: targetArtifactId });
      }
      setKeptAlivePool((prev) =>
        evictKeptAliveIds(prev, new Set([targetArtifactId])),
      );
      setPerChannelState((prev) => {
        if (prev.channelId !== channelId) {
          return EMPTY_PER_CHANNEL_STATE(channelId);
        }
        return {
          channelId,
          versionPicks: omitKey(prev.versionPicks, targetArtifactId),
          liveVersionBumps: omitKey(prev.liveVersionBumps, targetArtifactId),
          reloadCounts: omitKey(prev.reloadCounts, targetArtifactId),
        };
      });
      setInspectorState((prev) =>
        prev?.artifactId === targetArtifactId ? null : prev,
      );
    },
    [activeArtifactId, channelId],
  );

  // Evict artifacts that were previously pinned in this channel and got unpinned remotely.
  const prevPinnedRef = useRef<{ channelId: string; ids: Set<string> }>({
    channelId,
    ids: new Set(pinnedArtifacts.map((item) => item.id)),
  });
  useEffect(() => {
    const currentPinnedIds = new Set(pinnedArtifacts.map((item) => item.id));
    if (prevPinnedRef.current.channelId === channelId) {
      const removed = new Set<string>();
      for (const prevId of prevPinnedRef.current.ids) {
        if (!currentPinnedIds.has(prevId) && prevId !== activeArtifactId) {
          removed.add(prevId);
        }
      }
      if (removed.size > 0) {
        setKeptAlivePool((prev) => evictKeptAliveIds(prev, removed));
        setInspectorState((prev) =>
          prev && removed.has(prev.artifactId) ? null : prev,
        );
      }
    }
    prevPinnedRef.current = { channelId, ids: currentPinnedIds };
  }, [channelId, pinnedArtifacts, activeArtifactId]);

  const pinnedArtifactIds = useMemo(
    () => new Set(pinnedArtifacts.map((item) => item.id)),
    [pinnedArtifacts],
  );

  const isActivePinned = useMemo(
    () => activeArtifactId !== null && pinnedArtifactIds.has(activeArtifactId),
    [activeArtifactId, pinnedArtifactIds],
  );

  // Hydrate an active unpinned artifact's summary so it still appears in the tab strip.
  // TanStack Query deduplicates this with the matching query inside `<ArtifactTabInstance>`.
  const activeSelectedVersion = activeArtifactId
    ? effectivePerChannel.versionPicks[activeArtifactId]
    : undefined;
  const activeUnpinnedQuery = useQuery({
    ...artifactDetailQueryOptions(
      activeArtifactId ?? "",
      activeSelectedVersion,
    ),
    enabled: Boolean(activeArtifactId && !isActivePinned),
  });

  const openUnpinnedItems = useMemo(
    () =>
      openUnpinnedState.channelId === channelId ? openUnpinnedState.items : [],
    [openUnpinnedState, channelId],
  );

  const activeUnpinnedSnapshot = activeUnpinnedQuery.data;
  useEffect(() => {
    if (!activeArtifactId || isActivePinned || isActiveEvicted) return;
    if (
      !activeUnpinnedSnapshot ||
      activeUnpinnedSnapshot.id !== activeArtifactId
    ) {
      return;
    }
    setOpenUnpinnedState((prev) => {
      const base = prev.channelId === channelId ? prev.items : [];
      const existingIdx = base.findIndex(
        (item) => item.id === activeArtifactId,
      );
      if (existingIdx >= 0) {
        const existing = base[existingIdx];
        if (
          existing &&
          existing.title === activeUnpinnedSnapshot.title &&
          existing.icon === activeUnpinnedSnapshot.icon &&
          existing.latestVersion === activeUnpinnedSnapshot.latestVersion &&
          existing.visibility === activeUnpinnedSnapshot.visibility
        ) {
          return prev.channelId === channelId
            ? prev
            : { channelId, items: base };
        }
        const next = base.map((item, idx) =>
          idx === existingIdx ? activeUnpinnedSnapshot : item,
        );
        return { channelId, items: next };
      }
      return { channelId, items: [...base, activeUnpinnedSnapshot] };
    });
  }, [
    activeArtifactId,
    activeUnpinnedSnapshot,
    channelId,
    isActiveEvicted,
    isActivePinned,
  ]);

  const tabs = useMemo(() => {
    const list: ArtifactSummary[] = [...pinnedArtifacts];
    const seen = new Set(pinnedArtifactIds);
    for (const item of openUnpinnedItems) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      list.push(item);
    }
    if (activeArtifactId && !isActiveEvicted && !seen.has(activeArtifactId)) {
      if (
        activeUnpinnedSnapshot &&
        activeUnpinnedSnapshot.id === activeArtifactId
      ) {
        list.push(activeUnpinnedSnapshot);
      }
    }
    return list;
  }, [
    activeArtifactId,
    activeUnpinnedSnapshot,
    isActiveEvicted,
    openUnpinnedItems,
    pinnedArtifactIds,
    pinnedArtifacts,
  ]);

  const handleCloseComputerTab = useCallback(
    (kind: ComputerTabKind) => {
      setHiddenComputerTabsState((prev) => {
        const base =
          prev.channelId === channelId
            ? prev.hidden
            : new Set<ComputerTabKind>();
        if (base.has(kind)) return prev;
        const next = new Set(base);
        next.add(kind);
        return { channelId, hidden: next };
      });

      if (effectiveActiveTab.kind !== kind) return;

      if (kind === "browser") {
        const nextArtifact = tabs[0];
        if (nextArtifact) {
          onSelectArtifact(nextArtifact.id);
        } else if (
          openedTerminalChannel === channelId &&
          !effectiveHiddenComputerTabs.has("terminal")
        ) {
          onSelectTerminal();
        } else if (isBlankTabOpen) {
          handleNewTab();
        } else if (onSelectLauncher) {
          onSelectLauncher();
        } else {
          onClose();
        }
        return;
      }

      if (hasComputer && !effectiveHiddenComputerTabs.has("browser")) {
        onSelectBrowser();
      } else if (tabs[0]) {
        onSelectArtifact(tabs[0].id);
      } else if (isBlankTabOpen) {
        handleNewTab();
      } else if (onSelectLauncher) {
        onSelectLauncher();
      } else {
        onClose();
      }
    },
    [
      channelId,
      effectiveActiveTab.kind,
      effectiveHiddenComputerTabs,
      handleNewTab,
      hasComputer,
      isBlankTabOpen,
      onClose,
      onSelectArtifact,
      onSelectBrowser,
      onSelectLauncher,
      onSelectTerminal,
      openedTerminalChannel,
      tabs,
    ],
  );

  const handleCloseBlankTab = useCallback(() => {
    setBlankTabState({ channelId, open: false, localActive: false });
    if (!isLauncherActive) return;

    const fallbackArtifact = tabs[0];
    if (fallbackArtifact) {
      onSelectArtifact(fallbackArtifact.id);
    } else if (hasComputer && showBrowserTab) {
      onSelectBrowser();
    } else if (hasComputer && showTerminalTab) {
      onSelectTerminal();
    } else {
      onClose();
    }
  }, [
    channelId,
    hasComputer,
    isLauncherActive,
    onClose,
    onSelectArtifact,
    onSelectBrowser,
    onSelectTerminal,
    showBrowserTab,
    showTerminalTab,
    tabs,
  ]);

  const handleCloseUnpinnedArtifact = useCallback(
    (targetArtifactId: string) => {
      setOpenUnpinnedState((prev) => {
        if (prev.channelId !== channelId) return { channelId, items: [] };
        const next = prev.items.filter((item) => item.id !== targetArtifactId);
        if (next.length === prev.items.length) return prev;
        return { channelId, items: next };
      });
      evictArtifact(targetArtifactId);

      if (targetArtifactId !== effectiveActiveArtifactId) return;

      const remaining = tabs.filter((item) => item.id !== targetArtifactId);
      const fallback = remaining[0];
      if (fallback) {
        onSelectArtifact(fallback.id);
      } else if (hasComputer && showBrowserTab) {
        handleSelectBrowser();
      } else if (hasComputer && showTerminalTab) {
        handleSelectTerminal();
      } else if (isBlankTabOpen) {
        handleNewTab();
      } else if (onSelectLauncher) {
        onSelectLauncher();
      } else {
        onClose();
      }
    },
    [
      channelId,
      effectiveActiveArtifactId,
      evictArtifact,
      handleNewTab,
      handleSelectBrowser,
      handleSelectTerminal,
      hasComputer,
      isBlankTabOpen,
      onClose,
      onSelectArtifact,
      onSelectLauncher,
      showBrowserTab,
      showTerminalTab,
      tabs,
    ],
  );

  const activeInspector =
    inspectorState?.channelId === channelId ? inspectorState : null;
  const inspectedArtifact = useMemo(() => {
    if (!activeInspector) return null;
    return tabs.find((item) => item.id === activeInspector.artifactId) ?? null;
  }, [activeInspector, tabs]);

  const inspectedArtifactId = inspectedArtifact?.id ?? null;
  const inspectedSelectedVersion = inspectedArtifactId
    ? effectivePerChannel.versionPicks[inspectedArtifactId]
    : undefined;

  // Read fresh detail metadata for the inspected tab (deduplicated with mounted instance).
  const inspectedDetailQuery = useQuery({
    ...artifactDetailQueryOptions(
      inspectedArtifactId ?? "",
      inspectedSelectedVersion,
    ),
    enabled: Boolean(inspectedArtifactId),
  });

  const inspectedLatestVersion = inspectedArtifactId
    ? Math.max(
        inspectedArtifact?.latestVersion ?? 1,
        inspectedDetailQuery.data?.latestVersion ?? 1,
        effectivePerChannel.liveVersionBumps[inspectedArtifactId] ?? 1,
      )
    : 1;
  const inspectedDisplayedVersion =
    inspectedSelectedVersion ?? inspectedLatestVersion;

  const inspectedVisibility: ArtifactVisibility =
    inspectedDetailQuery.data?.visibility ??
    inspectedArtifact?.visibility ??
    "private";
  const inspectedOwnerId =
    inspectedDetailQuery.data?.ownerUserId ??
    inspectedArtifact?.ownerUserId ??
    null;
  const isInspectedOwner = Boolean(
    currentUser?.id && inspectedOwnerId && inspectedOwnerId === currentUser.id,
  );
  const isInspectedPinned = Boolean(
    inspectedArtifactId &&
      pinnedArtifacts.some((item) => item.id === inspectedArtifactId),
  );

  const inspectedVersionOptions = useMemo(() => {
    const list: number[] = [];
    for (let v = inspectedLatestVersion; v >= 1; v -= 1) {
      list.push(v);
    }
    return list;
  }, [inspectedLatestVersion]);

  const visibilityMutation = useMutation({
    mutationFn: ({
      artifactId,
      visibility,
    }: {
      artifactId: string;
      visibility: ArtifactVisibility;
    }) => updateArtifactMetadata(artifactId, { visibility }),
    onSuccess: (updated) => {
      if (channelId) {
        void queryClient.invalidateQueries({
          queryKey: artifactKeys.channelPins(channelId),
        });
      }
      void queryClient.invalidateQueries({
        queryKey: artifactKeys.detail(updated.id),
      });
      toast.add({
        title:
          updated.visibility === "workspace"
            ? "Shared with workspace"
            : "Set to private",
        type: "success",
      });
    },
    onError: (err) => {
      toast.add({
        title:
          err instanceof Error
            ? err.message
            : "Couldn't change artifact visibility.",
        type: "error",
      });
    },
  });

  const unpinMutation = useMutation({
    mutationFn: (targetArtifactId: string) =>
      unpinArtifact(targetArtifactId, channelId),
    onSuccess: (_result, targetArtifactId) => {
      evictArtifact(targetArtifactId);
      setInspectorState((prev) =>
        prev?.artifactId === targetArtifactId ? null : prev,
      );
      if (channelId) {
        void queryClient.invalidateQueries({
          queryKey: artifactKeys.channelPins(channelId),
        });
      }
      if (targetArtifactId === effectiveActiveArtifactId) {
        const remaining = tabs.filter((item) => item.id !== targetArtifactId);
        const fallback = remaining[0];
        if (fallback) {
          onSelectArtifact(fallback.id);
        } else if (hasComputer && showBrowserTab) {
          handleSelectBrowser();
        } else if (hasComputer && showTerminalTab) {
          handleSelectTerminal();
        } else if (isBlankTabOpen) {
          handleNewTab();
        } else if (onSelectLauncher) {
          onSelectLauncher();
        } else {
          onClose();
        }
      }
    },
    onError: (err) => {
      toast.add({
        title:
          err instanceof Error ? err.message : "Couldn't unpin this artifact.",
        type: "error",
      });
    },
  });

  const pinMutation = useMutation({
    mutationFn: (targetArtifactId: string) =>
      pinArtifact(targetArtifactId, channelId, pinnedArtifacts.length),
    onSuccess: () => {
      if (channelId) {
        void queryClient.invalidateQueries({
          queryKey: artifactKeys.channelPins(channelId),
        });
      }
      toast.add({ title: "Pinned to channel", type: "success" });
    },
    onError: (err) => {
      toast.add({
        title:
          err instanceof Error ? err.message : "Couldn't pin this artifact.",
        type: "error",
      });
    },
  });

  const handleVersionBump = useCallback(
    (artifactId: string, nextVersion: number) => {
      setPerChannelState((prev) => {
        const base =
          prev.channelId === channelId
            ? prev
            : EMPTY_PER_CHANNEL_STATE(channelId);
        const current = base.liveVersionBumps[artifactId] ?? 1;
        if (current >= nextVersion) return base;
        return {
          ...base,
          liveVersionBumps: {
            ...base.liveVersionBumps,
            [artifactId]: nextVersion,
          },
        };
      });
      if (channelId) {
        void queryClient.invalidateQueries({
          queryKey: artifactKeys.channelPins(channelId),
        });
      }
      void queryClient.invalidateQueries({
        queryKey: artifactKeys.detail(artifactId),
      });
    },
    [channelId, queryClient],
  );

  const handleMetadataUpdated = useCallback(
    (artifactId: string, _meta: ArtifactSyncMetadata) => {
      if (channelId) {
        void queryClient.invalidateQueries({
          queryKey: artifactKeys.channelPins(channelId),
        });
      }
      void queryClient.invalidateQueries({
        queryKey: artifactKeys.detail(artifactId),
      });
    },
    [channelId, queryClient],
  );

  const handleDeleted = useCallback(
    (deletedArtifactId: string) => {
      setOpenUnpinnedState((prev) => {
        if (prev.channelId !== channelId) return prev;
        const next = prev.items.filter((item) => item.id !== deletedArtifactId);
        return next.length === prev.items.length
          ? prev
          : { channelId, items: next };
      });
      evictArtifact(deletedArtifactId);
      if (channelId) {
        void queryClient.invalidateQueries({
          queryKey: artifactKeys.channelPins(channelId),
        });
      }
      if (deletedArtifactId === effectiveActiveArtifactId) {
        const remaining = tabs.filter((item) => item.id !== deletedArtifactId);
        const fallback = remaining[0];
        if (fallback) {
          onSelectArtifact(fallback.id);
        } else if (hasComputer && showBrowserTab) {
          handleSelectBrowser();
        } else if (hasComputer && showTerminalTab) {
          handleSelectTerminal();
        } else if (isBlankTabOpen) {
          handleNewTab();
        } else if (onSelectLauncher) {
          onSelectLauncher();
        } else {
          onClose();
        }
      }
    },
    [
      channelId,
      effectiveActiveArtifactId,
      evictArtifact,
      handleNewTab,
      handleSelectBrowser,
      handleSelectTerminal,
      hasComputer,
      isBlankTabOpen,
      onClose,
      onSelectArtifact,
      onSelectLauncher,
      queryClient,
      showBrowserTab,
      showTerminalTab,
      tabs,
    ],
  );

  const ignoreLongPressDismissRef = useRef<{
    anchor: HTMLElement;
    expiresAt: number;
  } | null>(null);

  const handleInspectArtifact = useCallback(
    (
      artifactId: string,
      anchor: HTMLElement,
      options?: { viaLongPress?: boolean },
    ) => {
      ignoreLongPressDismissRef.current = options?.viaLongPress
        ? { anchor, expiresAt: Date.now() + 800 }
        : null;
      setInspectorState({ channelId, artifactId, anchor });
    },
    [channelId],
  );

  const handleSelectVersion = (artifactId: string, version: number) => {
    setPerChannelState((prev) => {
      const base =
        prev.channelId === channelId
          ? prev
          : EMPTY_PER_CHANNEL_STATE(channelId);
      const nextPicks =
        version === inspectedLatestVersion
          ? omitKey(base.versionPicks, artifactId)
          : { ...base.versionPicks, [artifactId]: version };
      return { ...base, versionPicks: nextPicks };
    });
  };

  const handleRefreshArtifact = (artifactId: string) => {
    const selectedVersion = effectivePerChannel.versionPicks[artifactId];
    setPerChannelState((prev) => {
      const base =
        prev.channelId === channelId
          ? prev
          : EMPTY_PER_CHANNEL_STATE(channelId);
      return {
        ...base,
        reloadCounts: {
          ...base.reloadCounts,
          [artifactId]: (base.reloadCounts[artifactId] ?? 0) + 1,
        },
      };
    });
    void queryClient.invalidateQueries({
      queryKey: artifactKeys.detail(artifactId, selectedVersion),
    });
    setInspectorState(null);
  };

  const availableLauncherArtifacts = useMemo(
    () => mergeAvailableArtifacts(workspaceArtifactsQuery.data, tabs),
    [workspaceArtifactsQuery.data, tabs],
  );

  const handleLauncherSelectArtifact = useCallback(
    (artifactId: string) => {
      setBlankTabState({ channelId, open: false, localActive: false });
      if (!pinnedArtifactIds.has(artifactId)) {
        const summary = availableLauncherArtifacts.find(
          (item) => item.id === artifactId,
        );
        if (summary) {
          setOpenUnpinnedState((prev) => {
            const base = prev.channelId === channelId ? prev.items : [];
            if (base.some((item) => item.id === artifactId)) {
              return prev.channelId === channelId
                ? prev
                : { channelId, items: base };
            }
            return { channelId, items: [...base, summary] };
          });
        }
      }
      onSelectArtifact(artifactId);
    },
    [
      availableLauncherArtifacts,
      channelId,
      onSelectArtifact,
      pinnedArtifactIds,
    ],
  );

  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col bg-sidebar"
      data-slot="artifact-pane"
    >
      <ArtifactPaneHeader
        activeTab={effectiveActiveTab}
        hasComputer={hasComputer}
        inspectedArtifactId={inspectedArtifactId}
        maximized={maximized}
        onClose={onClose}
        onCloseBlankTab={handleCloseBlankTab}
        onCloseBrowser={() => handleCloseComputerTab("browser")}
        onCloseTerminal={() => handleCloseComputerTab("terminal")}
        onCloseUnpinnedArtifact={handleCloseUnpinnedArtifact}
        onInspectArtifact={handleInspectArtifact}
        onNewTab={handleNewTab}
        onSelectArtifact={handleSelectArtifactTab}
        onSelectBlankTab={handleNewTab}
        onSelectBrowser={handleSelectBrowser}
        onSelectTerminal={handleSelectTerminal}
        onToggleMaximize={onToggleMaximize}
        onUnpinArtifact={(artifactId) => unpinMutation.mutate(artifactId)}
        pinnedArtifactIds={pinnedArtifactIds}
        showBlankTab={showBlankTab}
        showBrowserTab={showBrowserTab}
        showTerminalTab={showTerminalTab}
        tabs={tabs}
        unpinningArtifactId={
          unpinMutation.isPending ? (unpinMutation.variables ?? null) : null
        }
      />

      <Popover
        onOpenChange={(open, eventDetails) => {
          if (!open) {
            const pendingLongPress = ignoreLongPressDismissRef.current;
            if (
              pendingLongPress &&
              eventDetails.reason === "outside-press" &&
              Date.now() <= pendingLongPress.expiresAt
            ) {
              const target = eventDetails.event?.target;
              if (
                target instanceof Node &&
                pendingLongPress.anchor.contains(target)
              ) {
                ignoreLongPressDismissRef.current = null;
                return;
              }
            }
            ignoreLongPressDismissRef.current = null;
            setInspectorState(null);
          }
        }}
        open={Boolean(inspectedArtifact)}
      >
        {inspectedArtifact ? (
          <PopoverContent
            align="start"
            anchor={activeInspector?.anchor ?? null}
            className="w-56 gap-1.5 p-2"
            data-slot="artifact-tab-inspector"
            side="bottom"
            sideOffset={6}
          >
            <PopoverTitle className="flex items-center justify-between gap-2 px-2 pt-0.5 font-medium text-muted-foreground text-xs">
              <span className="truncate">{inspectedArtifact.title}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground/75 tabular-nums">
                v{inspectedDisplayedVersion}
              </span>
            </PopoverTitle>

            {/* Version picker */}
            <fieldset className="flex flex-col gap-1 border-0 px-1 py-0.5">
              <legend className="px-1 font-medium text-[11px] text-muted-foreground/75">
                Version
              </legend>
              <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto px-0.5">
                {inspectedVersionOptions.map((ver) => {
                  const isCurrent = ver === inspectedDisplayedVersion;
                  const isLatest = ver === inspectedLatestVersion;
                  return (
                    <button
                      aria-pressed={isCurrent}
                      className={cn(
                        "inline-flex h-6 cursor-pointer items-center rounded-full px-2 text-xs tabular-nums outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
                        isCurrent
                          ? "bg-foreground/[0.11] font-medium text-foreground"
                          : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
                      )}
                      key={ver}
                      onClick={() =>
                        handleSelectVersion(inspectedArtifact.id, ver)
                      }
                      type="button"
                    >
                      v{ver}
                      {isLatest ? " · Latest" : ""}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <div className="mx-1 my-0.5 h-px bg-foreground/[0.08]" />

            {/* Visibility control (owner-only toggle, read-only badge for viewers) */}
            {isInspectedOwner ? (
              <button
                aria-label={
                  inspectedVisibility === "workspace"
                    ? "Visibility: Workspace. Click to make private."
                    : "Visibility: Private. Click to share with workspace."
                }
                className={POPOVER_ROW_CLASS}
                disabled={visibilityMutation.isPending}
                onClick={() =>
                  visibilityMutation.mutate({
                    artifactId: inspectedArtifact.id,
                    visibility:
                      inspectedVisibility === "workspace"
                        ? "private"
                        : "workspace",
                  })
                }
                type="button"
              >
                {inspectedVisibility === "workspace" ? (
                  <>
                    <IconUsers
                      aria-hidden="true"
                      className="size-4 shrink-0 text-muted-foreground"
                      stroke={1.75}
                    />
                    <span className="flex-1 truncate">Workspace</span>
                    <span className="text-[11px] text-muted-foreground">
                      Shared
                    </span>
                  </>
                ) : (
                  <>
                    <IconLock
                      aria-hidden="true"
                      className="size-4 shrink-0 text-muted-foreground"
                      stroke={1.75}
                    />
                    <span className="flex-1 truncate">Private</span>
                    <span className="text-[11px] text-muted-foreground">
                      Only you
                    </span>
                  </>
                )}
              </button>
            ) : (
              <div
                className="flex min-h-8 items-center gap-2 rounded-[8px] px-2 py-1.5 text-[13px] text-muted-foreground"
                data-slot="artifact-visibility-readonly"
              >
                {inspectedVisibility === "workspace" ? (
                  <>
                    <IconUsers
                      aria-hidden="true"
                      className="size-4 shrink-0"
                      stroke={1.75}
                    />
                    <span className="flex-1 truncate">Workspace</span>
                  </>
                ) : (
                  <>
                    <IconLock
                      aria-hidden="true"
                      className="size-4 shrink-0"
                      stroke={1.75}
                    />
                    <span className="flex-1 truncate">Private</span>
                  </>
                )}
              </div>
            )}

            {/* Refresh widget */}
            <button
              className={POPOVER_ROW_CLASS}
              onClick={() => handleRefreshArtifact(inspectedArtifact.id)}
              type="button"
            >
              <IconRefresh
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
                stroke={1.75}
              />
              <span>
                {inspectedArtifact.kind === "widget"
                  ? "Refresh widget"
                  : "Refresh artifact"}
              </span>
            </button>

            {/* Pin / Unpin tab */}
            {channelId ? (
              isInspectedPinned ? (
                <button
                  className={cn(
                    POPOVER_ROW_CLASS,
                    "text-destructive hover:bg-destructive/10 active:bg-destructive/15",
                  )}
                  disabled={unpinMutation.isPending}
                  onClick={() => {
                    unpinMutation.mutate(inspectedArtifact.id);
                    setInspectorState(null);
                  }}
                  type="button"
                >
                  <IconPinnedOff
                    aria-hidden="true"
                    className="size-4 shrink-0"
                    stroke={1.75}
                  />
                  <span>Unpin tab</span>
                </button>
              ) : (
                <button
                  className={POPOVER_ROW_CLASS}
                  disabled={pinMutation.isPending}
                  onClick={() => {
                    pinMutation.mutate(inspectedArtifact.id);
                    setInspectorState(null);
                  }}
                  type="button"
                >
                  <IconPin
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                    stroke={1.75}
                  />
                  <span>Pin to channel</span>
                </button>
              )
            ) : null}
          </PopoverContent>
        ) : null}
      </Popover>

      {effectiveActiveTab.kind === "launcher" ? (
        <ArtifactPaneLauncher
          artifacts={availableLauncherArtifacts}
          artifactsError={workspaceArtifactsQuery.isError}
          hasComputer={hasComputer}
          loadingArtifacts={workspaceArtifactsQuery.isPending}
          onRetryArtifacts={() => void workspaceArtifactsQuery.refetch()}
          onSelectArtifact={handleLauncherSelectArtifact}
          onSelectBrowser={handleLauncherSelectBrowser}
          onSelectTerminal={handleLauncherSelectTerminal}
          retryingArtifacts={workspaceArtifactsQuery.isFetching}
        />
      ) : effectiveActiveTab.kind === "browser" ||
        effectiveActiveTab.kind === "terminal" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {agentId ? (
            <ComputerViewPanel
              agentId={agentId}
              name={channelName}
              view={effectiveActiveTab.kind}
            />
          ) : null}
        </div>
      ) : null}

      <ArtifactLinkProvider onOpenArtifact={handleSelectArtifactTab}>
        {syncedPool.entries.map((entry) => (
          <ArtifactTabInstance
            artifactId={entry.id}
            channelId={channelId}
            isActive={effectiveActiveArtifactId === entry.id}
            key={entry.id}
            onDeleted={handleDeleted}
            onMetadataUpdated={handleMetadataUpdated}
            onVersionBump={handleVersionBump}
            pinnedVersion={effectivePerChannel.versionPicks[entry.id]}
            reloadKey={effectivePerChannel.reloadCounts[entry.id] ?? 0}
            sendToChannel={sendToChannel}
          />
        ))}
      </ArtifactLinkProvider>
    </div>
  );
}
