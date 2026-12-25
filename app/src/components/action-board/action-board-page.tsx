import type { ResolveActionCardInput } from "@openbot/shared/action-card";
import { IconCheck, IconChevronRight, IconStack2 } from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ArtifactIcon } from "@/components/artifacts/artifact-icon";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  SidebarToggle,
  useSidebarToggleVisible,
} from "@/components/layout/sidebar-toggle";
import { SecondaryGlassButton } from "@/components/liquid";
import {
  actionCardsQueryOptions,
  type LiveSteerState,
  useActionCardStream,
  useResolveActionCard,
  useSteerActionCard,
} from "@/lib/action-cards";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import {
  type ArtifactSummary,
  workspaceArtifactsQueryOptions,
} from "@/lib/artifacts";
import { artifactKindLabel } from "@/lib/artifacts/kind-label";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { cn } from "@/lib/utils";
import {
  ActionCard,
  type ActionCardBotMeta,
  type ActionCardWithBackgroundAgent,
} from "./action-card";
import { HomeComposer } from "./home-composer";
import "./action-board.css";

export type BoardFilter =
  | "all"
  | "needs_you"
  | "review"
  | "blocked"
  | "failed"
  | "done";

const FILTER_TABS: { id: BoardFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "needs_you", label: "Needs You" },
  { id: "review", label: "Review" },
  { id: "blocked", label: "Blocked" },
  { id: "done", label: "Done" },
];

export function matchesBoardFilter(
  card: ActionCardWithBackgroundAgent,
  filter: BoardFilter,
): boolean {
  switch (filter) {
    case "all":
      return card.status !== "done";
    case "needs_you":
      return card.status === "needs_you";
    case "review":
      return card.status !== "done" && card.stopReason === "review";
    case "blocked":
      return (
        card.status !== "done" &&
        (card.stopReason === "blocked" || card.stopReason === "stalled")
      );
    case "failed":
      return card.status === "failed" || card.stopReason === "failed";
    case "done":
      return card.status === "done";
  }
}

function formatHeroDate(date: Date): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
    }).format(date);
  } catch {
    return date.toDateString();
  }
}

export function formatHomeGreeting(date: Date, userName?: string): string {
  const hour = date.getHours();
  const firstName = userName?.trim().split(/\s+/)[0] ?? "";
  let base: string;
  if (hour >= 5 && hour <= 11) {
    base = "Let's get cooking";
  } else if (hour >= 12 && hour <= 17) {
    base = "What's up";
  } else if (hour >= 18 && hour <= 22) {
    base = "Let's get to work";
  } else {
    base = "Late night session";
  }
  return firstName ? `${base}, ${firstName}` : base;
}

export interface ActionBoardViewProps {
  cards: ActionCardWithBackgroundAgent[];
  bots?: readonly AgentProfile[];
  botsById: Record<string, ActionCardBotMeta>;
  botsLoading?: boolean;
  botsError?: string | null;
  onRetryBots?: () => void;
  busyBotIds?: ReadonlySet<string>;
  artifacts?: readonly ArtifactSummary[];
  artifactsLoading?: boolean;
  artifactsError?: string | null;
  onRetryArtifacts?: () => void;
  liveSteers: Record<string, LiveSteerState>;
  initialCardId?: string;
  isLoading?: boolean;
  errorMessage?: string | null;
  onRetryCards?: () => void;
  resolvingCardId?: string | null;
  showSidebarToggle?: boolean;
  isPagesOpen?: boolean;
  onTogglePages?: () => void;
  onOpenArtifact?: (artifactId: string) => void;
  onResolve: (cardId: string, input: ResolveActionCardInput) => void;
  onSteer: (cardId: string, prompt: string) => void;
  onOpenChat?: (channelId: string) => void;
  onOpenMissionControl?: () => void;
  onOpenBotChat?: (botId: string) => void;
  onOpenVoice?: () => void;
  composerSlot?: ReactNode;
  toast?: string | null;
  userName?: string;
  now?: Date;
}

export function ActionBoardView({
  cards,
  bots,
  botsById,
  botsLoading = false,
  botsError = null,
  onRetryBots,
  busyBotIds,
  artifacts = [],
  artifactsLoading = false,
  artifactsError = null,
  onRetryArtifacts,
  liveSteers,
  initialCardId,
  isLoading = false,
  errorMessage = null,
  onRetryCards,
  resolvingCardId = null,
  showSidebarToggle = false,
  isPagesOpen = false,
  onTogglePages,
  onOpenArtifact,
  onResolve,
  onSteer,
  onOpenChat,
  onOpenMissionControl,
  onOpenBotChat,
  onOpenVoice,
  composerSlot,
  toast = null,
  userName,
  now,
}: ActionBoardViewProps) {
  const [filter, setFilter] = useState<BoardFilter>("all");
  const scrolledCardRef = useRef<string | null>(null);

  // If deep-linked to a resolved card, switch to the "done" tab so it is visible.
  useEffect(() => {
    if (!initialCardId) return;
    const target = cards.find((c) => c.id === initialCardId);
    if (target?.status === "done" && filter === "all") {
      setFilter("done");
    }
  }, [initialCardId, cards, filter]);

  // Smoothly scroll the deep-linked card into view once rendered.
  useEffect(() => {
    if (!initialCardId || scrolledCardRef.current === initialCardId) return;
    const target = cards.find((c) => c.id === initialCardId);
    if (!target || !matchesBoardFilter(target, filter)) return;
    const el = document.querySelector<HTMLElement>(
      `[data-card-id="${CSS.escape ? CSS.escape(initialCardId) : initialCardId}"]`,
    );
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      scrolledCardRef.current = initialCardId;
    }
  }, [initialCardId, cards, filter]);

  const filterCounts = useMemo(() => {
    const out: Record<BoardFilter, number> = {
      all: 0,
      needs_you: 0,
      review: 0,
      blocked: 0,
      failed: 0,
      done: 0,
    };
    for (const card of cards) {
      if (matchesBoardFilter(card, "all")) out.all += 1;
      if (matchesBoardFilter(card, "needs_you")) out.needs_you += 1;
      if (matchesBoardFilter(card, "review")) out.review += 1;
      if (matchesBoardFilter(card, "blocked")) out.blocked += 1;
      if (matchesBoardFilter(card, "failed")) out.failed += 1;
      if (matchesBoardFilter(card, "done")) out.done += 1;
    }
    return out;
  }, [cards]);

  const visibleCards = useMemo(
    () => cards.filter((card) => matchesBoardFilter(card, filter)),
    [cards, filter],
  );

  const recentArtifacts = useMemo(() => artifacts.slice(0, 4), [artifacts]);
  const liveBots = useMemo(() => (bots ?? []).slice(0, 4), [bots]);
  const effectiveNow = useMemo(() => now ?? new Date(), [now]);
  const heroDateLabel = useMemo(
    () => formatHeroDate(effectiveNow),
    [effectiveNow],
  );
  const greetingLabel = useMemo(
    () => formatHomeGreeting(effectiveNow, userName),
    [effectiveNow, userName],
  );

  const composer = composerSlot ?? (
    <HomeComposer
      bots={bots}
      onOpenBotChat={onOpenBotChat}
      onOpenVoice={onOpenVoice}
    />
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {/* Minimal Top Bar */}
      <header className="flex min-h-14 shrink-0 items-center justify-between gap-3 px-4 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] pb-2 md:h-14 md:px-6 md:py-0">
        <div className="flex min-w-0 items-center gap-2">
          {showSidebarToggle ? <SidebarToggle /> : null}
        </div>

        {onTogglePages ? (
          <SecondaryGlassButton
            aria-label={isPagesOpen ? "Close Pages" : "Open Pages"}
            aria-pressed={isPagesOpen}
            className="h-8 gap-1.5 rounded-full px-3 text-xs"
            onClick={onTogglePages}
            size="sm"
          >
            <IconStack2 aria-hidden="true" className="size-3.5" stroke={1.75} />
            <span>Pages</span>
          </SecondaryGlassButton>
        ) : (
          <div />
        )}
      </header>

      {/* Spatial OS Desktop Grid */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1160px] px-4 pb-6 sm:px-6">
          {/* Home Greeting + Date Hero */}
          <div className="pt-4 pb-2 md:pt-8 md:pb-3">
            <p className="m-0 text-[12.5px] font-medium text-muted-foreground">
              {heroDateLabel}
            </p>
            <h1 className="m-0 mt-0.5 text-[26px] leading-tight font-semibold tracking-[-0.025em] text-foreground md:text-[30px]">
              {greetingLabel}
            </h1>
          </div>

          <div className="grid w-full grid-cols-1 items-start gap-5 pt-2 lg:grid-cols-[minmax(0,1.25fr)_minmax(280px,0.75fr)] lg:gap-6">
            {/* Left Column — Action Deck */}
            <div className="flex min-w-0 flex-col gap-2.5">
              <div
                aria-label="Filter action cards"
                className="flex flex-wrap items-center gap-1"
                role="tablist"
              >
                {FILTER_TABS.map((tab) => {
                  const active = filter === tab.id;
                  const count = filterCounts[tab.id];
                  return (
                    <button
                      aria-selected={active}
                      className={cn(
                        "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:min-h-11",
                        active
                          ? "liquid-surface text-foreground backdrop-blur-md"
                          : "text-foreground/90 drop-shadow-[0_1px_2px_rgba(0,0,0,0.28)] hover:bg-foreground/[0.08] hover:text-foreground dark:drop-shadow-[0_1px_3px_rgba(0,0,0,0.65)]",
                      )}
                      key={tab.id}
                      onClick={() => setFilter(tab.id)}
                      role="tab"
                      type="button"
                    >
                      <span>{tab.label}</span>
                      {count > 0 ? (
                        <span className="font-mono text-[10.5px] tabular-nums opacity-65">
                          {count}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>

              {errorMessage ? (
                <div
                  className="liquid-surface flex items-center justify-between gap-3 rounded-[16px] border-destructive/30 px-4 py-3.5 text-[13px] text-destructive backdrop-blur-md"
                  role="alert"
                >
                  <span className="min-w-0">{errorMessage}</span>
                  {onRetryCards ? (
                    <button
                      className="shrink-0 cursor-pointer rounded-full border border-destructive/30 px-3 py-1 font-medium text-[12px] text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring)"
                      onClick={onRetryCards}
                      type="button"
                    >
                      Retry
                    </button>
                  ) : null}
                </div>
              ) : isLoading ? (
                <div className="flex flex-col gap-2">
                  {[1, 2, 3].map((n) => (
                    <div
                      className="ab-action-card h-[88px] animate-pulse rounded-[14px] p-3.5 motion-reduce:animate-none"
                      key={n}
                    />
                  ))}
                </div>
              ) : visibleCards.length === 0 ? (
                filter !== "all" ? (
                  <div className="px-1 pt-0.5">
                    <button
                      className="cursor-pointer text-[12px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:min-h-11"
                      onClick={() => setFilter("all")}
                      type="button"
                    >
                      Show all
                    </button>
                  </div>
                ) : filterCounts.done > 0 ? (
                  <div className="px-1 pt-0.5">
                    <button
                      className="cursor-pointer text-[12px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:min-h-11"
                      onClick={() => setFilter("done")}
                      type="button"
                    >
                      View {filterCounts.done} done
                    </button>
                  </div>
                ) : null
              ) : (
                <section
                  aria-label="Action cards"
                  className="flex flex-col gap-2"
                >
                  {visibleCards.map((card) => (
                    <ActionCard
                      bot={botsById[card.botId]}
                      card={card}
                      defaultExpanded={Boolean(
                        initialCardId && card.id === initialCardId,
                      )}
                      highlighted={Boolean(
                        initialCardId && card.id === initialCardId,
                      )}
                      key={card.id}
                      liveSteer={liveSteers[card.id]}
                      onOpenChat={onOpenChat}
                      onOpenMissionControl={onOpenMissionControl}
                      onResolve={onResolve}
                      onSteer={onSteer}
                      resolving={resolvingCardId === card.id}
                    />
                  ))}
                </section>
              )}
            </div>

            {/* Right Column — OS Home Widgets */}
            <aside
              aria-label="Workspace widgets"
              className="flex min-w-0 flex-col gap-4"
            >
              {/* Recent Pages (2x2 tempered tiles) */}
              <section
                aria-label="Recent Pages"
                className="flex flex-col gap-2"
              >
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-[11px] font-semibold tracking-[0.06em] text-foreground/90 uppercase drop-shadow-[0_1px_2px_rgba(0,0,0,0.28)] dark:drop-shadow-[0_1px_3px_rgba(0,0,0,0.65)]">
                    Recent Pages
                  </h2>
                  {!artifactsLoading &&
                  !artifactsError &&
                  recentArtifacts.length > 0 &&
                  onTogglePages ? (
                    <button
                      className="cursor-pointer rounded-md px-1 text-[11.5px] font-medium text-foreground/90 drop-shadow-[0_1px_2px_rgba(0,0,0,0.28)] transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) dark:drop-shadow-[0_1px_3px_rgba(0,0,0,0.65)]"
                      onClick={onTogglePages}
                      type="button"
                    >
                      All
                    </button>
                  ) : null}
                </div>

                {artifactsError ? (
                  <div
                    className="liquid-surface flex items-center justify-between gap-3 rounded-[16px] border-destructive/30 px-3.5 py-3 text-[12.5px] text-destructive backdrop-blur-md"
                    role="alert"
                  >
                    <span className="min-w-0 truncate">{artifactsError}</span>
                    {onRetryArtifacts ? (
                      <button
                        className="shrink-0 cursor-pointer rounded-full px-2.5 py-1 text-[11.5px] font-medium text-foreground transition-colors hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:min-h-11"
                        onClick={onRetryArtifacts}
                        type="button"
                      >
                        Retry
                      </button>
                    ) : null}
                  </div>
                ) : artifactsLoading ? (
                  <div
                    aria-label="Loading recent pages"
                    className="grid grid-cols-2 gap-2.5"
                    role="status"
                  >
                    {[1, 2, 3, 4].map((n) => (
                      <div
                        className="liquid-surface h-[104px] animate-pulse rounded-[16px] motion-reduce:animate-none"
                        key={n}
                      />
                    ))}
                  </div>
                ) : recentArtifacts.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2.5">
                    {recentArtifacts.map((artifact) => (
                      <button
                        className="liquid-card liquid-card-interactive flex min-h-[104px] cursor-pointer flex-col items-start justify-between gap-2.5 rounded-[16px] p-3.5 text-left backdrop-blur-md"
                        key={artifact.id}
                        onClick={() => onOpenArtifact?.(artifact.id)}
                        type="button"
                      >
                        <span className="inline-flex size-8 items-center justify-center rounded-[10px] bg-foreground/[0.06] text-foreground/85">
                          <ArtifactIcon
                            className="size-4"
                            icon={artifact.icon}
                            kind={artifact.kind}
                          />
                        </span>
                        <div className="w-full min-w-0">
                          <div className="truncate text-[13px] font-medium text-foreground leading-snug">
                            {artifact.title}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-muted-foreground tabular-nums">
                            {artifactKindLabel(artifact.kind)} · v
                            {artifact.latestVersion}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                ) : (
                  <button
                    className="liquid-card liquid-card-interactive flex w-full cursor-pointer items-center justify-between gap-3 rounded-[16px] px-3.5 py-3 text-left backdrop-blur-md"
                    onClick={onTogglePages}
                    type="button"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-foreground/[0.06] text-foreground/85">
                        <IconStack2
                          aria-hidden="true"
                          className="size-4"
                          stroke={1.75}
                        />
                      </span>
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-foreground leading-tight">
                          Open Pages
                        </div>
                        <div className="truncate text-[11.5px] text-muted-foreground leading-snug">
                          Widgets, docs & sheets
                        </div>
                      </div>
                    </div>
                    <IconChevronRight
                      aria-hidden="true"
                      className="size-4 shrink-0 text-muted-foreground/70"
                      stroke={1.75}
                    />
                  </button>
                )}
              </section>

              {/* Live Bots Widget */}
              <section aria-label="Live Bots" className="flex flex-col gap-2">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-[11px] font-semibold tracking-[0.06em] text-foreground/90 uppercase drop-shadow-[0_1px_2px_rgba(0,0,0,0.28)] dark:drop-shadow-[0_1px_3px_rgba(0,0,0,0.65)]">
                    Bots
                  </h2>
                  {!botsLoading && !botsError && bots && bots.length > 0 ? (
                    <span className="font-mono text-[11px] text-foreground/85 tabular-nums drop-shadow-[0_1px_2px_rgba(0,0,0,0.28)] dark:drop-shadow-[0_1px_3px_rgba(0,0,0,0.65)]">
                      {bots.length}
                    </span>
                  ) : null}
                </div>

                {botsError ? (
                  <div
                    className="liquid-surface flex items-center justify-between gap-3 rounded-[16px] border-destructive/30 px-3.5 py-3 text-[12.5px] text-destructive backdrop-blur-md"
                    role="alert"
                  >
                    <span className="min-w-0 truncate">{botsError}</span>
                    {onRetryBots ? (
                      <button
                        className="shrink-0 cursor-pointer rounded-full px-2.5 py-1 text-[11.5px] font-medium text-foreground transition-colors hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:min-h-11"
                        onClick={onRetryBots}
                        type="button"
                      >
                        Retry
                      </button>
                    ) : null}
                  </div>
                ) : botsLoading ? (
                  <div
                    aria-label="Loading Bots"
                    className="liquid-surface flex flex-col gap-1.5 rounded-[16px] p-2 backdrop-blur-md"
                    role="status"
                  >
                    {[1, 2, 3].map((n) => (
                      <div
                        className="h-11 animate-pulse rounded-[12px] bg-foreground/[0.06] motion-reduce:animate-none"
                        key={n}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="liquid-surface rounded-[16px] p-1.5 backdrop-blur-md">
                    {liveBots.length === 0 ? (
                      <div className="px-3 py-2.5 text-[12px] text-muted-foreground">
                        No Bots in this workspace yet.
                      </div>
                    ) : (
                      <div className="flex flex-col gap-0.5">
                        {liveBots.map((bot) => {
                          const isBusy = Boolean(busyBotIds?.has(bot.id));
                          return (
                            <button
                              className="flex w-full cursor-pointer items-center gap-2.5 rounded-[12px] px-2.5 py-2 text-left transition-colors duration-fast hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:min-h-11"
                              key={bot.id}
                              onClick={() => onOpenBotChat?.(bot.id)}
                              type="button"
                            >
                              <ChannelAvatar
                                participantIds={[bot.id]}
                                size={28}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[13px] font-medium text-foreground leading-tight">
                                  {bot.name}
                                </div>
                                <div className="truncate text-[11px] text-muted-foreground leading-snug">
                                  {bot.title?.trim() ||
                                    bot.roleDescription?.trim() ||
                                    "Ready"}
                                </div>
                              </div>
                              {isBusy ? (
                                <span
                                  aria-label="Running"
                                  className="size-1.5 shrink-0 rounded-full bg-emerald-500"
                                  role="status"
                                />
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </section>
            </aside>
          </div>
        </div>
      </div>

      {/* Bottom Floating Tempered Composer Dock */}
      <div className="shrink-0 px-4 pt-2 pb-4 max-md:pb-[calc(var(--safe-bottom-tab-bar)+4.75rem)] max-md:[[data-keyboard-open]_&]:pb-2 sm:px-6">
        {composer}
      </div>

      {/* Quiet floating toast for card actions */}
      <div
        aria-live="polite"
        className={cn(
          "liquid-float pointer-events-none fixed right-5 bottom-5 z-50 flex max-w-[360px] items-center gap-2 rounded-full px-4 py-2.5 text-[12.5px] font-medium text-foreground transition-all duration-200 max-md:inset-x-4 max-md:right-auto max-md:bottom-[calc(var(--safe-bottom-tab-bar)+10.5rem)]",
          toast ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0",
        )}
      >
        <IconCheck className="size-4 shrink-0 text-emerald-500" stroke={2.4} />
        <span className="truncate">{toast ?? ""}</span>
      </div>
    </div>
  );
}

export function ActionBoardPage({
  initialCardId,
  isPagesOpen = false,
  onOpenArtifact,
  onTogglePages,
}: {
  initialCardId?: string;
  isPagesOpen?: boolean;
  onOpenArtifact?: (artifactId: string) => void;
  onTogglePages?: () => void;
} = {}) {
  const navigate = useNavigate();
  const showSidebarToggle = useSidebarToggleVisible();
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const currentUserQuery = useQuery(currentUserQueryOptions());
  const cardsQuery = useQuery(
    actionCardsQueryOptions({ includeResolved: true }),
  );
  const agentsQuery = useQuery(agentListQueryOptions());
  const artifactsQuery = useQuery(workspaceArtifactsQueryOptions());
  const channelsQuery = useInfiniteQuery(channelListQueryOptions());
  const { liveSteers, setOptimisticSteer } = useActionCardStream(true);
  const resolveMutation = useResolveActionCard();
  const steerMutation = useSteerActionCard();

  const notify = (message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3200);
  };

  const botsById = useMemo(() => {
    const map: Record<string, ActionCardBotMeta> = {};
    for (const agent of agentsQuery.data ?? []) {
      map[agent.id] = {
        name: agent.name,
        avatarSeed: agent.id,
        avatarDesign: agent.avatarDesign ?? null,
      };
    }
    return map;
  }, [agentsQuery.data]);

  const busyBotIds = useMemo(() => {
    const busy = new Set<string>();
    for (const ch of channelsQuery.data ?? []) {
      if (
        ch.active &&
        ch.agentIds.length === 1 &&
        ch.task !== true &&
        ((ch.busy ?? false) || (ch.work?.length ?? 0) > 0)
      ) {
        busy.add(ch.agentIds[0]);
      }
    }
    return busy;
  }, [channelsQuery.data]);

  const handleResolve = (cardId: string, input: ResolveActionCardInput) => {
    resolveMutation.mutate(
      { cardId, input },
      {
        onSuccess: ({ card }) => {
          if (input.outcome === "undo") {
            notify(`${card.ref} reopened`);
          } else if (input.outcome === "rejected") {
            notify(`${card.ref} dismissed`);
          } else {
            notify(`${card.ref} confirmed`);
          }
        },
        onError: (err) => {
          notify(err instanceof Error ? err.message : "Could not update card");
        },
      },
    );
  };

  const handleSteer = (cardId: string, prompt: string) => {
    setOptimisticSteer(cardId, prompt);
    steerMutation.mutate(
      { cardId, input: { prompt } },
      {
        onError: (err) => {
          notify(err instanceof Error ? err.message : "Could not steer card");
        },
      },
    );
  };

  const handleOpenChat = (channelId: string) => {
    void navigate({
      to: "/channel/$channelId",
      params: { channelId },
    });
  };

  const handleOpenMissionControl = () => {
    void navigate({
      to: "/background-agents",
      search: { tab: "runs" },
    });
  };

  const handleOpenBotChat = (botId: string) => {
    void navigate({
      to: "/bot",
      search: { agent: botId },
    });
  };

  const handleOpenVoice = () => {
    void navigate({ to: "/voice-chats" });
  };
  return (
    <ActionBoardView
      artifacts={artifactsQuery.data ?? []}
      artifactsError={
        artifactsQuery.isError && artifactsQuery.data === undefined
          ? artifactsQuery.error instanceof Error
            ? artifactsQuery.error.message
            : "Couldn't load recent pages."
          : null
      }
      artifactsLoading={artifactsQuery.isPending}
      bots={agentsQuery.data}
      botsById={botsById}
      botsError={
        agentsQuery.isError && agentsQuery.data === undefined
          ? agentsQuery.error instanceof Error
            ? agentsQuery.error.message
            : "Couldn't load workspace Bots."
          : null
      }
      botsLoading={agentsQuery.isPending}
      busyBotIds={busyBotIds}
      cards={cardsQuery.data?.cards ?? []}
      errorMessage={
        cardsQuery.isError && cardsQuery.data === undefined
          ? cardsQuery.error instanceof Error
            ? cardsQuery.error.message
            : "Couldn't load your Action Board."
          : null
      }
      onRetryCards={() => void cardsQuery.refetch()}
      initialCardId={initialCardId}
      isLoading={cardsQuery.isPending}
      isPagesOpen={isPagesOpen}
      liveSteers={liveSteers}
      onOpenArtifact={onOpenArtifact}
      onOpenBotChat={handleOpenBotChat}
      onOpenChat={handleOpenChat}
      onOpenMissionControl={handleOpenMissionControl}
      onOpenVoice={handleOpenVoice}
      onResolve={handleResolve}
      onRetryArtifacts={() => void artifactsQuery.refetch()}
      onRetryBots={() => void agentsQuery.refetch()}
      onSteer={handleSteer}
      onTogglePages={onTogglePages}
      resolvingCardId={
        resolveMutation.isPending
          ? (resolveMutation.variables?.cardId ?? null)
          : null
      }
      showSidebarToggle={showSidebarToggle}
      toast={toast}
      userName={currentUserQuery.data?.name ?? undefined}
    />
  );
}
