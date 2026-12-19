import {
  IconActivity,
  IconBrowser,
  IconChevronDown,
  IconCode,
  IconExternalLink,
  IconFileText,
  IconMessageCircle,
  IconMicrophone,
  IconMicrophoneOff,
  IconPhoto,
  IconSettings,
  IconStack2,
  IconTool,
  IconVolume,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { Pill, type PillTone } from "@/components/liquid";
import { cn } from "@/lib/utils";
import type {
  LiveTranscriptEntry,
  LiveVisualArtifact,
  LiveVoiceState,
} from "@/lib/voice/live";

export type StageSidebarTab = "chat" | "stage" | "activity" | "settings";

export type StageActivityEntry = {
  id: string;
  kind: "tool" | "commentary";
  label: string;
  timestamp: string;
};

export type StageSidebarBotOption = {
  id: string;
  name: string;
};

export type StageSidebarProps = {
  open: boolean;
  onClose: () => void;
  reducedMotion?: boolean;
  // Chat (live transcript) tab
  transcript: LiveTranscriptEntry[];
  botName?: string;
  onClearTranscript?: () => void;
  // Stage tab
  stageHistory: LiveVisualArtifact[];
  activeArtifactId: string | null;
  onSelectArtifact: (artifact: LiveVisualArtifact) => void;
  // Activity tab
  activity: StageActivityEntry[];
  // Settings tab
  bots: StageSidebarBotOption[];
  botsLoading: boolean;
  selectedBotId: string;
  onSelectBot: (botId: string) => void;
  isCallActive: boolean;
  brainModelLabel: string;
  isBrainActive: boolean;
  voiceState: LiveVoiceState;
  muted: boolean;
  onOpenSharedChat: () => void;
};

const KIND_META: Record<
  LiveVisualArtifact["kind"],
  { label: string; icon: typeof IconBrowser }
> = {
  html: { label: "HTML", icon: IconBrowser },
  svg: { label: "SVG", icon: IconPhoto },
  markdown: { label: "Markdown", icon: IconFileText },
  code: { label: "Code", icon: IconCode },
};

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getAudioStatus(
  isCallActive: boolean,
  muted: boolean,
  voiceState: LiveVoiceState,
): { label: string; tone: PillTone } {
  if (voiceState === "ERROR") {
    return { label: "Disconnected", tone: "danger" };
  }
  if (!isCallActive) {
    return { label: "Standby", tone: "neutral" };
  }
  if (muted) {
    return { label: "Mic muted", tone: "warning" };
  }
  return { label: "Live audio", tone: "success" };
}

export function StageSidebar({
  open,
  onClose,
  reducedMotion = false,
  transcript,
  botName,
  onClearTranscript,
  stageHistory,
  activeArtifactId,
  onSelectArtifact,
  activity,
  bots,
  botsLoading,
  selectedBotId,
  onSelectBot,
  isCallActive,
  brainModelLabel,
  isBrainActive,
  voiceState,
  muted,
  onOpenSharedChat,
}: StageSidebarProps) {
  const [activeTab, setActiveTab] = useState<StageSidebarTab>("chat");
  const scrollBodyRef = useRef<HTMLDivElement | null>(null);

  const lastEntry = transcript[transcript.length - 1];
  const lastTranscriptKey = lastEntry
    ? `${lastEntry.seq}:${lastEntry.text.length}`
    : "empty";

  useEffect(() => {
    if (activeTab !== "chat" || !open) return;
    if (lastTranscriptKey === "empty") return;
    const container = scrollBodyRef.current;
    if (!container) return;
    container.scrollTo({
      top: container.scrollHeight,
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [activeTab, lastTranscriptKey, open, reducedMotion]);

  const audioStatus = getAudioStatus(isCallActive, muted, voiceState);
  const displayBotName = botName?.trim() || "Bot";

  const tabs: Array<{
    id: StageSidebarTab;
    label: string;
    count?: number;
  }> = [
    {
      id: "chat",
      label: "Chat",
      ...(transcript.length > 0 ? { count: transcript.length } : {}),
    },
    {
      id: "stage",
      label: "Stage",
      ...(stageHistory.length > 0 ? { count: stageHistory.length } : {}),
    },
    {
      id: "activity",
      label: "Activity",
      ...(activity.length > 0 ? { count: activity.length } : {}),
    },
    { id: "settings", label: "Settings" },
  ];

  return (
    <>
      {/* Mobile backdrop scrim */}
      <button
        aria-label="Close details panel"
        className={cn(
          "fixed inset-0 z-20 bg-black/30 backdrop-blur-[2px] md:hidden",
          !reducedMotion && "transition-opacity duration-200",
          open ? "opacity-100" : "pointer-events-none opacity-0",
        )}
        onClick={onClose}
        tabIndex={open ? 0 : -1}
        type="button"
      />

      {/* Full-height floating Liquid Glass panel */}
      <aside
        aria-hidden={!open}
        aria-label="Call details"
        className={cn(
          "fixed inset-y-4 right-4 z-30 flex w-[min(21.5rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl bg-popover/90 text-popover-foreground shadow-2xl ring-1 ring-white/15 backdrop-blur-xl dark:bg-popover/92 dark:ring-white/10",
          !reducedMotion && "transition-all duration-250 ease-out",
          open
            ? "translate-x-0 opacity-100"
            : "pointer-events-none translate-x-[calc(100%+1.5rem)] opacity-0",
        )}
      >
        {/* Header: 4 pill tabs + circular close */}
        <div className="flex shrink-0 items-center justify-between gap-1.5 border-border/60 border-b px-2.5 py-2.5">
          <div
            aria-label="Details sections"
            className="flex min-w-0 items-center gap-0.5"
            role="tablist"
          >
            {tabs.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  aria-selected={selected}
                  className={cn(
                    "inline-flex h-7 items-center gap-1 rounded-full px-2 font-medium text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "bg-surface-selected text-foreground"
                      : "text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                  )}
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  role="tab"
                  tabIndex={open ? 0 : -1}
                  type="button"
                >
                  <span>{tab.label}</span>
                  {tab.count !== undefined ? (
                    <span className="text-[11px] opacity-65 tabular-nums">
                      {tab.count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <button
            aria-label="Close sidebar"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onClose}
            tabIndex={open ? 0 : -1}
            type="button"
          >
            <IconX className="size-4" />
          </button>
        </div>

        {/* Tab body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-3" ref={scrollBodyRef}>
          {activeTab === "chat" ? (
            transcript.length === 0 ? (
              <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 px-4 text-center">
                <IconMessageCircle className="size-6 text-muted-foreground/60" />
                <p className="font-medium text-foreground text-sm">
                  Live transcript
                </p>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  Start a call — live conversation will appear here as you talk.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {onClearTranscript ? (
                  <div className="flex items-center justify-end">
                    <button
                      className="inline-flex h-6 items-center rounded-full px-2.5 font-medium text-[11px] text-muted-foreground transition-colors outline-none hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={onClearTranscript}
                      tabIndex={open ? 0 : -1}
                      type="button"
                    >
                      Clear
                    </button>
                  </div>
                ) : null}

                <ol className="flex flex-col gap-2.5 pb-2">
                  {transcript.map((entry) => {
                    const isUser = entry.role === "user";
                    return (
                      <li
                        className={cn(
                          "flex flex-col gap-1",
                          isUser ? "items-end" : "items-start",
                        )}
                        key={entry.seq}
                      >
                        {!isUser ? (
                          <span className="px-1 font-medium text-[11px] text-muted-foreground">
                            {displayBotName}
                          </span>
                        ) : null}
                        <div
                          className={cn(
                            "max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-foreground text-sm leading-relaxed",
                            isUser
                              ? "rounded-br-sm bg-primary/15"
                              : "rounded-bl-sm bg-muted/60",
                          )}
                        >
                          {entry.text}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )
          ) : null}
          {activeTab === "stage" ? (
            stageHistory.length === 0 ? (
              <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 px-4 text-center">
                <IconStack2 className="size-6 text-muted-foreground/60" />
                <p className="font-medium text-foreground text-sm">
                  No stage visuals yet
                </p>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  Diagrams, comparisons, and code presented during this call
                  appear here so you can revisit them anytime.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                {stageHistory.map((item) => {
                  const isActive = item.id === activeArtifactId;
                  const meta = KIND_META[item.kind];
                  const KindIcon = meta.icon;
                  const time = formatShortTime(item.updatedAt);

                  return (
                    <button
                      className={cn(
                        "group flex w-full flex-col gap-1 rounded-xl px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isActive
                          ? "bg-surface-selected ring-1 ring-ring/40"
                          : "hover:bg-surface-hover",
                      )}
                      key={item.id}
                      onClick={() => onSelectArtifact(item)}
                      tabIndex={open ? 0 : -1}
                      type="button"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-2">
                          <KindIcon className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="truncate font-medium text-foreground text-sm">
                            {item.title}
                          </span>
                        </span>
                        {time ? (
                          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                            {time}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center justify-between gap-2 pl-5.5">
                        <span className="text-muted-foreground text-xs">
                          {item.kind === "code" && item.language
                            ? `${meta.label} · ${item.language}`
                            : meta.label}
                        </span>
                        {isActive ? (
                          <span className="font-medium text-[11px] text-ring">
                            On stage
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            )
          ) : null}

          {activeTab === "activity" ? (
            activity.length === 0 ? (
              <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 px-4 text-center">
                <IconActivity className="size-6 text-muted-foreground/60" />
                <p className="font-medium text-foreground text-sm">
                  No activity yet
                </p>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  Tool runs and spoken commentary beats stream here live as your
                  Bot works.
                </p>
              </div>
            ) : (
              <ol className="flex flex-col gap-1.5">
                {activity.map((entry) => {
                  const time = formatShortTime(entry.timestamp);
                  return (
                    <li
                      className="flex items-start gap-2.5 rounded-xl px-2.5 py-2 text-xs"
                      key={entry.id}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full",
                          entry.kind === "tool"
                            ? "bg-surface-selected text-ring"
                            : "bg-muted text-muted-foreground",
                        )}
                      >
                        {entry.kind === "tool" ? (
                          <IconTool className="size-3" />
                        ) : (
                          <IconMessageCircle className="size-3" />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-foreground leading-snug">
                          {entry.label}
                        </p>
                      </div>
                      {time ? (
                        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                          {time}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            )
          ) : null}

          {activeTab === "settings" ? (
            <div className="flex flex-col gap-4 p-1">
              {/* Bot selector */}
              <div className="flex flex-col gap-1.5">
                <label
                  className="font-medium text-muted-foreground text-xs"
                  htmlFor="stage-sidebar-bot-select"
                >
                  Active Bot
                </label>
                <div className="relative">
                  <select
                    className="h-9 w-full appearance-none rounded-full border border-border/70 bg-background/70 pr-8 pl-3.5 font-medium text-foreground text-sm outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                    disabled={isCallActive || botsLoading || bots.length === 0}
                    id="stage-sidebar-bot-select"
                    onChange={(event) => onSelectBot(event.target.value)}
                    tabIndex={open ? 0 : -1}
                    value={selectedBotId}
                  >
                    {bots.length === 0 ? (
                      <option value="">
                        {botsLoading ? "Loading Bots…" : "No Bots"}
                      </option>
                    ) : (
                      bots.map((bot) => (
                        <option key={bot.id} value={bot.id}>
                          {bot.name}
                        </option>
                      ))
                    )}
                  </select>
                  <IconChevronDown
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 right-3 size-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                </div>
                {isCallActive ? (
                  <p className="text-[11px] text-muted-foreground">
                    End the current call to switch Bots.
                  </p>
                ) : null}
              </div>

              {/* Brain model */}
              <div className="flex items-center justify-between gap-2 rounded-xl bg-muted/50 px-3 py-2.5">
                <div className="flex items-center gap-2 text-muted-foreground text-xs">
                  <IconSettings className="size-3.5" />
                  <span>Brain</span>
                </div>
                <Pill
                  className="h-6 px-2.5 text-xs"
                  dot={isBrainActive}
                  tone={isBrainActive ? "accent" : "neutral"}
                >
                  {brainModelLabel}
                </Pill>
              </div>

              {/* Audio status */}
              <div className="flex items-center justify-between gap-2 rounded-xl bg-muted/50 px-3 py-2.5">
                <div className="flex items-center gap-2 text-muted-foreground text-xs">
                  {muted ? (
                    <IconMicrophoneOff className="size-3.5" />
                  ) : isCallActive ? (
                    <IconVolume className="size-3.5" />
                  ) : (
                    <IconMicrophone className="size-3.5" />
                  )}
                  <span>Audio</span>
                </div>
                <Pill
                  className="h-6 px-2.5 text-xs"
                  dot
                  tone={audioStatus.tone}
                >
                  {audioStatus.label}
                </Pill>
              </div>

              {/* Link to shared 1-on-1 chat */}
              <div className="pt-1">
                <button
                  className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-full border border-border/70 bg-background/70 px-4 font-medium text-foreground text-xs transition-colors outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={onOpenSharedChat}
                  tabIndex={open ? 0 : -1}
                  type="button"
                >
                  <IconExternalLink className="size-3.5" />
                  <span>Open 1-on-1 chat</span>
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </aside>
    </>
  );
}
