import {
  IconCheck,
  IconChevronDown,
  IconMessageCircle,
  IconSend,
  IconTerminal2,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CRISP_CARD_SURFACE } from "@/components/connections/liquid-parts";
import { PageEmpty, SurfaceCard } from "@/components/layout/page-parts";
import {
  PrimaryButton,
  SecondaryGlassButton,
  SegmentedTabs,
} from "@/components/liquid";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  type BackgroundAgent,
  type BackgroundAgentSession,
  isActiveBackgroundSession,
  isNeedsDecisionSession,
  type PendingDecisionOption,
  type SessionActionInput,
} from "@/lib/background-agents";
import { cn } from "@/lib/utils";
import {
  AgentMarkPlate,
  BgStatusDot,
  BgStatusPill,
  formatCostUsd,
  formatElapsedCompact,
  inferMarkForAgent,
  TransportChip,
} from "./bg-parts";

export type MissionControlBucket =
  | "all"
  | "needs_decision"
  | "running"
  | "completed";

export interface MissionControlTabProps {
  agents: readonly BackgroundAgent[];
  sessions: readonly BackgroundAgentSession[];
  searchQuery: string;
  busySessionId?: string | null;
  onSessionAction: (sessionId: string, input: SessionActionInput) => void;
}

const RUNNING_VISIBLE_LIMIT = 6;

function CountdownBadge({
  expiresAt,
  fallbackLabel,
  tone,
}: {
  expiresAt?: string | null;
  fallbackLabel: string;
  tone: "warning" | "danger";
}) {
  const [remainingSec, setRemainingSec] = useState<number | null>(() => {
    if (!expiresAt) return null;
    const ms = Date.parse(expiresAt) - Date.now();
    return Number.isNaN(ms) ? null : Math.max(0, Math.ceil(ms / 1000));
  });

  useEffect(() => {
    if (!expiresAt) {
      setRemainingSec(null);
      return;
    }
    const update = () => {
      const ms = Date.parse(expiresAt) - Date.now();
      setRemainingSec(
        Number.isNaN(ms) ? null : Math.max(0, Math.ceil(ms / 1000)),
      );
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  const label =
    remainingSec !== null
      ? `${fallbackLabel.replace(/\s*·\s*\d+s$/i, "")} · ${remainingSec}s`
      : fallbackLabel;

  return (
    <BgStatusPill dot pulse tone={tone}>
      {label}
    </BgStatusPill>
  );
}

/**
 * Reason-Bucketed Mission Control for Active Runs (`/background-agents?tab=runs`).
 *
 * Pins `Needs Decision` (Tier-2 permissions, OpenClaw exec approvals, blocking `ask_bot` questions —
 * deliberately ZERO bulk-approve!) above `Running` (expandable Step Trace, Callback Log, inline
 * Mid-Run Steer, worktree branch, exact `$cost`) and `Completed`.
 */
export function MissionControlTab({
  agents,
  sessions,
  searchQuery,
  busySessionId = null,
  onSessionAction,
}: MissionControlTabProps) {
  const [bucket, setBucket] = useState<MissionControlBucket>("all");
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const [compact, setCompact] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailTabBySession, setDetailTabBySession] = useState<
    Record<string, "trace" | "callbacks">
  >({});
  const [steerDrafts, setSteerDrafts] = useState<Record<string, string>>({});
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [showHealthyOverflow, setShowHealthyOverflow] = useState(false);

  const q = searchQuery.trim().toLowerCase();

  const matchesFilters = (s: BackgroundAgentSession) => {
    if (agentFilter !== "all" && s.backgroundAgentId !== agentFilter) {
      return false;
    }
    if (q) {
      const haystack =
        `${s.title} ${s.subtitle ?? ""} ${s.backgroundAgentName} ${s.botName} ${s.worktreeBranch ?? ""}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  };

  const filtered = sessions.filter(matchesFilters);
  const needsDecision = filtered.filter((s) => isNeedsDecisionSession(s));
  const running = filtered.filter(
    (s) => isActiveBackgroundSession(s) && !isNeedsDecisionSession(s),
  );
  const completed = filtered.filter((s) => !isActiveBackgroundSession(s));

  const visibleRunning = showHealthyOverflow
    ? running
    : running.slice(0, RUNNING_VISIBLE_LIMIT);
  const hiddenRunningCount = Math.max(
    0,
    running.length - visibleRunning.length,
  );

  const selectedAgentLabel =
    agentFilter === "all"
      ? `All ${agents.length > 0 ? `${agents.length} ` : ""}agents`
      : (agents.find((a) => a.id === agentFilter)?.name ?? "Selected agent");

  const showDecisions = bucket === "all" || bucket === "needs_decision";
  const showRunning = bucket === "all" || bucket === "running";
  const showCompleted = bucket === "all" || bucket === "completed";

  const handleDecisionOption = (
    session: BackgroundAgentSession,
    option: PendingDecisionOption,
  ) => {
    const decision = session.pendingDecision;
    if (!decision) return;
    if (decision.kind === "ask_bot" || option.kind === "choice") {
      onSessionAction(session.id, {
        action: "input",
        requestId: decision.requestId,
        answer: option.label,
        optionId: option.id,
      });
      return;
    }
    onSessionAction(session.id, {
      action: "permission",
      requestId: decision.requestId,
      decision: option.kind,
      optionId: option.id,
    });
  };

  const submitAskBotReply = (session: BackgroundAgentSession) => {
    const decision = session.pendingDecision;
    const text = (replyDrafts[session.id] ?? "").trim();
    if (!decision || !text) return;
    onSessionAction(session.id, {
      action: "input",
      requestId: decision.requestId,
      answer: text,
    });
    setReplyDrafts((prev) => ({ ...prev, [session.id]: "" }));
  };

  const submitSteer = (sessionId: string) => {
    const text = (steerDrafts[sessionId] ?? "").trim();
    if (!text) return;
    onSessionAction(sessionId, { action: "steer", text, mode: "steer" });
    setSteerDrafts((prev) => ({ ...prev, [sessionId]: "" }));
  };

  return (
    <div className="mt-5 flex flex-col" data-slot="mission-control">
      {/* Toolbar: Reason buckets + frosted agent filter + compact rows toggle */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
        <fieldset
          aria-label="Filter runs by status bucket"
          className="flex flex-wrap items-center gap-1.5 border-0 p-0"
        >
          {(
            [
              { id: "all", label: "All", count: filtered.length, dot: null },
              {
                id: "needs_decision",
                label: "Needs Decision",
                count: needsDecision.length,
                dot: "warning" as const,
              },
              {
                id: "running",
                label: "Running",
                count: running.length,
                dot: "accent" as const,
              },
              {
                id: "completed",
                label: "Completed",
                count: completed.length,
                dot: "success" as const,
              },
            ] as const
          ).map((chip) => {
            const active = bucket === chip.id;
            return (
              <button
                aria-pressed={active}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-3 font-medium text-[12px] outline-none transition-colors duration-fast ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
                  active
                    ? "border-transparent bg-foreground text-background"
                    : "border-hairline bg-inset text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                )}
                key={chip.id}
                onClick={() => setBucket(chip.id)}
                type="button"
              >
                {chip.dot ? <BgStatusDot tone={chip.dot} /> : null}
                <span>{chip.label}</span>
                <span className="tabular-nums opacity-75">{chip.count}</span>
              </button>
            );
          })}
        </fieldset>

        <div className="flex flex-wrap items-center gap-1.5">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <SecondaryGlassButton
                  className="h-7 px-3 text-[12px]"
                  icon={
                    <IconChevronDown
                      className="size-3.5 opacity-70"
                      stroke={2}
                    />
                  }
                  iconPosition="end"
                  size="sm"
                >
                  {selectedAgentLabel}
                </SecondaryGlassButton>
              }
            />
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuGroup>
                <DropdownMenuItem
                  className={cn(
                    agentFilter === "all" && "bg-surface-selected font-medium",
                  )}
                  onClick={() => setAgentFilter("all")}
                >
                  <span className="truncate">
                    All {agents.length > 0 ? `${agents.length} ` : ""}agents
                  </span>
                  {agentFilter === "all" ? (
                    <IconCheck className="ml-auto size-3.5" stroke={2.2} />
                  ) : null}
                </DropdownMenuItem>
                {agents.map((agent) => (
                  <DropdownMenuItem
                    className={cn(
                      agentFilter === agent.id &&
                        "bg-surface-selected font-medium",
                    )}
                    key={agent.id}
                    onClick={() => setAgentFilter(agent.id)}
                  >
                    <span className="truncate">{agent.name}</span>
                    {agentFilter === agent.id ? (
                      <IconCheck className="ml-auto size-3.5" stroke={2.2} />
                    ) : null}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          <button
            aria-pressed={compact}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center rounded-full border px-3 font-medium text-[12px] outline-none transition-colors duration-fast ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
              compact
                ? "liquid-btn-glass-primary border-transparent text-primary-foreground"
                : "liquid-btn-glass text-foreground",
            )}
            onClick={() => setCompact((was) => !was)}
            type="button"
          >
            Compact rows
          </button>
        </div>
      </div>

      {sessions.length === 0 ? (
        <PageEmpty icon={IconTerminal2} title="No background runs yet">
          When a Bot delegates work with{" "}
          <code className="font-mono text-[12px]">
            message_background_agent
          </code>
          , live progress, Tier-2 decisions, and verified outcomes appear here.
        </PageEmpty>
      ) : (
        <div className="flex flex-col gap-5">
          {/* Bucket 1: Needs Decision (Pinned, NEVER bulk-approved!) */}
          {showDecisions ? (
            <section
              aria-label="Needs Decision"
              data-slot="mc-bucket-needs-decision"
            >
              <div className="mb-2.5 flex flex-wrap items-center gap-2">
                <BgStatusDot tone="warning" />
                <h2 className="font-semibold text-[13px] tracking-[-0.01em] text-foreground">
                  Needs Decision
                </h2>
                <span className="text-[11.5px] tabular-nums text-muted-foreground">
                  {needsDecision.length} blocked · Tier-2 permissions, exec
                  approvals &amp; mid-run ask_bot (never bulk-approved)
                </span>
              </div>

              {needsDecision.length === 0 ? (
                <SurfaceCard className="px-4 py-4 text-[12.5px] text-muted-foreground">
                  All Tier-2 decisions cleared. Healthy workers continue
                  autonomously.
                </SurfaceCard>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {needsDecision.map((session) => {
                    const decision = session.pendingDecision;
                    const busy = busySessionId === session.id;
                    return (
                      <article
                        className={cn(
                          CRISP_CARD_SURFACE,
                          "flex flex-col",
                          compact ? "gap-2 px-3.5 py-2.5" : "gap-2 px-3.5 py-3",
                        )}
                        data-decision-session={session.id}
                        key={session.id}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2.5">
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <AgentMarkPlate
                              mark={inferMarkForAgent({
                                mark: session.backgroundAgentMark,
                                driver: session.driver,
                              })}
                              name={session.backgroundAgentName}
                              size="sm"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold text-[13.5px] text-foreground">
                                {session.title}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted-foreground">
                                <strong className="font-medium text-foreground">
                                  {session.backgroundAgentName}
                                </strong>
                                <span>· via {session.botName}</span>
                                {session.worktreeBranch ? (
                                  <TransportChip mono>
                                    {session.worktreeBranch}
                                  </TransportChip>
                                ) : null}
                                <span className="font-mono tabular-nums">
                                  {formatElapsedCompact(session.startedAt)}
                                </span>
                              </div>
                            </div>
                          </div>

                          {decision ? (
                            <CountdownBadge
                              expiresAt={decision.expiresAt}
                              fallbackLabel={decision.badgeLabel}
                              tone={decision.tone}
                            />
                          ) : (
                            <BgStatusPill dot pulse tone="warning">
                              Needs decision
                            </BgStatusPill>
                          )}
                        </div>

                        {decision ? (
                          <div className="rounded-[10px] border border-hairline bg-background px-3 py-2 text-[12px] leading-[1.5]">
                            <p className="text-foreground">
                              {decision.description}
                            </p>
                            {decision.commandOrDetail ? (
                              <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-words font-mono text-[11.5px] text-muted-foreground">
                                {decision.commandOrDetail}
                              </pre>
                            ) : null}
                            {decision.diffPreview ? (
                              <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-words rounded-[8px] border border-hairline bg-inset px-2.5 py-2 font-mono text-[11px] leading-[1.5]">
                                {decision.diffPreview}
                              </pre>
                            ) : null}
                          </div>
                        ) : null}

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {(decision?.options ?? []).map((opt, idx) => {
                              if (opt.kind === "deny") {
                                return (
                                  <Button
                                    className="h-7 px-3 text-[12px]"
                                    disabled={busy}
                                    key={opt.id}
                                    onClick={() =>
                                      handleDecisionOption(session, opt)
                                    }
                                    size="xs"
                                    type="button"
                                    variant="destructive"
                                  >
                                    {opt.label}
                                  </Button>
                                );
                              }
                              if (idx === 0) {
                                return (
                                  <PrimaryButton
                                    className="h-7 px-3 text-[12px]"
                                    disabled={busy}
                                    key={opt.id}
                                    onClick={() =>
                                      handleDecisionOption(session, opt)
                                    }
                                    size="sm"
                                  >
                                    {opt.label}
                                  </PrimaryButton>
                                );
                              }
                              return (
                                <SecondaryGlassButton
                                  className="h-7 px-3 text-[12px]"
                                  disabled={busy}
                                  key={opt.id}
                                  onClick={() =>
                                    handleDecisionOption(session, opt)
                                  }
                                  size="sm"
                                >
                                  {opt.label}
                                </SecondaryGlassButton>
                              );
                            })}
                          </div>

                          <div className="flex items-center gap-2.5 text-[11.5px] text-muted-foreground">
                            {decision?.callbackCount !== undefined ? (
                              <span className="tabular-nums">
                                Callback log ({decision.callbackCount})
                              </span>
                            ) : null}
                            {session.originChannelId ? (
                              <Button
                                className="h-7 px-2.5 text-[12px] text-muted-foreground hover:text-foreground"
                                render={
                                  <Link
                                    params={{
                                      channelId: session.originChannelId,
                                    }}
                                    to="/channel/$channelId"
                                  />
                                }
                                size="xs"
                                variant="ghost"
                              >
                                <IconMessageCircle
                                  className="size-3.5"
                                  stroke={1.8}
                                />
                                Open in {session.botName}
                              </Button>
                            ) : null}
                          </div>
                        </div>

                        {/* Optional custom reply input for blocking ask_bot questions */}
                        {decision?.kind === "ask_bot" ? (
                          <form
                            className="flex items-center gap-1.5"
                            onSubmit={(e) => {
                              e.preventDefault();
                              submitAskBotReply(session);
                            }}
                          >
                            <Input
                              aria-label={`Reply to ${session.backgroundAgentName}`}
                              className="h-8 text-[12px]"
                              disabled={busy}
                              onChange={(e) =>
                                setReplyDrafts((prev) => ({
                                  ...prev,
                                  [session.id]: e.target.value,
                                }))
                              }
                              placeholder={`Or type a custom answer for ${session.backgroundAgentName}…`}
                              value={replyDrafts[session.id] ?? ""}
                            />
                            <PrimaryButton
                              className="h-8 px-3 text-[12px]"
                              disabled={
                                busy || !(replyDrafts[session.id] ?? "").trim()
                              }
                              size="sm"
                              type="submit"
                            >
                              Reply
                            </PrimaryButton>
                          </form>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          ) : null}

          {/* Bucket 2: Running (Expandable Step Trace, Callback Log, Mid-Run Steer) */}
          {showRunning ? (
            <section aria-label="Running" data-slot="mc-bucket-running">
              <div className="mb-2.5 flex flex-wrap items-center gap-2">
                <BgStatusDot pulse tone="accent" />
                <h2 className="font-semibold text-[13px] tracking-[-0.01em] text-foreground">
                  Running
                </h2>
                <span className="text-[11.5px] tabular-nums text-muted-foreground">
                  {running.length} active{" "}
                  {running.length === 1 ? "worker" : "workers"} · click any row
                  to inspect trace, audit callbacks, or steer mid-turn
                </span>
              </div>

              {running.length === 0 ? (
                <SurfaceCard className="px-4 py-4 text-[12.5px] text-muted-foreground">
                  No background workers actively running right now.
                </SurfaceCard>
              ) : (
                <div className="flex flex-col gap-2">
                  {visibleRunning.map((session) => {
                    const expanded = expandedId === session.id;
                    const activeDetailTab =
                      detailTabBySession[session.id] ?? "trace";
                    const steps = session.steps ?? [];
                    const callbacks = session.callbackLog ?? [];
                    const busy = busySessionId === session.id;
                    return (
                      <article
                        className={cn(
                          CRISP_CARD_SURFACE,
                          "flex flex-col",
                          compact
                            ? "gap-1.5 px-3.5 py-2.5"
                            : "gap-2 px-3.5 py-2.5",
                        )}
                        data-running-session={session.id}
                        key={session.id}
                      >
                        <button
                          aria-expanded={expanded}
                          className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-2.5 rounded-[10px] text-left outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
                          onClick={() =>
                            setExpandedId(expanded ? null : session.id)
                          }
                          type="button"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <AgentMarkPlate
                              mark={inferMarkForAgent({
                                mark: session.backgroundAgentMark,
                                driver: session.driver,
                              })}
                              name={session.backgroundAgentName}
                              size="sm"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-semibold text-[13.5px] text-foreground">
                                {session.title}
                              </div>
                              <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                                <strong className="font-medium text-foreground">
                                  {session.backgroundAgentName}
                                </strong>
                                {" · via "}
                                {session.botName}
                                {session.subtitle
                                  ? ` · ${session.subtitle}`
                                  : ""}
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {session.worktreeBranch ? (
                              <TransportChip mono>
                                {session.worktreeBranch}
                              </TransportChip>
                            ) : null}
                            <span className="font-mono text-[11.5px] tabular-nums text-muted-foreground">
                              {formatElapsedCompact(session.startedAt)} ·{" "}
                              {formatCostUsd(session.totalCostUsdMicros)}
                            </span>
                            <BgStatusPill dot pulse tone="accent">
                              Running
                            </BgStatusPill>
                          </div>
                        </button>

                        {expanded ? (
                          <div className="flex flex-col gap-2.5 rounded-[12px] border border-hairline bg-background p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <SegmentedTabs
                                  aria-label={`Inspect ${session.title}`}
                                  onValueChange={(next) =>
                                    setDetailTabBySession((prev) => ({
                                      ...prev,
                                      [session.id]: next,
                                    }))
                                  }
                                  options={[
                                    {
                                      value: "trace",
                                      label: "Step trace",
                                      count: steps.length,
                                    },
                                    {
                                      value: "callbacks",
                                      label: "Callback log",
                                      count: callbacks.length,
                                    },
                                  ]}
                                  size="sm"
                                  value={activeDetailTab}
                                />
                                <span className="font-mono text-[11px] text-muted-foreground">
                                  {session.id}
                                </span>
                              </div>

                              <div className="flex items-center gap-1.5">
                                <Button
                                  className="h-7 px-2.5 text-[12px]"
                                  disabled={busy}
                                  onClick={() =>
                                    onSessionAction(session.id, {
                                      action: "cancel",
                                    })
                                  }
                                  size="xs"
                                  type="button"
                                  variant="destructive"
                                >
                                  Cancel run
                                </Button>
                                {session.originChannelId ? (
                                  <Button
                                    className="h-7 px-2.5 text-[12px] text-muted-foreground hover:text-foreground"
                                    render={
                                      <Link
                                        params={{
                                          channelId: session.originChannelId,
                                        }}
                                        to="/channel/$channelId"
                                      />
                                    }
                                    size="xs"
                                    variant="ghost"
                                  >
                                    Open in {session.botName}
                                  </Button>
                                ) : null}
                              </div>
                            </div>

                            {activeDetailTab === "trace" ? (
                              steps.length === 0 ? (
                                <p className="text-[12px] text-muted-foreground">
                                  Waiting for first step update…
                                </p>
                              ) : (
                                <div className="flex flex-col gap-1.5">
                                  {steps.map((step) => (
                                    <div
                                      className="flex items-baseline gap-2 text-[11.5px] leading-[1.45]"
                                      key={step.id}
                                    >
                                      <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                                        {step.timestamp}
                                      </span>
                                      <BgStatusDot
                                        className="mt-1"
                                        tone={
                                          step.status === "failed"
                                            ? "danger"
                                            : step.status === "steered"
                                              ? "accent"
                                              : "success"
                                        }
                                      />
                                      <span className="min-w-0 break-words text-foreground">
                                        {step.text}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )
                            ) : callbacks.length === 0 ? (
                              <p className="text-[12px] text-muted-foreground">
                                No inbound callbacks logged yet.
                              </p>
                            ) : (
                              <div className="flex flex-col gap-1.5">
                                {callbacks.map((cb) => (
                                  <div
                                    className="flex items-baseline gap-2 text-[11.5px] leading-[1.45]"
                                    key={cb.id}
                                  >
                                    <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                                      {cb.timestamp}
                                    </span>
                                    <BgStatusDot
                                      className="mt-1"
                                      tone="accent"
                                    />
                                    <span className="min-w-0 break-words font-mono text-[11px] text-foreground">
                                      {cb.summary}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* Inline Mid-Run Steer */}
                            <form
                              className="mt-0.5 flex items-center gap-2"
                              onSubmit={(e) => {
                                e.preventDefault();
                                submitSteer(session.id);
                              }}
                            >
                              <Input
                                aria-label={`Send mid-run steer to ${session.backgroundAgentName}`}
                                className="h-8 text-[12px]"
                                disabled={busy}
                                onChange={(e) =>
                                  setSteerDrafts((prev) => ({
                                    ...prev,
                                    [session.id]: e.target.value,
                                  }))
                                }
                                placeholder={`Send mid-run steer to ${session.backgroundAgentName}…`}
                                value={steerDrafts[session.id] ?? ""}
                              />
                              <PrimaryButton
                                className="h-8 px-3 text-[12px]"
                                disabled={
                                  busy ||
                                  !(steerDrafts[session.id] ?? "").trim()
                                }
                                icon={<IconSend className="size-3.5" />}
                                size="sm"
                                type="submit"
                              >
                                Steer
                              </PrimaryButton>
                            </form>
                          </div>
                        ) : null}
                      </article>
                    );
                  })}

                  {running.length > RUNNING_VISIBLE_LIMIT ? (
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-foreground/15 border-dashed px-3.5 py-2.5 text-[12px] text-muted-foreground">
                      <span className="inline-flex items-center gap-2">
                        <BgStatusDot tone="accent" />
                        <span className="tabular-nums">
                          {showHealthyOverflow
                            ? `Showing all ${running.length} running workers`
                            : `${hiddenRunningCount} more healthy running workers (auto-monitored, 0 alerts · Tier-0 worktree auto-allow)`}
                        </span>
                      </span>
                      <Button
                        className="h-7 px-2.5 text-[12px]"
                        onClick={() => setShowHealthyOverflow((was) => !was)}
                        size="xs"
                        type="button"
                        variant="ghost"
                      >
                        {showHealthyOverflow
                          ? "Collapse healthy fleet"
                          : "Expand healthy fleet"}
                      </Button>
                    </div>
                  ) : null}
                </div>
              )}
            </section>
          ) : null}

          {/* Bucket 3: Completed */}
          {showCompleted ? (
            <section aria-label="Completed" data-slot="mc-bucket-completed">
              <div className="mb-2.5 flex flex-wrap items-center gap-2">
                <BgStatusDot tone="success" />
                <h2 className="font-semibold text-[13px] tracking-[-0.01em] text-foreground">
                  Completed
                </h2>
                <span className="text-[11.5px] tabular-nums text-muted-foreground">
                  {completed.length} recent verified{" "}
                  {completed.length === 1 ? "outcome" : "outcomes"}
                </span>
              </div>

              {completed.length === 0 ? (
                <SurfaceCard className="px-4 py-4 text-[12.5px] text-muted-foreground">
                  Completed runs and verified diffs will appear here.
                </SurfaceCard>
              ) : (
                <div className="flex flex-col gap-2">
                  {completed.map((session) => {
                    const failed = session.status === "failed";
                    const cancelled = session.status === "cancelled";
                    return (
                      <article
                        className={cn(
                          CRISP_CARD_SURFACE,
                          "flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5",
                        )}
                        key={session.id}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <AgentMarkPlate
                            mark={inferMarkForAgent({
                              mark: session.backgroundAgentMark,
                              driver: session.driver,
                            })}
                            name={session.backgroundAgentName}
                            size="sm"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-semibold text-[13px] text-foreground">
                              {session.title}
                            </div>
                            <div className="truncate text-[11.5px] text-muted-foreground">
                              <strong className="font-medium text-foreground">
                                {session.backgroundAgentName}
                              </strong>
                              {" · via "}
                              {session.botName}
                              {session.subtitle ? ` · ${session.subtitle}` : ""}
                              {session.diffSummary
                                ? ` · +${session.diffSummary.insertions} −${session.diffSummary.deletions} (${session.diffSummary.filesChanged} files)`
                                : ""}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {session.diffSummary?.prUrl ? (
                            <TransportChip mono>PR ready</TransportChip>
                          ) : session.worktreeBranch ? (
                            <TransportChip mono>
                              {session.worktreeBranch}
                            </TransportChip>
                          ) : null}
                          <span className="font-mono text-[11.5px] tabular-nums text-muted-foreground">
                            {formatElapsedCompact(
                              session.startedAt,
                              session.closedAt,
                            )}{" "}
                            · {formatCostUsd(session.totalCostUsdMicros)}
                          </span>
                          <BgStatusPill
                            dot
                            tone={
                              failed
                                ? "danger"
                                : cancelled
                                  ? "neutral"
                                  : "success"
                            }
                          >
                            {failed
                              ? "Failed"
                              : cancelled
                                ? "Cancelled"
                                : "Done"}
                          </BgStatusPill>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}
