import {
  IconCalendarTime,
  IconChevronRight,
  IconClock,
  IconHistory,
  IconLoader2,
  IconMessage,
  IconMessageOff,
  IconPencil,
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
import { InfoTip, PrimaryButton, useConfirm } from "@/components/liquid";
import { DeleteRow } from "@/components/routines/delete-row";
import { EditRoutineDialog } from "@/components/routines/edit-routine-dialog";
import { routinesOf } from "@/components/routines/new-routine-page";
import {
  RoutineDetailMissing,
  useDeletedHere,
} from "@/components/routines/routine-detail-missing";
import { useRoutineRuns } from "@/components/routines/use-routine-runs";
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
import { deleteQuestion } from "@/lib/delete-question";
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
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { lastRunLabel, RUN_SOURCE, RunPill } from "./routine-runs";

export { runStatusOf } from "./routine-runs";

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
  const runs = useRoutineRuns(routine.id);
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
          Couldn't load runs.
        </InlineNotice>
      ) : runs.data.length ? (
        <PageRows className="liquid-fade-in">
          {runs.data.map((run, index) => (
            <Fragment key={run.id}>
              {index > 0 ? <Separator /> : null}
              {/* The row is the way to the conversation it ran in, while there is one. */}
              <Item
                render={
                  routine.conversation.gone ? undefined : (
                    <Link
                      params={{ channelId: routine.conversation.id }}
                      to="/channel/$channelId"
                    />
                  )
                }
                size="sm"
              >
                <ItemContent className="min-w-0">
                  <ItemTitle>{RUN_SOURCE[run.source] ?? "Scheduled"}</ItemTitle>
                  <ItemDescription className="line-clamp-none tabular-nums">
                    {relativeTime(run.startedAt)}
                    {run.error ? ` · ${run.error}` : null}
                  </ItemDescription>
                </ItemContent>
                <ItemActions className="shrink-0 self-start sm:self-center">
                  <RunPill status={run.status} />
                  {routine.conversation.gone ? null : (
                    <>
                      <span className="sr-only">Open conversation</span>
                      <IconChevronRight
                        aria-hidden="true"
                        className="size-4 text-muted-foreground"
                      />
                    </>
                  )}
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      ) : (
        <PageEmpty icon={IconHistory} title="No runs yet" />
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
    (bot) => bot.id === routine.botId,
  )?.name;
  return (
    <RoutinePage
      back={back}
      bot={
        agentId === undefined
          ? { id: routine.botId, name: botName ?? "A Bot" }
          : undefined
      }
      key={routine.id}
      routine={routine}
    />
  );
}

/**
 * Everything about one scheduled routine: switched, run, changed, read back and deleted, each the
 * same write it always was. The switch takes effect when switched, Run now does real work, Edit
 * routine opens the fields New routine asks for, and Delete, the last row of the actions, asks first
 * in a glass alert, then returns to the list. A delete that is refused is said under the card, where
 * Delete can be asked again.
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
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState(false);
  const lastRun = lastRunLabel(routine.lastRun);
  const next = nextRunWords(routine);
  const failure = setEnabled.error ?? runNow.error ?? remove.error;
  const does = routineDoes(routine);
  // What the page's heading and the Routines list call it.
  const named = routine.title ?? does;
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
      description={routine.enabled ? scheduleWords(routine) : "Paused"}
      title={named}
      width="wide"
    >
      <div className="mt-4 grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 flex flex-col">
          <PageSection className="mt-0 md:mt-0" title="Details">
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
                        // A plain fact is the foreground's: only a state worth noticing takes a tone.
                        tone === "neutral"
                          ? "text-foreground"
                          : TONE_TEXT[tone],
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
        </div>

        <aside className="lg:sticky lg:top-6">
          <PageSection className="mt-0 md:mt-0" title="Actions">
            <PageRows>
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconClock />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>Enabled</ItemTitle>
                  <ItemDescription>
                    {routine.enabled ? "Runs on schedule." : "Paused."}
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
                  <ItemTitle className="flex items-center gap-1">
                    Run now
                    <InfoTip label="About Run now">
                      Runs immediately and posts the result in the conversation.
                    </InfoTip>
                  </ItemTitle>
                  {!routine.enabled ? (
                    <ItemDescription>Enable routine to run.</ItemDescription>
                  ) : null}
                </ItemContent>
                <ItemActions>
                  {/*
                   * The page's one bold action, in glass. It says it is on its way while the request is
                   * out: the promise keeps the button pending, and the label says so.
                   */}
                  <PrimaryButton
                    aria-busy={runNow.isPending || undefined}
                    aria-label={`Run the routine scheduled ${routine.schedule} now`}
                    disabled={!routine.enabled || runNow.isPending}
                    size="sm"
                    onClick={() =>
                      // The sentence under the card says a failure, from `runNow.error`.
                      runNow.mutateAsync(routine.id).catch(() => undefined)
                    }
                    type="button"
                  >
                    {runNow.isPending ? (
                      <IconLoader2
                        aria-hidden="true"
                        className="animate-spin motion-reduce:animate-none"
                      />
                    ) : (
                      <IconPlayerPlay aria-hidden="true" />
                    )}
                    {runNow.isPending ? "Starting…" : "Run"}
                  </PrimaryButton>
                </ItemActions>
              </Item>
              <Separator />
              {/* More than one value, so a dialog: the same fields New routine asks for. */}
              <Item
                render={
                  <button onClick={() => setEditing(true)} type="button" />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconPencil />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>Edit routine</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight
                    aria-hidden="true"
                    className="size-4 text-muted-foreground"
                  />
                </ItemActions>
              </Item>
              <Separator />
              {routine.conversation.gone ? (
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconMessageOff />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>Conversation deleted</ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <StatusPill tone="danger">Deleted</StatusPill>
                  </ItemActions>
                </Item>
              ) : (
                <Item
                  render={
                    <Link
                      params={{ channelId: routine.conversation.id }}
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
                      {routine.conversation.title ?? "Untitled conversation"}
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
                      <ItemDescription>View routines</ItemDescription>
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
                label={`Delete the routine scheduled ${routine.schedule}`}
                onClick={async () => {
                  remove.reset();
                  // It names the routine as its heading and its row do, never its schedule, which two
                  // can share.
                  const agreed = await confirm({
                    title: deleteQuestion(named, "Delete this routine?"),
                    description:
                      "This routine stops for good. You can't undo this.",
                    confirmLabel: "Delete Routine",
                  });
                  if (!agreed) return;
                  remove.mutate(routine.id, {
                    // Usually the route has gone back already, on the list without it. This is
                    // for a list that couldn't be read again.
                    onSuccess: () => navigate({ ...back, replace: true }),
                  });
                }}
                pending={remove.isPending}
                title="Delete routine"
              />
            </PageRows>
            {failure ? (
              <FieldError className="mt-3">{failure.message}</FieldError>
            ) : null}
          </PageSection>
        </aside>
      </div>

      <EditRoutineDialog
        onOpenChange={setEditing}
        open={editing}
        routine={routine}
      />

      {dialog}
    </PageShell>
  );
}
