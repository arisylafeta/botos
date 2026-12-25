import {
  type Icon,
  IconCalendarTime,
  IconChevronRight,
  IconClock,
  IconHistory,
  IconLoader2,
  IconPlayerPause,
  IconPlayerPlay,
  IconRadar,
  IconRobot,
  IconTarget,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, type LinkProps } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  InlineNotice,
  type PillTone,
  StatusPill,
} from "@/components/connections/liquid-parts";
import { PageEmpty, PageSection } from "@/components/layout/page-shell";
import { SegmentedTabs, Shimmer, ShimmerGroup } from "@/components/liquid";
import { KIND_LABEL } from "@/components/responsibilities/triggers";
import { useGoalTriggers } from "@/components/responsibilities/use-goal-reads";
import {
  checkInStatus,
  lastCheckInLine,
  useCheckInsBlocked,
} from "@/components/suggestions/proactive-panel";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useIsMobile } from "@/hooks/use-mobile";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import {
  changeProactiveSettingMutationOptions,
  type ProactiveSetting,
  proactiveSettingsQueryOptions,
} from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import {
  type ResponsibilityRecord,
  responsibilitiesQueryOptions,
  responsibilityActionMutationOptions,
} from "@/lib/responsibilities";
import { describeEvent } from "@/lib/routines/events";
import {
  goalCanEnd,
  goalStarts,
  intervalLabel,
  type MergedRoutine,
  mergeRoutines,
  routineDoes,
} from "@/lib/routines/merged";
import {
  runRoutineNowMutationOptions,
  setRoutineEnabledMutationOptions,
} from "@/lib/routines/mutations";
import {
  type RoutineRecord,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { NewRoutineButton } from "./new-routine-button";
import { scheduleWords } from "./routine-page";
import { lastRunLabel } from "./routine-runs";
import {
  RoutineRunsDrawer,
  type RunsDrawerTarget,
} from "./routine-runs-drawer";

type BotDirectory = Map<string, AgentProfile>;

/** Where a card stands, said once at its top right: "Paused", "Failed 8 hours ago", "Next run tomorrow". */
type RowStatus = {
  text: string;
  tone: PillTone;
  /** A state it is in right now, marked with a dot. */
  live?: boolean;
};

type Kind = MergedRoutine["kind"];
export type RoutineKindFilter = "all" | Kind;
type StatusFilter = "all" | "active" | "paused" | "errors";

const ALL_BOTS = "__all__";

/** The list's kind filter, in the order the rows' kinds are named on the page. */
const FILTERS: readonly { value: Kind; label: string }[] = [
  { value: "routine", label: "Schedules" },
  { value: "goal", label: "Goals" },
  { value: "check-in", label: "Check-ins" },
];

const STATUS_FILTERS: readonly { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
  { value: "errors", label: "Errors" },
];

const EMPTY_BODY = "Create a routine here, or ask a Bot in chat to set one up.";

function rowHasError(row: MergedRoutine): boolean {
  if (row.kind === "routine") {
    return (
      row.routine.conversation.gone ||
      row.routine.lastRun?.status === "failed" ||
      row.routine.lastRun?.status === "skipped"
    );
  }
  if (row.kind === "goal") {
    return (
      row.goal.status === "failed" ||
      row.goal.status === "error" ||
      row.routines.some(
        (routine) =>
          routine.conversation.gone ||
          routine.lastRun?.status === "failed" ||
          routine.lastRun?.status === "skipped",
      )
    );
  }
  if (row.kind === "check-in") {
    return (
      row.checkIn.lastRun?.outcome === "failed" ||
      row.checkIn.lastRun?.outcome === "skipped" ||
      Boolean(row.checkIn.lastError)
    );
  }
  return false;
}

function rowMatchesStatus(
  row: MergedRoutine,
  statusFilter: StatusFilter,
  blocked: string | null,
): boolean {
  if (statusFilter === "all") return true;
  if (statusFilter === "errors") return rowHasError(row);
  if (row.kind === "routine") {
    return statusFilter === "active"
      ? row.routine.enabled
      : !row.routine.enabled;
  }
  if (row.kind === "goal") {
    return statusFilter === "active"
      ? row.goal.status === "active"
      : row.goal.status === "paused";
  }
  const active = row.checkIn.enabled && !blocked;
  return statusFilter === "active" ? active : !active;
}

/**
 * Shared 2-column grid card for a schedule, goal, or check-in. Keeps title and Details links
 * separate from inline Run now, Pause/Resume, and History buttons so there are no nested controls.
 */
function RoutineGridCard({
  detail,
  detailLink,
  error,
  icon: Icon,
  kind,
  meta,
  onHistory,
  onRunNow,
  onTogglePause,
  paused,
  runDisabled,
  runPending,
  showPauseToggle = true,
  status,
  timing,
  title,
  togglePending,
}: {
  detail?: readonly string[];
  detailLink: LinkProps;
  error?: string | null;
  icon: Icon;
  kind: "Schedule" | "Goal" | "Check-in";
  meta: string;
  onHistory: () => void;
  onRunNow: () => void;
  onTogglePause?: () => void;
  paused: boolean;
  runDisabled?: boolean;
  runPending?: boolean;
  showPauseToggle?: boolean;
  status: RowStatus | null;
  timing?: ReactNode;
  title: string;
  togglePending?: boolean;
}) {
  const more = detail?.filter(Boolean) ?? [];
  const rowBusy = Boolean(runPending || togglePending);

  return (
    <article className="flex flex-col justify-between gap-3 rounded-[14px] border border-border bg-card/[0.97] p-4 shadow-xs transition-colors hover:border-foreground/15">
      <div className="flex flex-col gap-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
              <Icon aria-hidden="true" className="size-4" stroke={1.75} />
            </div>
            <div className="min-w-0 flex-1">
              <Link
                {...detailLink}
                className="line-clamp-2 font-medium text-[14px] text-foreground leading-snug hover:underline"
                title={title}
              >
                {title}
              </Link>
              <span className="sr-only">{kind}</span>
              <p className="mt-0.5 truncate text-muted-foreground text-xs">
                {meta}
              </p>
            </div>
          </div>
          {status ? (
            <StatusPill
              className="shrink-0 tabular-nums"
              dot={status.live}
              tone={status.tone}
            >
              {status.text}
            </StatusPill>
          ) : null}
        </div>

        {more.length > 0 ? (
          <p className="line-clamp-2 text-muted-foreground text-xs leading-relaxed">
            {more.join(" · ")}
          </p>
        ) : null}

        {timing ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs tabular-nums">
            {timing}
          </div>
        ) : null}

        {error ? (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-hairline border-t pt-2.5">
        <div className="flex flex-wrap items-center gap-1">
          <Button
            className="h-7 px-2 text-xs"
            disabled={runDisabled || rowBusy}
            onClick={onRunNow}
            size="sm"
            type="button"
            variant="ghost"
          >
            {runPending ? (
              <IconLoader2
                aria-hidden="true"
                className="size-3.5 animate-spin motion-reduce:animate-none"
              />
            ) : (
              <IconPlayerPlay aria-hidden="true" className="size-3.5" />
            )}
            {runPending ? "Running…" : "Run now"}
          </Button>

          {showPauseToggle && onTogglePause ? (
            <Button
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
              disabled={rowBusy}
              onClick={onTogglePause}
              size="sm"
              type="button"
              variant="ghost"
            >
              {togglePending ? (
                <IconLoader2
                  aria-hidden="true"
                  className="size-3.5 animate-spin motion-reduce:animate-none"
                />
              ) : paused ? (
                <IconPlayerPlay aria-hidden="true" className="size-3.5" />
              ) : (
                <IconPlayerPause aria-hidden="true" className="size-3.5" />
              )}
              {paused ? "Resume" : "Pause"}
            </Button>
          ) : null}

          <Button
            className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={onHistory}
            size="sm"
            type="button"
            variant="ghost"
          >
            <IconHistory aria-hidden="true" className="size-3.5" />
            History
          </Button>
        </div>

        <Link
          {...detailLink}
          className="inline-flex items-center gap-0.5 font-medium text-muted-foreground text-xs transition-colors hover:text-foreground"
        >
          Details
          <IconChevronRight aria-hidden="true" className="size-3.5" />
        </Link>
      </div>
    </article>
  );
}

/**
 * Where a scheduled routine stands. The first that is true: paused, its conversation gone, a last
 * run worth stopping for, one running now, due, and otherwise when it runs next.
 */
function routineStatus(routine: RoutineRecord): RowStatus {
  if (!routine.enabled) return { text: "Paused", tone: "neutral" };
  if (routine.conversation.gone)
    return { text: "Conversation deleted", tone: "danger" };
  const lastRun = lastRunLabel(routine.lastRun);
  const outcome = routine.lastRun?.status;
  if (outcome === "failed" || outcome === "skipped")
    return { text: lastRun.text, tone: lastRun.tone };
  if (routine.lastRun && outcome === null)
    return { text: lastRun.text, tone: "accent", live: true };
  if (new Date(routine.nextRunAt).getTime() <= Date.now())
    return { text: "Due", tone: "warning" };
  return {
    text: `Next ${relativeTime(routine.nextRunAt)}`,
    tone: "neutral",
  };
}

function RoutineCard({
  routine,
  botName,
  agentId,
  onHistory,
}: {
  routine: RoutineRecord;
  botName?: string;
  agentId?: string;
  onHistory: () => void;
}) {
  const runNow = useMutation(runRoutineNowMutationOptions(queryClient));
  const setEnabled = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const does = routineDoes(routine);
  const meta = [
    botName,
    scheduleWords(routine),
    routine.enabled ? "Acts" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const lastRun = lastRunLabel(routine.lastRun);
  const nextLabel = !routine.enabled
    ? "Paused"
    : new Date(routine.nextRunAt).getTime() <= Date.now()
      ? "Due now"
      : `Next ${relativeTime(routine.nextRunAt)}`;

  return (
    <RoutineGridCard
      detail={routine.title && routine.title !== does ? [does] : undefined}
      detailLink={{
        params: { routineId: routine.id },
        search: agentId ? { agentId } : {},
        to: "/routines/schedules/$routineId",
      }}
      error={runNow.error?.message ?? setEnabled.error?.message ?? null}
      icon={IconCalendarTime}
      kind="Schedule"
      meta={meta}
      onHistory={onHistory}
      onRunNow={() => {
        runNow.reset();
        runNow.mutate(routine.id);
      }}
      onTogglePause={() => {
        setEnabled.reset();
        setEnabled.mutate({ id: routine.id, enabled: !routine.enabled });
      }}
      paused={!routine.enabled}
      runDisabled={!routine.enabled || routine.conversation.gone}
      runPending={runNow.isPending}
      status={routineStatus(routine)}
      timing={
        <>
          <span>{nextLabel}</span>
          <span aria-hidden="true">·</span>
          <span>{lastRun.text}</span>
        </>
      }
      title={routine.title ?? does}
      togglePending={setEnabled.isPending}
    />
  );
}

function GoalCard({
  goal,
  routines,
  botName,
  agentId,
  onHistory,
}: {
  goal: ResponsibilityRecord;
  routines: readonly RoutineRecord[] | undefined;
  botName?: string;
  agentId?: string;
  onHistory: () => void;
}) {
  const action = useMutation(responsibilityActionMutationOptions(queryClient));
  const triggersDecide =
    goal.status === "active" ||
    (Boolean(goal.successCriteria) &&
      goalCanEnd(goal, routines, undefined) &&
      !goal.endsWhenMet);
  const triggers = useGoalTriggers(goal.id, { enabled: triggersDecide });
  const starts =
    goal.status === "active"
      ? goalStarts(
          goal,
          triggers.data
            ?.filter((trigger) => trigger.enabled)
            .map((trigger) => `${KIND_LABEL[trigger.kind]} trigger`),
          routines,
          describeEvent,
        )
      : null;
  const meta = [
    botName,
    goal.status === "paused" ? null : starts,
    goal.status === "active" ? "Acts" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const detail = [
    goal.successCriteria && goalCanEnd(goal, routines, triggers.data)
      ? `Until: ${goal.successCriteria}`
      : "",
    goal.progress && goal.status !== "completed"
      ? `Progress: ${goal.progress}`
      : "",
  ];
  const pendingAction = action.isPending ? action.variables?.action : null;

  return (
    <RoutineGridCard
      detail={detail}
      detailLink={{
        params: { goalId: goal.id },
        search: agentId ? { agentId } : {},
        to: "/routines/goals/$goalId",
      }}
      error={action.error?.message ?? null}
      icon={IconTarget}
      kind="Goal"
      meta={meta}
      onHistory={onHistory}
      onRunNow={() => {
        action.reset();
        action.mutate({ id: goal.id, action: "run" });
      }}
      onTogglePause={() => {
        action.reset();
        action.mutate({
          id: goal.id,
          action: goal.status === "paused" ? "resume" : "pause",
        });
      }}
      paused={goal.status === "paused"}
      runDisabled={goal.status !== "active"}
      runPending={pendingAction === "run"}
      showPauseToggle={goal.status !== "completed"}
      status={
        goal.status === "paused"
          ? { text: "Paused", tone: "neutral" }
          : goal.status === "completed"
            ? { text: "Completed", tone: "success" }
            : goal.status === "failed" || goal.status === "error"
              ? { text: "Failed", tone: "danger" }
              : { text: "Active", tone: "success" }
      }
      timing={
        <>
          <span>Updated {relativeTime(goal.updatedAt)}</span>
          {goal.recurring ? (
            <>
              <span aria-hidden="true">·</span>
              <span>Recurring</span>
            </>
          ) : goal.endsWhenMet ? (
            <>
              <span aria-hidden="true">·</span>
              <span>Ends when met</span>
            </>
          ) : null}
        </>
      }
      title={goal.title}
      togglePending={pendingAction === "pause" || pendingAction === "resume"}
    />
  );
}

function checkInRowStatus(
  setting: ProactiveSetting,
  blocked: string | null,
): RowStatus {
  const words = checkInStatus(setting, blocked);
  if (!setting.enabled || blocked) return { text: words, tone: "neutral" };
  if (setting.lastStatus === "running")
    return { text: words, tone: "accent", live: true };
  const last = setting.lastRun;
  if (last?.outcome === "failed")
    return { text: `Failed ${relativeTime(last.startedAt)}`, tone: "danger" };
  if (last?.outcome === "skipped")
    return {
      text: `Skipped ${relativeTime(last.startedAt)}`,
      tone: "warning",
    };
  if (Date.parse(setting.nextRunAt) <= Date.now())
    return { text: words, tone: "warning" };
  return { text: words, tone: "neutral" };
}

function CheckInCard({
  setting,
  botName,
  blocked,
  showBot,
  agentId,
  onHistory,
}: {
  setting: ProactiveSetting;
  botName: string;
  blocked: string | null;
  showBot: boolean;
  agentId?: string;
  onHistory: () => void;
}) {
  const change = useMutation(
    changeProactiveSettingMutationOptions(queryClient),
  );
  const meta = [
    setting.subject && showBot ? botName : null,
    intervalLabel(setting.intervalMinutes),
    "Tells you",
  ]
    .filter(Boolean)
    .join(" · ");
  const pendingKind = change.isPending ? change.variables?.change.kind : null;
  const lastLine = lastCheckInLine(setting.lastRun);
  const nextLabel =
    !setting.enabled || blocked
      ? "Paused"
      : Date.parse(setting.nextRunAt) <= Date.now()
        ? "Due now"
        : `Next ${relativeTime(setting.nextRunAt)}`;

  return (
    <RoutineGridCard
      detail={setting.focus ? [`Looks for: ${setting.focus}`] : undefined}
      detailLink={{
        params: { checkInId: setting.id },
        search: agentId ? { agentId } : {},
        to: "/routines/check-ins/$checkInId",
      }}
      error={change.error?.message ?? null}
      icon={IconRadar}
      kind="Check-in"
      meta={meta}
      onHistory={onHistory}
      onRunNow={() => {
        change.reset();
        change.mutate({ setting, change: { kind: "run" } });
      }}
      onTogglePause={() => {
        change.reset();
        change.mutate({ setting, change: { kind: "toggle" } });
      }}
      paused={!setting.enabled}
      runDisabled={!setting.enabled || Boolean(blocked)}
      runPending={pendingKind === "run"}
      status={checkInRowStatus(setting, blocked)}
      timing={
        <>
          <span>{nextLabel}</span>
          {lastLine ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="truncate">{lastLine}</span>
            </>
          ) : null}
        </>
      }
      title={setting.subject || botName}
      togglePending={pendingKind === "toggle"}
    />
  );
}

/**
 * Every routine a Bot has, in a 2-column desktop card grid: its schedules, goals, and check-ins,
 * with kind tabs, status filter pills, optional Bot filter, inline actions, and a shared runs drawer.
 */
export function RoutinesList({
  agentId,
  embedded = false,
  emptyAction = embedded,
  onKindChange,
}: {
  /** Show only this Bot's. Absent shows all of the person's, each with its Bot. */
  agentId?: string;
  /** Where the page section's own top margin is somebody else's spacing. */
  embedded?: boolean;
  /** Whether the empty state offers New routine. */
  emptyAction?: boolean;
  /** Notifies the parent page when the active kind tab changes. */
  onKindChange?: (kind: RoutineKindFilter) => void;
} = {}) {
  const routines = useQuery(routinesQueryOptions());
  const goals = useQuery(responsibilitiesQueryOptions());
  const checkIns = useQuery(proactiveSettingsQueryOptions());
  const blocked = useCheckInsBlocked();
  /* Names and faces for each row's Bot, hidden Bots included: a routine outlives hiding its Bot. */
  const shownBots = useQuery(agentListQueryOptions());
  const hiddenBots = useQuery({
    ...agentListQueryOptions(true),
    enabled: agentId === undefined,
  });
  const bots: BotDirectory = new Map(
    [...(shownBots.data ?? []), ...(hiddenBots.data ?? [])].map((bot) => [
      bot.id,
      bot,
    ]),
  );

  const rows = mergeRoutines({
    routines: routines.data?.routines ?? [],
    goals: goals.data ?? [],
    checkIns: checkIns.data ?? [],
    agentId,
  });
  const showBot = agentId === undefined;
  const pending = routines.isPending || goals.isPending || checkIns.isPending;
  const reads = [
    { name: "routines", read: routines },
    { name: "goals", read: goals },
    { name: "check-ins", read: checkIns },
  ].filter(({ read }) => read.error);
  const failed = reads.map(({ name }) => name);

  const [kindFilter, setKindFilter] = useState<RoutineKindFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [botFilter, setBotFilter] = useState<string>(ALL_BOTS);
  const [drawerTarget, setDrawerTarget] = useState<RunsDrawerTarget | null>(
    null,
  );
  const phone = useIsMobile();

  const kinds = FILTERS.filter(({ value }) =>
    rows.some((row) => row.kind === value),
  );
  const shownKind: RoutineKindFilter = kinds.some(
    ({ value }) => value === kindFilter,
  )
    ? kindFilter
    : "all";

  useEffect(() => {
    onKindChange?.(shownKind);
  }, [onKindChange, shownKind]);

  // Distinct Bots represented in the current list for the Bot filter dropdown.
  const distinctBotIds = Array.from(new Set(rows.map((row) => row.agentId)));
  const activeBotFilter =
    showBot && distinctBotIds.includes(botFilter) ? botFilter : ALL_BOTS;
  const botSelectItems: Record<string, string> = {
    [ALL_BOTS]: "All Bots",
    ...Object.fromEntries(
      distinctBotIds.map((id) => [id, bots.get(id)?.name ?? "A Bot"]),
    ),
  };

  const errorCount = rows.filter((row) => rowHasError(row)).length;

  const visible = rows.filter((row) => {
    if (shownKind !== "all" && row.kind !== shownKind) return false;
    if (activeBotFilter !== ALL_BOTS && row.agentId !== activeBotFilter)
      return false;
    return rowMatchesStatus(row, statusFilter, blocked);
  });

  const countByKind = (kind: Kind) =>
    phone ? undefined : rows.filter((row) => row.kind === kind).length;

  const hasActiveFilters =
    shownKind !== "all" ||
    statusFilter !== "all" ||
    activeBotFilter !== ALL_BOTS;

  return (
    <PageSection className={embedded ? "mt-0 md:mt-0" : undefined}>
      {/* One read failing leaves the other two listed, and says which part is missing. */}
      {failed.length > 0 ? (
        <InlineNotice
          className="mt-3"
          onRetry={() => {
            for (const { read } of reads) read.refetch();
          }}
          retrying={reads.some(({ read }) => read.isFetching)}
        >
          Couldn't load {failed.join(" and ")}.
        </InlineNotice>
      ) : null}

      {pending ? (
        <ShimmerGroup label="Loading your routines">
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Shimmer className="max-w-full" h={34} round w={280} />
            <Shimmer className="max-w-full" h={32} round w={220} />
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
            {[1, 2, 3, 4].map((slot) => (
              <div
                className="flex flex-col gap-3 rounded-[14px] border border-border/70 bg-card/[0.97] p-4"
                key={slot}
              >
                <div className="flex items-center justify-between gap-2">
                  <Shimmer h={16} w={180} />
                  <Shimmer h={20} round w={76} />
                </div>
                <Shimmer h={12} w={240} />
                <div className="flex items-center gap-2 border-hairline border-t pt-2.5">
                  <Shimmer h={24} round w={72} />
                  <Shimmer h={24} round w={64} />
                  <Shimmer h={24} round w={68} />
                </div>
              </div>
            ))}
          </div>
        </ShimmerGroup>
      ) : rows.length === 0 ? (
        failed.length > 0 ? null : (
          <PageEmpty
            action={
              emptyAction ? <NewRoutineButton agentId={agentId} /> : undefined
            }
            icon={IconClock}
            title={agentId ? "No routines for this Bot yet" : "No routines yet"}
          >
            {EMPTY_BODY}
          </PageEmpty>
        )
      ) : (
        <div className="liquid-fade-in">
          {/* Toolbar: kind tabs + status filter pills + Bot filter */}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {kinds.length > 1 ? (
              <div className="flex max-w-full overflow-x-auto">
                <SegmentedTabs<RoutineKindFilter>
                  aria-label="Show"
                  onValueChange={setKindFilter}
                  options={[
                    {
                      value: "all",
                      label: "All",
                      count: phone ? undefined : rows.length,
                    },
                    ...kinds.map(({ value, label }) => ({
                      value,
                      label,
                      count: countByKind(value),
                    })),
                  ]}
                  value={shownKind}
                />
              </div>
            ) : null}

            <fieldset
              aria-label="Filter by status"
              className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            >
              {STATUS_FILTERS.map(({ value, label }) => {
                const active = statusFilter === value;
                return (
                  <button
                    aria-pressed={active}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-full px-3 font-medium text-xs transition-colors",
                      active
                        ? "bg-primary text-primary-foreground shadow-xs"
                        : "border border-border/80 bg-card/[0.97] text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                    )}
                    key={value}
                    onClick={() => setStatusFilter(value)}
                    type="button"
                  >
                    {label}
                    {value === "errors" && errorCount > 0 ? (
                      <span
                        className={cn(
                          "rounded-full px-1.5 py-0.5 text-[10px] leading-none tabular-nums",
                          active
                            ? "bg-primary-foreground/20 text-primary-foreground"
                            : "bg-destructive/15 text-destructive",
                        )}
                      >
                        {errorCount}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </fieldset>

            {showBot && distinctBotIds.length > 1 ? (
              <div className="sm:ml-auto">
                <Select
                  items={botSelectItems}
                  onValueChange={(value) =>
                    setBotFilter(String(value ?? ALL_BOTS))
                  }
                  value={activeBotFilter}
                >
                  <SelectTrigger
                    aria-label="Filter by Bot"
                    className="h-8 min-w-[152px] rounded-full bg-card/[0.97] text-xs"
                  >
                    <IconRobot
                      aria-hidden="true"
                      className="size-3.5 text-muted-foreground"
                    />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value={ALL_BOTS}>All Bots</SelectItem>
                      {distinctBotIds.map((id) => {
                        const bot = bots.get(id);
                        return (
                          <SelectItem key={id} value={id}>
                            {bot ? (
                              <span aria-hidden="true" className="contents">
                                <AbstractAvatar
                                  avatarDesign={bot.avatarDesign}
                                  botId={bot.id}
                                  name={bot.name}
                                  seed={bot.avatarSeed}
                                  size={16}
                                />
                              </span>
                            ) : null}
                            {bot?.name ?? "A Bot"}
                          </SelectItem>
                        );
                      })}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
          </div>

          {visible.length === 0 ? (
            <div className="mt-3 flex flex-col items-center justify-center rounded-[14px] border border-border/80 border-dashed bg-card/[0.97] px-6 py-10 text-center">
              <p className="font-medium text-foreground text-sm">
                No matching routines
              </p>
              <p className="mt-1 text-muted-foreground text-xs">
                Try clearing one of your filters to see more items.
              </p>
              {hasActiveFilters ? (
                <Button
                  className="mt-3 h-8 px-3 text-xs"
                  onClick={() => {
                    setKindFilter("all");
                    setStatusFilter("all");
                    setBotFilter(ALL_BOTS);
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Reset filters
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
              {visible.map((row) => {
                const botName = bots.get(row.agentId)?.name ?? "A Bot";
                if (row.kind === "routine") {
                  return (
                    <RoutineCard
                      agentId={agentId}
                      botName={showBot ? botName : undefined}
                      key={`routine:${row.id}`}
                      onHistory={() =>
                        setDrawerTarget({
                          kind: "routine",
                          routine: row.routine,
                          botName: showBot ? botName : undefined,
                        })
                      }
                      routine={row.routine}
                    />
                  );
                }
                if (row.kind === "goal") {
                  return (
                    <GoalCard
                      agentId={agentId}
                      botName={showBot ? botName : undefined}
                      goal={row.goal}
                      key={`goal:${row.id}`}
                      onHistory={() =>
                        setDrawerTarget({
                          kind: "goal",
                          goal: row.goal,
                          botName: showBot ? botName : undefined,
                        })
                      }
                      routines={routines.error ? undefined : row.routines}
                    />
                  );
                }
                return (
                  <CheckInCard
                    agentId={agentId}
                    blocked={blocked}
                    botName={botName}
                    key={`check-in:${row.id}`}
                    onHistory={() =>
                      setDrawerTarget({
                        kind: "check-in",
                        setting: row.checkIn,
                        botName,
                      })
                    }
                    setting={row.checkIn}
                    showBot={showBot}
                  />
                );
              })}
            </div>
          )}
        </div>
      )}

      <RoutineRunsDrawer
        agentId={agentId}
        onOpenChange={(open) => {
          if (!open) setDrawerTarget(null);
        }}
        target={drawerTarget}
      />
    </PageSection>
  );
}
