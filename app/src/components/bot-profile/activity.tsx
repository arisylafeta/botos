import {
  IconArrowsExchange,
  type IconBell,
  IconCalendarRepeat,
  IconChecks,
  IconChevronRight,
  IconClock,
  IconClockPlay,
  IconHelpCircle,
  IconHistory,
  IconListDetails,
  IconTargetArrow,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import {
  BotEmpty,
  BotRows,
  InlineError,
  RowsShimmer,
} from "@/components/bots/liquid";
import { PageSection } from "@/components/layout/page-shell";
import {
  Pill,
  RowAction,
  RowActions,
  SegmentedTabs,
} from "@/components/liquid";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  cancelFollowUpMutationOptions,
  stopHandoffMutationOptions,
} from "@/lib/bot-lifecycle/mutations";
import {
  type ActivityItem,
  type ActivityKind,
  type BotActivity,
  botActivityQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { proactiveSettingsQueryOptions } from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";

const ICONS: Record<ActivityKind, typeof IconBell> = {
  routine: IconCalendarRepeat,
  responsibility: IconTargetArrow,
  handoff: IconArrowsExchange,
  approval: IconChecks,
  question: IconHelpCircle,
  follow_up: IconClockPlay,
};

const KIND_LABEL: Record<ActivityKind, string> = {
  routine: "Routine",
  responsibility: "Goal",
  handoff: "Delegated task",
  approval: "Approval",
  question: "Question",
  follow_up: "Follow-up",
};

/** Statuses that ended badly, so their pill is red. */
const FAILED = new Set(["failed", "error", "denied", "cancelled", "timed_out"]);

/** "timed_out" as "Timed out": the ledger's word, said as a label. */
function statusLabel(status: string): string {
  const words = status.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Where an item opens: its conversation when it has one, otherwise the screen that owns its kind. */
function linkFor(item: ActivityItem, agentId: string) {
  if (item.channelId)
    return (
      <Link to="/channel/$channelId" params={{ channelId: item.channelId }} />
    );
  switch (item.kind) {
    case "approval":
    case "question":
      return <Link params={{ agentId }} to="/bots/$agentId" />;
    case "responsibility":
      return <Link params={{ agentId }} to="/bots/$agentId/routines" />;
    case "routine":
      return <Link params={{ agentId }} to="/bots/$agentId/routines" />;
    default:
      return null;
  }
}

function ActivityRow({
  agentId,
  item,
  live = false,
}: {
  agentId: string;
  item: ActivityItem;
  /** Under way now: its status pill carries a dot, amber when it is waiting on the person. */
  live?: boolean;
}) {
  const stop = useMutation(stopHandoffMutationOptions(queryClient));
  const cancel = useMutation(cancelFollowUpMutationOptions(queryClient));
  const Icon = ICONS[item.kind];
  const link = linkFor(item, agentId);
  const when = relativeTime(item.at);
  const control = item.stoppable ? (
    <RowAction
      disabled={stop.isPending}
      onSelect={() => stop.mutate({ agentId, id: item.id })}
    >
      {stop.isPending ? "Stopping…" : "Stop"}
    </RowAction>
  ) : item.cancellable ? (
    <RowAction
      disabled={cancel.isPending}
      onSelect={() => cancel.mutate({ agentId, id: item.id })}
    >
      {cancel.isPending ? "Cancelling…" : "Cancel"}
    </RowAction>
  ) : null;
  const content = (
    <>
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      {/*
       * The title, whole on two lines before it is cut (and whole on hover), then one quiet line
       * under it that leads with where the work stands, as a pill, so a list of rows can be read
       * down its second line alone.
       */}
      <ItemContent className="min-w-0">
        {/* Its own span: `ItemTitle` cuts a bare string to one line, and a title gets two. */}
        <ItemTitle className="w-auto" title={item.title}>
          <span className="line-clamp-2 min-w-0 text-pretty">{item.title}</span>
        </ItemTitle>
        <ItemDescription className="line-clamp-none flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
          <Pill
            dot={live}
            tone={
              item.needsYou
                ? "warning"
                : live
                  ? "success"
                  : FAILED.has(item.status)
                    ? "danger"
                    : "neutral"
            }
          >
            {item.needsYou ? "Needs you" : statusLabel(item.status)}
          </Pill>
          <span>
            {KIND_LABEL[item.kind]}
            {when ? ` · ${when}` : ""}
            {item.detail ? ` · ${item.detail}` : ""}
          </span>
        </ItemDescription>
      </ItemContent>
    </>
  );
  /*
   * A row with a Stop or Cancel keeps the row itself unlinked, so the button is not nested inside a
   * link; the conversation is still one click away through the title's own link.
   */
  if (control) {
    return (
      <Item className="flex-nowrap" size="sm">
        {content}
        {/* One group at the row's end; on a phone it folds into a single "more" button, so the
            title keeps the row's width and nothing wraps under it. */}
        <ItemActions>
          <RowActions label={`Actions for ${item.title}`}>
            {link ? <RowAction render={link}>Open</RowAction> : null}
            {control}
          </RowActions>
        </ItemActions>
      </Item>
    );
  }
  return link ? (
    <Item render={link} size="sm">
      {content}
    </Item>
  ) : (
    <Item size="sm">{content}</Item>
  );
}

/** How many running or scheduled items the Bot's page shows before "All activity". */
const GLANCE = 3;

/**
 * Running work first, then what is lined up, then the goals that wait to be asked, as many as the
 * Bot's page shows.
 */
function upcomingOf(activity: BotActivity | undefined) {
  return activity
    ? [
        ...activity.inProgress.map((item) => ({ item, live: true })),
        ...activity.scheduled.map((item) => ({ item, live: false })),
        ...(activity.onDemand ?? []).map((item) => ({ item, live: false })),
      ].slice(0, GLANCE)
    : [];
}

/**
 * The Bot page's view of its activity: what is under way and what is lined up, so either is seen
 * without opening anything, then a row to the full lists. Running work comes first, with its dot.
 *
 * Only when there is something running or lined up. With nothing to show, a whole section for one
 * row to the full lists is a heading over nothing; that row joins "For you" instead, through
 * `BotActivityRow`.
 *
 * The full lists used to sit here and ran on for screens; finished work is the long part and the
 * least urgent, so it lives only on the Activity page.
 */
export function BotActivityGlance({ agentId }: { agentId: string }) {
  const activity = useQuery(botActivityQueryOptions(agentId));
  const upcoming = upcomingOf(activity.data);
  if (activity.isPending || upcoming.length === 0) return null;
  return (
    <PageSection title="Activity">
      <BotRows>
        {upcoming.map(({ item, live }) => (
          <Fragment key={item.id}>
            <ActivityRow agentId={agentId} item={item} live={live} />
            <Separator />
          </Fragment>
        ))}
        <AllActivityItem activity={activity.data} agentId={agentId} />
      </BotRows>
    </PageSection>
  );
}

/**
 * The row to a Bot's activity, inside "For you", for when nothing is running or lined up and
 * `BotActivityGlance` draws no section of its own. Starts with a separator, because it follows the
 * card's other rows.
 */
export function BotActivityRow({ agentId }: { agentId: string }) {
  const activity = useQuery(botActivityQueryOptions(agentId));
  if (activity.isPending || upcomingOf(activity.data).length > 0) return null;
  return (
    <>
      <Separator />
      <AllActivityItem
        activity={activity.data}
        agentId={agentId}
        title="Activity"
      />
    </>
  );
}

function AllActivityItem({
  activity,
  agentId,
  title = "All activity",
}: {
  activity: BotActivity | undefined;
  agentId: string;
  title?: string;
}) {
  return (
    <Item
      render={<Link params={{ agentId }} to="/bots/$agentId/activity" />}
      size="sm"
    >
      {/* Always its tile: without one its text started 44px left of every row above it. */}
      <ItemMedia variant="icon">
        <IconHistory />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription className="tabular-nums">
          {activity
            ? activitySummary(activity)
            : "Couldn't load this Bot's activity."}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/**
 * The Bot page's one line about its activity: what is running, what is lined up and which goals
 * wait to be asked. Finished work is only counted when there is nothing else to say. A goal that
 * runs only when asked is never "scheduled": it was, and a Bot with one routine read "2 scheduled".
 */
export function activitySummary(activity: BotActivity): string {
  const onDemand = activity.onDemand?.length ?? 0;
  const parts = [
    activity.inProgress.length
      ? `${activity.inProgress.length} in progress`
      : null,
    activity.scheduled.length ? `${activity.scheduled.length} scheduled` : null,
    onDemand ? `${onDemand} on demand` : null,
  ].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  return activity.completed.length
    ? "Nothing running or scheduled"
    : "No tasks, routines or goals yet";
}

/**
 * Whether a lined-up item is one of the Bot's routines (a goal and a check-in are routines too), so
 * its Routines page lists it. A follow-up the Bot scheduled for itself, a queued run of a goal and a
 * delegated task waiting its turn are not on that page; they stay on this one, under Scheduled.
 */
export function isRoutine(item: ActivityItem): boolean {
  return (
    item.kind === "routine" ||
    (item.kind === "responsibility" &&
      !item.id.startsWith("responsibility-run:"))
  );
}

/**
 * What the row to the Bot's Routines says: how many of its routines are lined up, and how many wait
 * to be asked. It counts only what the Routines page lists, as that page lists it: a routine that
 * runs a goal is one of the goal's starts (`goalRoutineIds`), not a second row, and each check-in
 * that is on is lined up too (`checkIns`).
 *
 * FOUND IN REVIEW: a goal and the routine that runs it counted as "2 scheduled", and check-ins not
 * at all, while the Routines page showed one row for the goal and one for the check-in.
 */
export function routinesSummary(
  activity: BotActivity,
  routinesPage: {
    /** The routines the Routines page draws under a goal (`goalId`). */
    goalRoutineIds: ReadonlySet<string>;
    /** How many of the Bot's check-ins are on. */
    checkIns: number;
  } = { goalRoutineIds: new Set(), checkIns: 0 },
): string {
  const scheduled =
    activity.scheduled.filter(
      (item) =>
        isRoutine(item) &&
        !(
          item.kind === "routine" &&
          routinesPage.goalRoutineIds.has(item.id.slice("routine:".length))
        ),
    ).length + routinesPage.checkIns;
  const onDemand = (activity.onDemand ?? []).filter(isRoutine).length;
  const parts = [
    scheduled ? `${scheduled} scheduled` : null,
    onDemand ? `${onDemand} on demand` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "No routines yet.";
}

/**
 * In progress, Scheduled and Completed, read from the ledgers the work already lives in, and the
 * Bot's actions in the trail. Scheduled lists what the Bot lined up outside its routines (its own
 * follow-ups, queued runs, delegated tasks), each with its Cancel, and ends on a row to the Bot's
 * Routines for the rest.
 */
type ActivityTab = "inProgress" | "scheduled" | "completed";

const TAB_EMPTY: Record<ActivityTab, string> = {
  inProgress: "Nothing is running or waiting on you.",
  scheduled: "",
  completed: "No tasks, routines or goals have finished yet.",
};

export function BotActivitySections({ agentId }: { agentId: string }) {
  const activity = useQuery(botActivityQueryOptions(agentId));
  // What the Routines page reads, to count its rows as it draws them (`routinesSummary`).
  const routines = useQuery(routinesQueryOptions());
  const checkIns = useQuery(proactiveSettingsQueryOptions());
  // The list the person chose. Until they choose, the first one with something in it.
  const [picked, setPicked] = useState<ActivityTab | null>(null);
  if (activity.isPending)
    return (
      <>
        {/* The tabs' 40px, then the list. */}
        <div aria-hidden className="h-10" />
        <RowsShimmer label="Loading this Bot's activity" rows={3} />
      </>
    );
  if (activity.error)
    return (
      <InlineError
        onRetry={() => void activity.refetch()}
        retrying={activity.isFetching}
      >
        Couldn't load this Bot's activity.
      </InlineError>
    );
  const lists: Record<ActivityTab, ActivityItem[]> = {
    inProgress: activity.data.inProgress,
    // The Bot's routines are counted on their own row, below.
    scheduled: activity.data.scheduled.filter((item) => !isRoutine(item)),
    completed: activity.data.completed,
  };
  // A Bot whose only lined-up work is its routines opens on Scheduled, where the row to them is,
  // rather than on an empty In progress.
  const hasRoutines =
    activity.data.scheduled.some(isRoutine) ||
    (activity.data.onDemand ?? []).some(isRoutine);
  const tab =
    picked ??
    (["inProgress", "scheduled"] as const).find(
      (key) => lists[key].length > 0,
    ) ??
    (hasRoutines
      ? "scheduled"
      : lists.completed.length
        ? "completed"
        : "inProgress");
  const items = lists[tab];
  return (
    <>
      {/*
       * Three lists of the same kind of row are one list with three views: one is on screen at a
       * time, so two empty ones are two counts rather than two boxes saying "nothing".
       */}
      <section>
        <SegmentedTabs
          aria-label="Activity"
          className="max-w-full"
          onValueChange={setPicked}
          options={[
            {
              value: "inProgress",
              label: "In progress",
              count: lists.inProgress.length,
            },
            {
              value: "scheduled",
              label: "Scheduled",
              count: lists.scheduled.length,
            },
            {
              value: "completed",
              label: "Completed",
              count: lists.completed.length,
            },
          ]}
          size="md"
          value={tab}
        />
        {items.length === 0 && tab !== "scheduled" ? (
          <BotEmpty compact icon={IconHistory}>
            {TAB_EMPTY[tab]}
          </BotEmpty>
        ) : (
          <BotRows>
            {items.map((item, index) => (
              <Fragment key={item.id}>
                {index > 0 ? <Separator /> : null}
                <ActivityRow
                  agentId={agentId}
                  item={item}
                  live={tab === "inProgress"}
                />
              </Fragment>
            ))}
            {tab === "scheduled" ? (
              <>
                {items.length > 0 ? <Separator /> : null}
                {/*
                 * The Bot's routines have one page, its Routines. This row goes there instead of
                 * listing them a second time.
                 */}
                <Item
                  render={
                    <Link params={{ agentId }} to="/bots/$agentId/routines" />
                  }
                  size="sm"
                >
                  <ItemMedia variant="icon">
                    <IconClock />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>Routines</ItemTitle>
                    <ItemDescription className="tabular-nums">
                      {routinesSummary(activity.data, {
                        goalRoutineIds: new Set(
                          (routines.data?.routines ?? [])
                            .filter((routine) => routine.goalId)
                            .map((routine) => routine.id),
                        ),
                        checkIns: (checkIns.data ?? []).filter(
                          (checkIn) =>
                            checkIn.agentId === agentId && checkIn.enabled,
                        ).length,
                      })}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <IconChevronRight className="size-4 text-muted-foreground" />
                  </ItemActions>
                </Item>
              </>
            ) : null}
          </BotRows>
        )}
      </section>
      <BotActionsSection agentId={agentId} />
    </>
  );
}

/**
 * Where this Bot's actions are: the audit trail, narrowed to it.
 *
 * The lists above are tasks, routines and goals. A file saved, a page opened or an app called in a
 * conversation is none of those, so a Bot could work all day and this page said nothing had
 * finished. Those actions are recorded once, in the trail, with whether each was allowed, blocked
 * or did not happen; this links there rather than keeping a second copy here. Only for someone who
 * can open the trail: Settings › Activity in the personal edition, Admin › Audit for an admin.
 */
function BotActionsSection({ agentId }: { agentId: string }) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const admin = useQuery(currentUserQueryOptions()).data?.role === "admin";
  if (!personal && !admin) return null;
  return (
    <PageSection title="Actions">
      <BotRows>
        <Item
          render={
            personal ? (
              <Link search={{ bot: agentId }} to="/settings/activity" />
            ) : (
              <Link search={{ bot: agentId }} to="/admin/audit" />
            )
          }
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconListDetails />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Every action this Bot took</ItemTitle>
            <ItemDescription>
              See the files, pages and apps it used, and which were allowed,
              blocked or didn't happen.
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </BotRows>
    </PageSection>
  );
}
