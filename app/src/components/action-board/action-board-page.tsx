import type {
  AwaySummaryCounts,
  ResolveActionCardInput,
} from "@openbot/shared/action-card";
import { IconCheck, IconLayoutBoard } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  SidebarToggle,
  useSidebarToggleVisible,
} from "@/components/layout/sidebar-toggle";
import {
  actionCardsQueryOptions,
  type LiveSteerState,
  useActionCardStream,
  useResolveActionCard,
  useSteerActionCard,
} from "@/lib/action-cards";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { cn } from "@/lib/utils";
import {
  ActionCard,
  type ActionCardBotMeta,
  type ActionCardWithBackgroundAgent,
} from "./action-card";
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
  { id: "failed", label: "Failed" },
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

export interface ActionBoardViewProps {
  cards: ActionCardWithBackgroundAgent[];
  summary: AwaySummaryCounts;
  botsById: Record<string, ActionCardBotMeta>;
  liveSteers: Record<string, LiveSteerState>;
  initialCardId?: string;
  isLoading?: boolean;
  errorMessage?: string | null;
  resolvingCardId?: string | null;
  showSidebarToggle?: boolean;
  onResolve: (cardId: string, input: ResolveActionCardInput) => void;
  onSteer: (cardId: string, prompt: string) => void;
  onOpenChat?: (channelId: string) => void;
  onOpenMissionControl?: () => void;
  toast?: string | null;
}

export function ActionBoardView({
  cards,
  summary,
  botsById,
  liveSteers,
  initialCardId,
  isLoading = false,
  errorMessage = null,
  resolvingCardId = null,
  showSidebarToggle = false,
  onResolve,
  onSteer,
  onOpenChat,
  onOpenMissionControl,
  toast = null,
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

  const attentionCount = summary.needsYou + summary.failed;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1220px] flex-col gap-5 px-4 pt-[calc(env(safe-area-inset-top,0px)+1rem)] pb-[calc(var(--safe-bottom-tab-bar)+4.75rem)] max-md:[[data-keyboard-open]_&]:pb-4 sm:px-6 md:pt-6 md:pb-16">
        {/* Top AwaySummary Calm Strip */}
        <header className="liquid-surface flex flex-col gap-3 rounded-[16px] px-4 py-3 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-center gap-2.5">
            {showSidebarToggle ? <SidebarToggle /> : null}
            <span className="size-2 shrink-0 rounded-full bg-[var(--ring)]" />
            <p className="m-0 min-w-0 text-[13.5px] leading-[1.4] text-foreground">
              <span className="font-semibold tracking-[-0.01em]">
                Action Board
              </span>
              <span className="mx-1.5 text-muted-foreground/60">·</span>
              <span className="tabular-nums text-foreground">
                {attentionCount} {attentionCount === 1 ? "needs" : "need"} a
                look
              </span>
              {summary.ready > 0 ? (
                <>
                  <span className="mx-1.5 text-muted-foreground/60">·</span>
                  <span className="tabular-nums text-muted-foreground">
                    {summary.ready} ready
                  </span>
                </>
              ) : null}
              <span className="mx-1.5 text-muted-foreground/60">·</span>
              <span className="tabular-nums text-muted-foreground">
                {summary.working} running
              </span>
              {summary.doneToday > 0 ? (
                <>
                  <span className="mx-1.5 text-muted-foreground/60">·</span>
                  <span className="tabular-nums text-muted-foreground">
                    {summary.doneToday} done today
                  </span>
                </>
              ) : null}
            </p>
          </div>

          <div
            aria-label="Filter action cards"
            className="inline-flex flex-wrap items-center gap-1 rounded-full border border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] p-[3px]"
            role="tablist"
          >
            {FILTER_TABS.map((tab) => {
              const active = filter === tab.id;
              const count = filterCounts[tab.id];
              return (
                <button
                  aria-selected={active}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
                    active
                      ? "bg-background text-foreground shadow-xs dark:bg-white/12"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  key={tab.id}
                  onClick={() => setFilter(tab.id)}
                  role="tab"
                  type="button"
                >
                  <span>{tab.label}</span>
                  <span className="font-mono text-[10.5px] tabular-nums opacity-70">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </header>

        {errorMessage ? (
          <div className="liquid-surface rounded-[16px] border-destructive/30 px-5 py-4 text-[13px] text-destructive">
            {errorMessage}
          </div>
        ) : isLoading ? (
          <div className="grid grid-cols-1 gap-[18px] lg:grid-cols-2">
            {[1, 2].map((n) => (
              <div
                className="ab-action-card h-[220px] animate-pulse rounded-[16px] p-5"
                key={n}
              />
            ))}
          </div>
        ) : visibleCards.length === 0 ? (
          <div className="liquid-surface flex flex-col items-center justify-center gap-2.5 rounded-[16px] px-6 py-14 text-center">
            <span className="grid size-10 place-items-center rounded-full border border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] text-muted-foreground">
              <IconLayoutBoard className="size-5" stroke={1.7} />
            </span>
            <p className="m-0 text-[14px] font-medium text-foreground">
              {filter === "all"
                ? "Your Action Board is clear."
                : "Nothing waiting in this filter."}
            </p>
            <p className="m-0 max-w-[440px] text-[12.5px] leading-[1.5] text-muted-foreground">
              {filter === "all"
                ? "Routines, Approvals, Failed Runs, and Bots using propose_action_card will appear here automatically."
                : "Switch back to All to see active cards across your Bots."}
            </p>
            {filter !== "all" ? (
              <button
                className="mt-1 inline-flex h-8 cursor-pointer items-center rounded-full border border-[var(--glass-hairline)] bg-secondary px-3.5 text-[12px] font-medium text-foreground transition-colors hover:opacity-90"
                onClick={() => setFilter("all")}
                type="button"
              >
                Show all cards
              </button>
            ) : null}
          </div>
        ) : (
          <section
            aria-label="Action cards"
            className="grid grid-cols-1 items-start gap-[18px] lg:grid-cols-2"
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

      {/* Quiet floating toast */}
      <div
        aria-live="polite"
        className={cn(
          "liquid-float pointer-events-none fixed right-5 bottom-5 z-50 flex max-w-[360px] items-center gap-2 rounded-full px-4 py-2.5 text-[12.5px] font-medium text-foreground transition-all duration-200 max-md:bottom-[calc(var(--safe-bottom-tab-bar)+4rem)]",
          toast ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0",
        )}
      >
        <IconCheck className="size-4 shrink-0 text-emerald-500" stroke={2.4} />
        <span className="truncate">{toast ?? ""}</span>
      </div>
    </div>
  );
}

const EMPTY_SUMMARY: AwaySummaryCounts = {
  needsYou: 0,
  ready: 0,
  failed: 0,
  working: 0,
  doneToday: 0,
};

export function ActionBoardPage({
  initialCardId,
}: {
  initialCardId?: string;
} = {}) {
  const navigate = useNavigate();
  const showSidebarToggle = useSidebarToggleVisible();
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const cardsQuery = useQuery(
    actionCardsQueryOptions({ includeResolved: true }),
  );
  const agentsQuery = useQuery(agentListQueryOptions(true));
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

  return (
    <ActionBoardView
      botsById={botsById}
      cards={cardsQuery.data?.cards ?? []}
      errorMessage={
        cardsQuery.isError
          ? cardsQuery.error instanceof Error
            ? cardsQuery.error.message
            : "Couldn't load your Action Board."
          : null
      }
      initialCardId={initialCardId}
      isLoading={cardsQuery.isPending}
      liveSteers={liveSteers}
      onOpenChat={handleOpenChat}
      onOpenMissionControl={handleOpenMissionControl}
      onResolve={handleResolve}
      onSteer={handleSteer}
      resolvingCardId={
        resolveMutation.isPending
          ? (resolveMutation.variables?.cardId ?? null)
          : null
      }
      showSidebarToggle={showSidebarToggle}
      summary={cardsQuery.data?.summary ?? EMPTY_SUMMARY}
      toast={toast}
    />
  );
}
