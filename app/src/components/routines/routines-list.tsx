import {
  type Icon,
  IconCalendarTime,
  IconChevronRight,
  IconClock,
  IconRadar,
  IconTarget,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  cloneElement,
  Fragment,
  type ReactElement,
  type ReactNode,
  useState,
} from "react";
import {
  InlineNotice,
  type PillTone,
  StatusPill,
} from "@/components/connections/liquid-parts";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import {
  WorkspaceCard,
  WorkspaceGrid,
  WorkspaceSection,
  workspaceCardClasses,
} from "@/components/layout/workspace-shell";
import { Loading, SegmentedTabs, ShimmerBar } from "@/components/liquid";
import { KIND_LABEL } from "@/components/responsibilities/triggers";
import { useGoalTriggers } from "@/components/responsibilities/use-goal-reads";
import {
  checkInStatus,
  useCheckInsBlocked,
} from "@/components/suggestions/proactive-panel";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useIsMobile } from "@/hooks/use-mobile";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import {
  type ProactiveSetting,
  proactiveSettingsQueryOptions,
} from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import {
  type ResponsibilityRecord,
  responsibilitiesQueryOptions,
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
  type RoutineRecord,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { cn } from "@/lib/utils";
import { NewRoutineButton } from "./new-routine-button";
import { scheduleWords } from "./routine-page";
import { lastRunLabel } from "./routine-runs";

type BotDirectory = Map<string, AgentProfile>;

/** Where a row stands, said once at its end: "Paused", "Failed 8 hours ago", "Next run tomorrow". */
type RowStatus = {
  text: string;
  tone: PillTone;
  /** A state it is in right now, marked with a dot. */
  live?: boolean;
  /**
   * Nothing to act on: when it runs next. Left off a phone, where the pill takes a line of its
   * own and only a state worth stopping for earns one.
   */
  quiet?: boolean;
};

/**
 * One row of the list, the same for a schedule, a goal and a check-in: the kind as its mark, what
 * it is, one line of who and when, and where it stands as a pill at the row's end. The whole row
 * is the link to its page, where it is switched, run, read back and deleted.
 *
 * On a phone the title may take two lines, the line drops its detail, and the pill sits under the
 * text, so nothing crushes the title. The kind is still said in words for a screen reader, after the title.
 */
function ListRow({
  detail,
  grid = false,
  icon: Icon,
  kind,
  line,
  render,
  status,
  title,
}: {
  /** Drawn as a card in the Routines page's grid rather than a row in a grouped list. */
  grid?: boolean;
  /** What comes after the line when there is room: its instruction, its outcome, its focus. */
  detail?: readonly string[];
  icon: Icon;
  kind: "Schedule" | "Goal" | "Check-in";
  line: string;
  render: ReactElement;
  status: RowStatus | null;
  title: string;
}) {
  const more = detail?.filter(Boolean) ?? [];
  // The line's parts (who, when, whether it acts) were joined with " · "; each is drawn on its own.
  const parts = line.split(" · ").filter(Boolean);
  if (grid)
    return (
      <ListCard
        icon={Icon}
        kind={kind}
        meta={[...parts, ...more]}
        render={render}
        status={status}
        title={title}
      />
    );
  return (
    <Item render={render} size="sm">
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="max-w-full">
          <span
            className="line-clamp-2 min-w-0 break-words sm:line-clamp-1"
            title={title}
          >
            {title}
          </span>
          <span className="sr-only">{kind}</span>
        </ItemTitle>
        <ItemDescription
          className="line-clamp-none overflow-hidden"
          title={[line, ...more].filter(Boolean).join(" · ")}
        >
          {/*
           * Each part keeps its words together and brings its own "·" in front. The row is pulled
           * 0.75rem left under a clip, so a part that wraps to the start of a line loses its dot and
           * no line ends on one. On a phone the parts wrap (who and when); on a wide row they stay on
           * one line and the instruction gives way with an ellipsis.
           */}
          {/* Read as the one sentence it is; the parts below are only its drawing. */}
          <span className="sr-only">{line}</span>
          <span className="-ml-3 flex flex-wrap sm:flex-nowrap">
            {[...parts, ...more].map((part, index) => (
              <span
                aria-hidden={index < parts.length || undefined}
                className={cn(
                  "min-w-0 max-w-full truncate before:inline-block before:w-3 before:text-center before:content-['·']",
                  index < parts.length ? "sm:shrink-0" : "max-sm:hidden",
                )}
                key={part}
              >
                {part}
              </span>
            ))}
          </span>
        </ItemDescription>
      </ItemContent>
      {status ? (
        <div
          className={cn(
            "flex shrink-0 items-center max-sm:order-last max-sm:-mt-1.5 max-sm:basis-full max-sm:pl-11",
            status.quiet && "max-sm:hidden",
          )}
        >
          <StatusPill dot={status.live} tone={status.tone}>
            {status.text}
          </StatusPill>
        </div>
      ) : null}
      <ItemActions>
        <IconChevronRight
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
      </ItemActions>
    </Item>
  );
}

/**
 * One routine as a card in the Routines page's grid: its kind (mark and word) with where it stands
 * opposite, then what it is, then who and when. The whole card is the link to its page.
 */
function ListCard({
  icon: Icon,
  kind,
  meta,
  render,
  status,
  title,
}: {
  icon: Icon;
  kind: "Schedule" | "Goal" | "Check-in";
  meta: readonly string[];
  render: ReactElement;
  status: RowStatus | null;
  title: string;
}) {
  const said = meta.join(" · ");
  // The row's own link, given the card's look and contents.
  const link = render as ReactElement<{
    className?: string;
    children?: ReactNode;
  }>;
  return cloneElement(link, {
    className: workspaceCardClasses({
      className: "flex h-full flex-col gap-2.5",
      interactive: true,
    }),
    children: (
      <>
        <span className="flex min-h-6 items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2 text-[11.5px] text-muted-foreground">
            <span
              aria-hidden="true"
              className="flex size-6 shrink-0 items-center justify-center rounded-[7px] bg-foreground/[0.06] text-foreground/75"
            >
              <Icon className="size-[14px]" stroke={1.75} />
            </span>
            {kind}
          </span>
          {status ? (
            <StatusPill dot={status.live} tone={status.tone}>
              {status.text}
            </StatusPill>
          ) : null}
        </span>
        <span className="block min-w-0">
          <span
            className="line-clamp-2 break-words font-medium text-[13.5px] text-foreground leading-[19px] tracking-[-0.005em]"
            title={title}
          >
            {title}
          </span>
          {said ? (
            <span
              className="mt-1 line-clamp-2 break-words text-[12px] text-muted-foreground leading-4"
              title={said}
            >
              {said}
            </span>
          ) : null}
        </span>
      </>
    ),
  });
}

/** The grid before its three reads have answered: cards at their size. */
function CardsLoading({ label }: { label: string }) {
  return (
    <Loading label={label}>
      <WorkspaceGrid aria-hidden cols={2}>
        {[132, 96, 160, 112].map((width) => (
          <WorkspaceCard className="flex flex-col gap-3" key={width}>
            <ShimmerBar h={24} radius={7} w={24} />
            <div className="flex flex-col gap-2">
              <ShimmerBar h={12} w={width} />
              <ShimmerBar className="max-w-full" h={10} w={200} />
            </div>
          </WorkspaceCard>
        ))}
      </WorkspaceGrid>
    </Loading>
  );
}

/**
 * Where a scheduled routine stands. The first that is true: paused, its conversation gone, a last
 * run worth stopping for (a quiet success is in its details), one running now, and otherwise when
 * it runs next.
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
    text: `Next run ${relativeTime(routine.nextRunAt)}`,
    tone: "neutral",
    quiet: true,
  };
}

/**
 * A scheduled routine's row: what it does (its title, else `routineDoes`), its Bot and when it
 * starts, that it acts, and where it stands.
 */
function RoutineItem({
  routine,
  botName,
  agentId,
  grid,
}: {
  grid?: boolean;
  routine: RoutineRecord;
  /** Absent on one Bot's own list. */
  botName?: string;
  /** The Bot whose own list this is, so the page's back link returns to it. */
  agentId?: string;
}) {
  const does = routineDoes(routine);
  const line = [
    botName,
    scheduleWords(routine),
    routine.enabled ? "Acts" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <ListRow
      detail={routine.title && routine.title !== does ? [does] : undefined}
      grid={grid}
      icon={IconCalendarTime}
      kind="Schedule"
      line={line}
      render={
        <Link
          params={{ routineId: routine.id }}
          search={agentId ? { agentId } : {}}
          to="/routines/schedules/$routineId"
        />
      }
      status={routineStatus(routine)}
      title={routine.title ?? does}
    />
  );
}

/**
 * A goal's row: what it is (its title), when it starts (its schedules, events and triggers, or
 * when you ask), that it acts, and until when (its outcome). It opens the goal's own page, where
 * its schedules are switched and deleted too: a link, so it can be opened in a new tab and the back
 * button returns to this list.
 *
 * A chevron rather than a Switch, although pausing is binary: the row opens a page, and a Switch
 * inside a row that is itself a link would be a control nested in a control.
 */
function GoalItem({
  goal,
  routines,
  botName,
  agentId,
  grid,
}: {
  grid?: boolean;
  goal: ResponsibilityRecord;
  /** Undefined when the routines read failed: its starts are then not known. */
  routines: readonly RoutineRecord[] | undefined;
  /** Absent on one Bot's own list. */
  botName?: string;
  /** The Bot whose own list this is, so the goal's back link returns to it. */
  agentId?: string;
}) {
  /*
   * Its triggers, read only where the row uses them: an active goal's starts, and whether a goal
   * with an outcome can end, which they decide only once nothing else already makes it repeat.
   *
   * FOUND IN REVIEW: every goal row read its triggers, paused and completed ones too, so a list of
   * sixty goals sent sixty requests on every load, most of them for nothing the row said.
   */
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
  const line = [
    botName,
    goal.status === "paused" ? "Nothing starts it until you resume it" : starts,
    goal.status === "active" ? "Acts" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const detail = [
    // Until only on a goal that can end: one that repeats never reaches it.
    goal.successCriteria && goalCanEnd(goal, routines, triggers.data)
      ? `Until: ${goal.successCriteria}`
      : "",
    goal.progress && goal.status !== "completed"
      ? `Progress: ${goal.progress}`
      : "",
  ];
  return (
    <ListRow
      detail={detail}
      grid={grid}
      icon={IconTarget}
      kind="Goal"
      line={line}
      render={
        <Link
          params={{ goalId: goal.id }}
          search={agentId ? { agentId } : {}}
          to="/routines/goals/$goalId"
        />
      }
      status={
        goal.status === "paused"
          ? { text: "Paused", tone: "neutral" }
          : goal.status === "completed"
            ? { text: "Completed", tone: "success" }
            : null
      }
      title={goal.title}
    />
  );
}

/**
 * Where a check-in stands: off, held by the switch for all of them, checking now, a last check
 * that was skipped or couldn't finish (its page says why), and otherwise when it looks next.
 */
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
  return { text: words, tone: "neutral", quiet: true };
}

/**
 * A check-in's row, in the list's own shape (`ListRow`) rather than the Check-ins panel's
 * (`SettingRow`): what it watches, else its Bot; how often and that it only tells you; what it
 * looks for; and where it stands.
 */
function CheckInItem({
  setting,
  botName,
  blocked,
  showBot,
  agentId,
  grid,
}: {
  grid?: boolean;
  setting: ProactiveSetting;
  botName: string;
  blocked: string | null;
  /** Off on one Bot's own list, where every row is that Bot's. */
  showBot: boolean;
  /** The Bot whose own list this is, so the page's back link returns to it. */
  agentId?: string;
}) {
  const line = [
    setting.subject && showBot ? botName : null,
    intervalLabel(setting.intervalMinutes),
    "Tells you",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <ListRow
      detail={setting.focus ? [`Looks for: ${setting.focus}`] : undefined}
      grid={grid}
      icon={IconRadar}
      kind="Check-in"
      line={line}
      render={
        <Link
          params={{ checkInId: setting.id }}
          search={agentId ? { agentId } : {}}
          to="/routines/check-ins/$checkInId"
        />
      }
      status={checkInRowStatus(setting, blocked)}
      title={setting.subject || botName}
    />
  );
}

type Kind = MergedRoutine["kind"];
type Filter = "all" | Kind;

/** The list's filter, in the order the rows' kinds are named on the page. */
const FILTERS: readonly { value: Kind; label: string }[] = [
  { value: "routine", label: "Schedules" },
  { value: "goal", label: "Goals" },
  { value: "check-in", label: "Check-ins" },
];

const EMPTY_BODY =
  "Like “every weekday at 9, send me yesterday's new leads”. Or ask a Bot in a conversation.";

/**
 * Every routine a Bot has, in one list: its routines, its goals, and its check-ins, each row the
 * same four-part sentence (`lib/routines/merged.ts`). Built from the three reads each kind already
 * has, so each row opens and changes its own record the way it always did.
 *
 * Scoped by `agentId` on a Bot's Routines page, unscoped on Routines. One query per kind
 * either way: each is owner-scoped and small, so the scope is a filter here.
 */
export function RoutinesList({
  agentId,
  embedded = false,
  emptyAction = embedded,
  layout = "rows",
}: {
  /**
   * `grid` draws each routine as a card, two across, for the wide Routines page; `rows` is the
   * grouped list a Bot's own (narrower) Routines page keeps.
   */
  layout?: "rows" | "grid";
  /** Show only this Bot's. Absent shows all of the person's, each with its Bot. */
  agentId?: string;
  /** Where the page section's own top margin is somebody else's spacing. */
  embedded?: boolean;
  /**
   * Whether the empty state offers New routine. Off where the page's own title row already has
   * it: a view has one primary action, not the same one twice. A page (Routines, a Bot's Routines)
   * has it in its header, so by default only an embedded list, which has no header of its own,
   * offers it.
   */
  emptyAction?: boolean;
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

  /*
   * The filter: one segment per kind the list has, offered once it has two. Kept here, not in the
   * address: it narrows what is on screen and is no place to return to. A kind whose last row went
   * falls back to all of them.
   */
  const [filter, setFilter] = useState<Filter>("all");
  const phone = useIsMobile();
  const kinds = FILTERS.filter(({ value }) =>
    rows.some((row) => row.kind === value),
  );
  const shown: Filter = kinds.some(({ value }) => value === filter)
    ? filter
    : "all";
  const visible =
    shown === "all" ? rows : rows.filter((row) => row.kind === shown);
  const count = (kind: Kind) =>
    // No counts on a phone: four segments with numbers are wider than the screen.
    phone ? undefined : rows.filter((row) => row.kind === kind).length;

  const grid = layout === "grid";
  const name = (id: string) => bots.get(id)?.name ?? "A Bot";
  const item = (row: MergedRoutine) =>
    row.kind === "routine" ? (
      <RoutineItem
        agentId={agentId}
        botName={showBot ? name(row.agentId) : undefined}
        grid={grid}
        routine={row.routine}
      />
    ) : row.kind === "goal" ? (
      <GoalItem
        agentId={agentId}
        botName={showBot ? name(row.agentId) : undefined}
        goal={row.goal}
        grid={grid}
        routines={routines.error ? undefined : row.routines}
      />
    ) : (
      <CheckInItem
        agentId={agentId}
        blocked={blocked}
        botName={name(row.agentId)}
        grid={grid}
        setting={row.checkIn}
        showBot={showBot}
      />
    );
  const Section = grid ? WorkspaceSection : PageSection;

  return (
    <Section className={embedded ? "mt-0 md:mt-0" : undefined}>
      {/* One read failing leaves the other two listed, and says which part is missing. */}
      {failed.length > 0 ? (
        <InlineNotice
          className="mt-3"
          onRetry={() => {
            for (const { read } of reads) read.refetch();
          }}
          retrying={reads.some(({ read }) => read.isFetching)}
        >
          Couldn't load your {failed.join(" and ")}. Try again in a moment.
        </InlineNotice>
      ) : null}

      {/*
       * Pending draws the list's shape, never the empty state, which would flash for the fetch. A
       * list that already has rows keeps them while it refetches: `isPending` is the first load only.
       */}
      {pending ? (
        grid ? (
          <CardsLoading label="Loading your routines" />
        ) : (
          <LoadingRows label="Loading your routines" />
        )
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
          {kinds.length > 1 ? (
            <div
              className={cn(
                "flex max-w-full overflow-x-auto",
                grid ? "mb-1" : "mt-3",
              )}
            >
              <SegmentedTabs<Filter>
                aria-label="Show"
                onValueChange={setFilter}
                options={[
                  {
                    value: "all",
                    label: "All",
                    count: phone ? undefined : rows.length,
                  },
                  ...kinds.map(({ value, label }) => ({
                    value,
                    label,
                    count: count(value),
                  })),
                ]}
                value={shown}
              />
            </div>
          ) : null}
          {grid ? (
            <WorkspaceGrid cols={2} as="ul">
              {visible.map((row) => (
                <li className="min-w-0" key={`${row.kind}:${row.id}`}>
                  {item(row)}
                </li>
              ))}
            </WorkspaceGrid>
          ) : (
            <PageRows>
              {visible.map((row, index) => (
                <Fragment key={`${row.kind}:${row.id}`}>
                  {index > 0 ? <Separator /> : null}
                  {item(row)}
                </Fragment>
              ))}
            </PageRows>
          )}
        </div>
      )}
    </Section>
  );
}
