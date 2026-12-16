import {
  IconCalendarTime,
  IconChevronRight,
  IconClock,
  IconHistory,
  IconMessage,
  IconMessageOff,
  IconPlayerPlay,
  IconRobot,
  IconWorld,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useNavigate } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import {
  FieldError,
  InlineNotice,
  type PillTone,
  StatusPill,
  TONE_TEXT,
} from "@/components/connections/liquid-parts";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { DeleteRow } from "@/components/routines/delete-row";
import { routinesOf } from "@/components/routines/new-routine-page";
import {
  RoutineDetailMissing,
  useDeletedHere,
} from "@/components/routines/routine-detail-missing";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { relativeTime } from "@/lib/relative-time";
import { routineDoes } from "@/lib/routines/merged";
import {
  deleteRoutineMutationKey,
  deleteRoutineMutationOptions,
  runRoutineNowMutationOptions,
  setRoutineEnabledMutationOptions,
} from "@/lib/routines/mutations";
import {
  type RoutineRecord,
  routineRunsQueryOptions,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { lastRunLabel, RUN_SOURCE, RunStatus } from "./routine-runs";

/** The browser's own time zone, for saying a schedule's only where it differs. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

/**
 * When a routine starts, as its row says it: the schedule, with its time zone only where it isn't
 * the reader's own. "Weekdays at 09:00" in Madrid, read in Madrid, needs no zone; read in New York
 * it does. The details always name the zone.
 */
export function scheduleWords(
  routine: Pick<RoutineRecord, "schedule" | "timezone">,
  localZone: string = viewerTimeZone(),
): string {
  return routine.timezone === localZone
    ? routine.schedule
    : `${routine.schedule} · ${routine.timezone}`;
}

/**
 * When it runs next. Enabled only: the store recomputes nextRunAt on a schedule change or
 * re-enable, so a paused routine's stamp is frozen in the past. A stamp in the past is a firing the
 * sweep has not picked up, and "Next 5 hours ago" is nonsense, so it is said as Due.
 */
function nextRunWords(routine: RoutineRecord): {
  text: string;
  tone: PillTone;
} {
  if (!routine.enabled) return { text: "Paused", tone: "neutral" };
  if (new Date(routine.nextRunAt).getTime() <= Date.now())
    return { text: "Due", tone: "warning" };
  return { text: relativeTime(routine.nextRunAt), tone: "neutral" };
}

/**
 * Every firing of one routine, newest first, each linking to the conversation it ran in. A run's
 * reason, a skipped one's included, is the server's own words under it; nothing is inferred from a
 * status. Polled with the routine's runs read, so the one Run now started appears without a reload.
 */
function RoutineRuns({ routine }: { routine: RoutineRecord }) {
  const runs = useQuery(routineRunsQueryOptions(routine.id));
  return (
    <PageSection title="Runs">
      {runs.isPending ? (
        <LoadingRows label="Loading its runs" media="none" rows={2} />
      ) : runs.error ? (
        <InlineNotice
          className="mt-3"
          onRetry={() => runs.refetch()}
          retrying={runs.isFetching}
          retryLabel="Retry"
        >
          Couldn't load its runs. Try again.
        </InlineNotice>
      ) : runs.data.length ? (
        <PageRows className="liquid-fade-in">
          {runs.data.map((run, index) => (
            <Fragment key={run.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>
                    <RunStatus status={run.status} />
                  </ItemTitle>
                  {/* The dot's width and its gap, so the lines under a status start at its word. */}
                  <ItemDescription className="pl-3.5 tabular-nums">
                    {RUN_SOURCE[run.source] ?? "Scheduled"} ·{" "}
                    {relativeTime(run.startedAt)}
                  </ItemDescription>
                  {run.error ? (
                    <ItemDescription className="line-clamp-none pl-3.5">
                      {run.error}
                    </ItemDescription>
                  ) : null}
                </ItemContent>
                {routine.channel.gone ? null : (
                  <ItemActions>
                    <Button
                      render={(props) => (
                        <Link
                          {...props}
                          params={{ channelId: routine.channel.id }}
                          to="/channel/$channelId"
                        />
                      )}
                      size="sm"
                      variant="ghost"
                    >
                      Open conversation
                    </Button>
                  </ItemActions>
                )}
              </Item>
            </Fragment>
          ))}
        </PageRows>
      ) : (
        <PageEmpty icon={IconHistory}>
          No runs yet. Each run shows up here with how it went.
        </PageEmpty>
      )}
    </PageSection>
  );
}

/**
 * A scheduled routine's page at `/routines/schedules/$routineId`, reached from its row on a
 * Routines list, as a goal's and a check-in's are. It was a dialog over the list.
 *
 * Read from the routines list rather than a read of its own, so the row and the page are the same
 * record. `agentId` is the Bot whose Routines page it came from, for the back link.
 */
export function RoutineRoutePage({
  routineId,
  agentId,
}: {
  routineId: string;
  agentId?: string;
}) {
  const routines = useQuery(routinesQueryOptions());
  const bots = useQuery(agentListQueryOptions());
  const hidden = useQuery(agentListQueryOptions(true));
  const deleted = useDeletedHere<string>(
    deleteRoutineMutationKey,
    (id) => id === routineId,
  );
  const back = routinesOf(agentId);
  const routine = routines.data?.routines.find((row) => row.id === routineId);
  if (!routine)
    return (
      <RoutineDetailMissing
        back={back}
        deleted={deleted}
        icon={IconCalendarTime}
        kind="routine"
        read={routines}
      />
    );
  // A routine outlives hiding its Bot, so a hidden Bot still names it.
  const botName = [...(bots.data ?? []), ...(hidden.data ?? [])].find(
    (bot) => bot.id === routine.agentId,
  )?.name;
  return (
    <RoutinePage
      back={back}
      bot={
        agentId === undefined
          ? { id: routine.agentId, name: botName ?? "A Bot" }
          : undefined
      }
      key={routine.id}
      routine={routine}
    />
  );
}

/**
 * Everything about one scheduled routine: switched, run, read back and deleted, each the same write
 * it always was. The switch takes effect when switched, Run now does real work, and Delete, the last
 * row of the actions, asks first, then returns to the list.
 */
export function RoutinePage({
  routine,
  bot,
  back,
}: {
  routine: RoutineRecord;
  /** The Bot it belongs to, from the every-Bot list. Absent from the Bot's own list. */
  bot?: { id: string; name: string };
  /** The Routines list it came from. */
  back: LinkProps;
}) {
  const navigate = useNavigate();
  const setEnabled = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const runNow = useMutation(runRoutineNowMutationOptions(queryClient));
  const remove = useMutation(deleteRoutineMutationOptions(queryClient));
  const [confirming, setConfirming] = useState(false);
  const lastRun = lastRunLabel(routine.lastRun);
  const next = nextRunWords(routine);
  const failure = setEnabled.error ?? runNow.error;
  const does = routineDoes(routine);
  const facts = [
    {
      key: "schedule",
      icon: IconCalendarTime,
      label: "Schedule",
      value: routine.schedule,
      tone: "neutral" as PillTone,
    },
    {
      key: "zone",
      icon: IconWorld,
      label: "Time zone",
      value: routine.timezone,
      tone: "neutral" as PillTone,
    },
    {
      key: "next",
      icon: IconClock,
      label: "Next run",
      value: next.text,
      tone: next.tone,
    },
    {
      key: "last",
      icon: IconHistory,
      label: "Last run",
      value: lastRun.text,
      tone: lastRun.tone,
    },
  ];
  return (
    <PageShell
      backButton={{ label: "Routines", linkProps: back }}
      description={
        routine.enabled
          ? `${routine.schedule} · ${routine.timezone} · Acts`
          : "Paused. Nothing starts it until you turn it on."
      }
      title={routine.title ?? does}
    >
      {/* What can be done to it now. The page title names it, so this section has no heading. */}
      <PageSection>
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconClock />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>On</ItemTitle>
              <ItemDescription>
                {routine.enabled
                  ? "It runs on its schedule."
                  : "Paused. It won't run on its schedule."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {/* Binary and immediate: it takes effect when switched, there is no save. */}
              <Switch
                aria-label={`Enable the routine scheduled ${routine.schedule}`}
                checked={routine.enabled}
                disabled={setEnabled.isPending}
                onCheckedChange={(enabled) =>
                  setEnabled.mutate({ id: routine.id, enabled })
                }
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconPlayerPlay />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Run now</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {routine.enabled
                  ? "Runs it now, for real. The Bot does the work and posts in the conversation."
                  : "This routine is paused. Turn it on first."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {/* Clear but second: the switch above is what this page is for. */}
              <Button
                aria-label={`Run the routine scheduled ${routine.schedule} now`}
                disabled={!routine.enabled || runNow.isPending}
                onClick={() => runNow.mutate(routine.id)}
                size="sm"
                type="button"
                variant="secondary"
              >
                <IconPlayerPlay aria-hidden="true" />
                {runNow.isPending ? "Starting…" : "Run"}
              </Button>
            </ItemActions>
          </Item>
          <Separator />
          {routine.channel.gone ? (
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconMessageOff />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Conversation deleted</ItemTitle>
                <ItemDescription>
                  The conversation it posts in was deleted.
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <StatusPill tone="danger">Deleted</StatusPill>
              </ItemActions>
            </Item>
          ) : (
            <Item
              render={
                <Link
                  params={{ channelId: routine.channel.id }}
                  to="/channel/$channelId"
                />
              }
              size="sm"
            >
              <ItemMedia variant="icon">
                <IconMessage />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Open conversation</ItemTitle>
                <ItemDescription>
                  {routine.channel.title ?? "Untitled conversation"}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight
                  aria-hidden="true"
                  className="size-4 text-muted-foreground"
                />
              </ItemActions>
            </Item>
          )}
          {bot ? (
            <>
              <Separator />
              <Item
                render={
                  <Link
                    params={{ agentId: bot.id }}
                    to="/bots/$agentId/routines"
                  />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconRobot />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{bot.name}</ItemTitle>
                  <ItemDescription>
                    See this Bot's other routines.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight
                    aria-hidden="true"
                    className="size-4 text-muted-foreground"
                  />
                </ItemActions>
              </Item>
            </>
          ) : null}
          <Separator />
          <DeleteRow
            description="It stops for good."
            label={`Delete the routine scheduled ${routine.schedule}`}
            onClick={() => {
              remove.reset();
              setConfirming(true);
            }}
            title="Delete routine"
          />
        </PageRows>
        {failure ? (
          <FieldError className="mt-3">{failure.message}</FieldError>
        ) : null}
      </PageSection>

      <PageSection title="Details">
        <PageRows>
          {facts.map(({ key, icon: Icon, label, value, tone }, index) => (
            <Fragment key={key}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <Icon />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{label}</ItemTitle>
                </ItemContent>
                <ItemActions
                  className={cn(
                    "max-w-[60%] text-right text-sm tabular-nums",
                    TONE_TEXT[tone],
                  )}
                >
                  {value}
                </ItemActions>
              </Item>
            </Fragment>
          ))}
          {routine.title && routine.title !== does ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemContent>
                  {/* New routine's word for it. */}
                  <ItemTitle>What to do</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {does}
                  </ItemDescription>
                </ItemContent>
              </Item>
            </>
          ) : null}
        </PageRows>
      </PageSection>

      <RoutineRuns routine={routine} />

      {/* It names the schedule, the words a person reads first on the row. */}
      <Dialog onOpenChange={setConfirming} open={confirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete "{routine.schedule}"?</DialogTitle>
            <DialogDescription>
              This routine stops for good. You can't undo this.
            </DialogDescription>
          </DialogHeader>
          {remove.error ? (
            <DialogBody className="mt-4">
              <FieldError>{remove.error.message}</FieldError>
            </DialogBody>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setConfirming(false)}
              size="sm"
              type="button"
              variant="ghost"
            >
              Cancel
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(routine.id, {
                  // Usually the route has gone back already, on the list without it. This is
                  // for a list that couldn't be read again.
                  onSuccess: () => navigate({ ...back, replace: true }),
                })
              }
              size="sm"
              type="button"
              variant="destructive"
            >
              {remove.isPending ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
