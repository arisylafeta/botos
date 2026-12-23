import {
  IconDeviceDesktop,
  IconLock,
  IconPin,
  IconPinnedOff,
  IconRefresh,
  IconUsers,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { ShimmerBar } from "@/components/liquid";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
} from "@/lib/artifacts";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { cn } from "@/lib/utils";
import { ArtifactIcon } from "./artifact-icon";
import { ArtifactWidgetFrame } from "./artifact-widget-frame";
import type { SendToChannelFn } from "./widget-bridge";

/** Shared detail-pane sizing constants for the Computer view and unified Artifact Pane. */
export const SCREEN_PANEL_WIDTH = 360;
export const ARTIFACT_PANEL_DEFAULT_WIDTH = 520;
export const ARTIFACT_PANEL_MIN_WIDTH = 380;
export const ARTIFACT_PANEL_MAX_WIDTH = 820;
export const ARTIFACT_PANEL_WIDTH_STORAGE_KEY = "supabots.artifactPane.width";

export type ArtifactPaneActiveTab =
  | { kind: "computer" }
  | { kind: "artifact"; artifactId: string };

export type ArtifactPaneProps = {
  channelId: string;
  channelName?: string;
  agentId?: string;
  pinnedArtifacts: readonly ArtifactSummary[];
  activeTab: ArtifactPaneActiveTab;
  onSelectComputer: () => void;
  onSelectArtifact: (artifactId: string) => void;
  onClose: () => void;
  sendToChannel?: SendToChannelFn;
};

const TAB_BASE_CLASS =
  "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full text-[13px] leading-5 outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)";

const TAB_ACTIVE_CLASS =
  "bg-foreground/[0.11] px-3 py-1 font-medium text-foreground";

const TAB_INACTIVE_CLASS =
  "px-2.5 py-1 font-normal text-muted-foreground hover:text-foreground/90";

const QUIET_ICON_BUTTON_CLASS =
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:opacity-40";

/**
 * Top tab strip for the unified Artifact Pane:
 * - Always offers the Computer tab (when the channel has a Bot) preserving existing
 *   LiveScreen / BotBrowser / LiveTerminal 100% intact.
 * - Lists every artifact pinned to the current channel (plus the active unpinned artifact if open).
 * - Close button sits cleanly on the right edge of the single header bar.
 */
export function ArtifactPaneHeader({
  hasComputer,
  tabs,
  activeTab,
  onSelectComputer,
  onSelectArtifact,
  onClose,
}: {
  hasComputer: boolean;
  tabs: readonly ArtifactSummary[];
  activeTab: ArtifactPaneActiveTab;
  onSelectComputer: () => void;
  onSelectArtifact: (artifactId: string) => void;
  onClose: () => void;
}) {
  return (
    <div
      className="flex h-11 shrink-0 items-center justify-between gap-2 border-sidebar-border/60 border-b pr-2 pl-2.5"
      data-slot="detail-pane-header"
    >
      <div
        aria-label="Artifact pane tabs"
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-slot="detail-pane-title"
        role="tablist"
      >
        {hasComputer ? (
          <button
            aria-selected={activeTab.kind === "computer"}
            className={cn(
              TAB_BASE_CLASS,
              activeTab.kind === "computer"
                ? TAB_ACTIVE_CLASS
                : TAB_INACTIVE_CLASS,
            )}
            onClick={onSelectComputer}
            role="tab"
            type="button"
          >
            <IconDeviceDesktop
              aria-hidden="true"
              className="size-[15px] shrink-0"
              stroke={1.75}
            />
            <span>Computer</span>
          </button>
        ) : null}

        {tabs.map((item) => {
          const selected =
            activeTab.kind === "artifact" && activeTab.artifactId === item.id;
          return (
            <button
              aria-selected={selected}
              className={cn(
                TAB_BASE_CLASS,
                "max-w-[11.5rem]",
                selected ? TAB_ACTIVE_CLASS : TAB_INACTIVE_CLASS,
              )}
              key={item.id}
              onClick={() => onSelectArtifact(item.id)}
              role="tab"
              title={item.title}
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
          );
        })}
      </div>

      <button
        aria-label="Close artifact pane"
        className={QUIET_ICON_BUTTON_CLASS}
        onClick={onClose}
        type="button"
      >
        <IconX aria-hidden="true" className="size-4" stroke={1.75} />
      </button>
    </div>
  );
}

/**
 * Unified tabbed Artifact Pane hosting both the native Computer/Browser view and
 * persistent workspace Artifacts (hardened sandboxed HTML Widgets, plus Doc/Sheet previews).
 */
export function ArtifactPane({
  channelId,
  channelName,
  agentId,
  pinnedArtifacts,
  activeTab,
  onSelectComputer,
  onSelectArtifact,
  onClose,
  sendToChannel,
}: ArtifactPaneProps) {
  const queryClient = useQueryClient();
  const { data: currentUser } = useQuery(currentUserQueryOptions());

  const activeArtifactId =
    activeTab.kind === "artifact" ? activeTab.artifactId : null;

  // Per-artifact pinned historical version selection (`undefined` = follow latest),
  // live bumped version override, and reload counter — all keyed to `activeArtifactId`
  // so switching tabs resets cleanly without an extra effect.
  const [versionPick, setVersionPick] = useState<{
    artifactId: string;
    version: number;
  } | null>(null);
  const [liveVersionBump, setLiveVersionBump] = useState<{
    artifactId: string;
    version: number;
  } | null>(null);
  const [reloadState, setReloadState] = useState<{
    artifactId: string;
    count: number;
  }>({ artifactId: "", count: 0 });

  const selectedVersion =
    activeArtifactId && versionPick?.artifactId === activeArtifactId
      ? versionPick.version
      : undefined;
  const liveLatestVersion =
    activeArtifactId && liveVersionBump?.artifactId === activeArtifactId
      ? liveVersionBump.version
      : undefined;
  const reloadKey =
    activeArtifactId && reloadState.artifactId === activeArtifactId
      ? reloadState.count
      : 0;

  const artifactQuery = useQuery({
    ...artifactDetailQueryOptions(activeArtifactId ?? "", selectedVersion),
    enabled: Boolean(activeArtifactId),
  });

  const snapshot = artifactQuery.data;
  const latestVersion = Math.max(
    snapshot?.latestVersion ?? 1,
    liveLatestVersion ?? 1,
  );
  const displayedVersion = selectedVersion ?? latestVersion;

  const isPinned = useMemo(
    () =>
      activeArtifactId !== null &&
      pinnedArtifacts.some((item) => item.id === activeArtifactId),
    [activeArtifactId, pinnedArtifacts],
  );

  // Include the currently open artifact in the tab strip even if it is not pinned.
  const tabs = useMemo(() => {
    if (!activeArtifactId || isPinned) return pinnedArtifacts;
    if (!snapshot || snapshot.id !== activeArtifactId) return pinnedArtifacts;
    return [...pinnedArtifacts, snapshot];
  }, [activeArtifactId, isPinned, pinnedArtifacts, snapshot]);

  const isOwner = Boolean(
    currentUser?.id && snapshot && snapshot.ownerUserId === currentUser.id,
  );

  const visibilityMutation = useMutation({
    mutationFn: (next: ArtifactVisibility) => {
      if (!activeArtifactId) throw new Error("No active artifact.");
      return updateArtifactMetadata(activeArtifactId, { visibility: next });
    },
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
    mutationFn: () => {
      if (!activeArtifactId) throw new Error("No active artifact.");
      return unpinArtifact(activeArtifactId, channelId);
    },
    onSuccess: () => {
      const remaining = pinnedArtifacts.filter(
        (item) => item.id !== activeArtifactId,
      );
      if (channelId) {
        void queryClient.invalidateQueries({
          queryKey: artifactKeys.channelPins(channelId),
        });
      }
      const fallback = remaining[0];
      if (fallback) {
        onSelectArtifact(fallback.id);
      } else if (agentId) {
        onSelectComputer();
      } else {
        onClose();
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
    mutationFn: () => {
      if (!activeArtifactId) throw new Error("No active artifact.");
      return pinArtifact(activeArtifactId, channelId, pinnedArtifacts.length);
    },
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
    (nextVersion: number) => {
      if (!activeArtifactId) return;
      setLiveVersionBump((prev) =>
        prev &&
        prev.artifactId === activeArtifactId &&
        prev.version >= nextVersion
          ? prev
          : { artifactId: activeArtifactId, version: nextVersion },
      );
      if (channelId) {
        void queryClient.invalidateQueries({
          queryKey: artifactKeys.channelPins(channelId),
        });
      }
      void queryClient.invalidateQueries({
        queryKey: artifactKeys.detail(activeArtifactId),
      });
    },
    [activeArtifactId, channelId, queryClient],
  );

  const handleMetadataUpdated = useCallback(
    (_meta: ArtifactSyncMetadata) => {
      if (channelId) {
        void queryClient.invalidateQueries({
          queryKey: artifactKeys.channelPins(channelId),
        });
      }
      if (activeArtifactId) {
        void queryClient.invalidateQueries({
          queryKey: artifactKeys.detail(activeArtifactId),
        });
      }
    },
    [activeArtifactId, channelId, queryClient],
  );

  const handleDeleted = useCallback(() => {
    if (channelId) {
      void queryClient.invalidateQueries({
        queryKey: artifactKeys.channelPins(channelId),
      });
    }
    if (agentId) {
      onSelectComputer();
    } else {
      onClose();
    }
  }, [agentId, channelId, onClose, onSelectComputer, queryClient]);

  const versionOptions = useMemo(() => {
    const list: number[] = [];
    for (let v = latestVersion; v >= 1; v -= 1) {
      list.push(v);
    }
    return list;
  }, [latestVersion]);

  const handleRefresh = () => {
    if (!activeArtifactId) return;
    setReloadState((prev) => ({
      artifactId: activeArtifactId,
      count: prev.artifactId === activeArtifactId ? prev.count + 1 : 1,
    }));
    void queryClient.invalidateQueries({
      queryKey: artifactKeys.detail(activeArtifactId, selectedVersion),
    });
  };

  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col bg-sidebar"
      data-slot="artifact-pane"
    >
      <ArtifactPaneHeader
        activeTab={activeTab}
        hasComputer={Boolean(agentId)}
        onClose={onClose}
        onSelectArtifact={onSelectArtifact}
        onSelectComputer={onSelectComputer}
        tabs={tabs}
      />

      {activeTab.kind === "computer" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {agentId ? (
            <ComputerViewPanel agentId={agentId} name={channelName} />
          ) : null}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Artifact Controls Bar */}
          <div
            className="flex h-10 shrink-0 items-center justify-between gap-2 border-sidebar-border/50 border-b px-2.5"
            data-slot="artifact-pane-controls"
          >
            <div className="flex min-w-0 items-center gap-1">
              <Select
                onValueChange={(value) => {
                  if (!value || !activeArtifactId) return;
                  const parsed = Number.parseInt(value, 10);
                  if (!Number.isInteger(parsed) || parsed < 1) return;
                  setVersionPick(
                    parsed === latestVersion
                      ? null
                      : { artifactId: activeArtifactId, version: parsed },
                  );
                }}
                value={String(displayedVersion)}
              >
                <SelectTrigger
                  aria-label="Artifact version"
                  className="h-7 gap-1 px-2 text-xs tabular-nums"
                  size="sm"
                  variant="ghost"
                >
                  <SelectValue>
                    <span className="tabular-nums">v{displayedVersion}</span>
                  </SelectValue>
                </SelectTrigger>
                <SelectContent align="start">
                  {versionOptions.map((ver) => (
                    <SelectItem
                      className="tabular-nums"
                      key={ver}
                      value={String(ver)}
                    >
                      v{ver}
                      {ver === latestVersion ? " (Latest)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {snapshot ? (
                isOwner ? (
                  <button
                    aria-label={
                      snapshot.visibility === "workspace"
                        ? "Visibility: Workspace. Click to make private."
                        : "Visibility: Private. Click to share with workspace."
                    }
                    className={cn(
                      "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2 font-medium text-xs outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:opacity-50",
                      snapshot.visibility === "workspace"
                        ? "text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    disabled={visibilityMutation.isPending}
                    onClick={() =>
                      visibilityMutation.mutate(
                        snapshot.visibility === "workspace"
                          ? "private"
                          : "workspace",
                      )
                    }
                    type="button"
                  >
                    {snapshot.visibility === "workspace" ? (
                      <>
                        <IconUsers
                          aria-hidden="true"
                          className="size-3.5"
                          stroke={1.75}
                        />
                        <span>Workspace</span>
                      </>
                    ) : (
                      <>
                        <IconLock
                          aria-hidden="true"
                          className="size-3.5"
                          stroke={1.75}
                        />
                        <span>Private</span>
                      </>
                    )}
                  </button>
                ) : (
                  <span className="inline-flex h-7 items-center gap-1.5 rounded-full px-2 font-medium text-muted-foreground text-xs">
                    {snapshot.visibility === "workspace" ? (
                      <>
                        <IconUsers
                          aria-hidden="true"
                          className="size-3.5"
                          stroke={1.75}
                        />
                        <span>Workspace</span>
                      </>
                    ) : (
                      <>
                        <IconLock
                          aria-hidden="true"
                          className="size-3.5"
                          stroke={1.75}
                        />
                        <span>Private</span>
                      </>
                    )}
                  </span>
                )
              ) : null}
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              <button
                aria-label="Reload artifact"
                className={QUIET_ICON_BUTTON_CLASS}
                onClick={handleRefresh}
                type="button"
              >
                <IconRefresh
                  aria-hidden="true"
                  className="size-[15px]"
                  stroke={1.75}
                />
              </button>
              {channelId ? (
                isPinned ? (
                  <button
                    aria-label="Unpin tab"
                    className={QUIET_ICON_BUTTON_CLASS}
                    disabled={unpinMutation.isPending}
                    onClick={() => unpinMutation.mutate()}
                    type="button"
                  >
                    <IconPinnedOff
                      aria-hidden="true"
                      className="size-[15px]"
                      stroke={1.75}
                    />
                  </button>
                ) : (
                  <button
                    aria-label="Pin tab to channel"
                    className={QUIET_ICON_BUTTON_CLASS}
                    disabled={pinMutation.isPending}
                    onClick={() => pinMutation.mutate()}
                    type="button"
                  >
                    <IconPin
                      aria-hidden="true"
                      className="size-[15px]"
                      stroke={1.75}
                    />
                  </button>
                )
              ) : null}
            </div>
          </div>

          {/* Artifact Content Area */}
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
              pinnedVersion={selectedVersion}
              reloadKey={reloadKey}
              sendToChannel={sendToChannel}
              snapshot={snapshot}
              title={snapshot.title}
            />
          ) : snapshot ? (
            <div
              className="min-h-0 flex-1 overflow-y-auto bg-background p-4"
              data-slot="artifact-source-preview"
            >
              <pre className="whitespace-pre-wrap break-words font-mono text-foreground/90 text-xs leading-relaxed">
                {snapshot.sourceText}
              </pre>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
