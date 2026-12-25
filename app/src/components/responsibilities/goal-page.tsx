import {
  IconChevronRight,
  IconCircleCheck,
  IconFlag,
  IconHistory,
  IconMessage,
  IconPlayerPause,
  IconPlayerPlay,
  IconProgress,
  IconRepeat,
  IconRobot,
  IconTarget,
  IconWebhook,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useNavigate } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import {
  BotCard,
  BotEmpty,
  BotRows,
  InlineError,
  LIQUID_INSET,
  RowsShimmer,
} from "@/components/bots/liquid";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { GlassSwitch, Pill, useConfirm } from "@/components/liquid";
import { DeleteRow } from "@/components/routines/delete-row";
import { GoalSchedules } from "@/components/routines/goal-schedules";
import { routinesOf } from "@/components/routines/new-routine-page";
import {
  RoutineDetailMissing,
  useDeletedHere,
} from "@/components/routines/routine-detail-missing";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { BotMarkdown, markdownComponents } from "@/lib/markdown";
import {
  deleteResponsibilityMutationKey,
  deleteResponsibilityMutationOptions,
  type ResponsibilityRecord,
  responsibilitiesQueryOptions,
  responsibilityActionMutationOptions,
  responsibilityKeys,
  type TriggerRecord,
  updateResponsibility,
} from "@/lib/responsibilities";
import { describeEvent, eventIdentifier } from "@/lib/routines/events";
import { goalStarts } from "@/lib/routines/merged";
import {
  type RoutineRecord,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { KIND_LABEL, Triggers } from "./triggers";
import { useGoalRuns, useGoalTriggers } from "./use-goal-reads";

/** A responsibility's state, as a word and as the mark its row leads with. */
const STATUS: Partial<
  Record<string, { label: string; icon: typeof IconTarget }>
> = {
  active: { label: "Active", icon: IconTarget },
  paused: { label: "Paused", icon: IconPlayerPause },
  completed: { label: "Completed", icon: IconCircleCheck },
};

/**
 * A responsibility's state as a word and a mark. A state a newer server sends that this app doesn't
 * know has no word, and the plain goal mark.
 */
export function goalStatusOf(status: string): {
  label: string | null;
  icon: typeof IconTarget;
} {
  return STATUS[status] ?? { label: null, icon: IconTarget };
}

/**
 * What a responsibility's page says under its title: its state, and while it is active, what starts
 * it. Computed from the queries on every render so it follows whatever the page just changed.
 *
 * The starts are the Routines list's own (`goalStarts`): the schedule of each enabled routine, then
 * its events, then its enabled triggers. A schedule that is switched off starts nothing, so a goal
 * with only that reads "Schedule off", as it does on the list.
 *
 * `triggers` is undefined until they load, and then nothing is said about what starts it rather than
 * "Runs when asked", which would be a claim about triggers nobody has read yet. An enabled schedule
 * is already known, so it is named at once. `routines` is undefined when they could not be read, and
 * then it is not "Runs when asked" either: schedules may run it that nobody could list.
 */
export function summaryFor(
  goal: ResponsibilityRecord,
  triggers: TriggerRecord[] | undefined,
  routines: readonly RoutineRecord[] | undefined,
): string {
  const status = goalStatusOf(goal.status).label;
  // A state this app doesn't know: nothing it can say about it, or about what starts it.
  if (status === null) return "";
  if (goal.status === "completed") return status;
  if (goal.status === "paused")
    return `${status} · Nothing starts it until you resume it`;
  const starts = goalStarts(
    goal,
    triggers
      ?.filter((trigger) => trigger.enabled)
      .map((trigger) => `${KIND_LABEL[trigger.kind]} trigger`),
    routines,
    describeEvent,
  );
  if (starts === null) return status;
  return `${status} · ${starts === "When you ask" ? "Runs when asked" : starts}`;
}

/**
 * A goal's page at `/routines/goals/$goalId`, reached from its row on a Routines list.
 *
 * It was a dialog over the list, and a goal holds too much for one: four actions, three fields, where
 * it stands, its schedules, events and triggers, and its runs. In a dialog's scrolling body the
 * rounded sections shrank and clipped on any screen shorter than all of that, so it is a page, with
 * the page's own sections and its own scroller.
 *
 * Read from the goals list rather than a read of its own, so the row and the page are the same
 * record and every refetch reaches both. `agentId` is the Bot whose Routines page it came from, for
 * the back link; absent, it goes back to every Bot's.
 */
export function GoalRoutePage({
  goalId,
  agentId,
}: {
  goalId: string;
  agentId?: string;
}) {
  const goals = useQuery(responsibilitiesQueryOptions());
  const routines = useQuery(routinesQueryOptions());
  const bots = useQuery(agentListQueryOptions());
  const hidden = useQuery(agentListQueryOptions(true));
  const deleted = useDeletedHere<string>(
    deleteResponsibilityMutationKey,
    (id) => id === goalId,
  );
  const back = routinesOf(agentId);
  const goal = goals.data?.find((row) => row.id === goalId);

  if (goal) {
    const botName =
      [...(bots.data ?? []), ...(hidden.data ?? [])].find(
        (bot) => bot.id === goal.botId,
      )?.name ?? "A Bot";
    return (
      <GoalPage
        back={back}
        bot={{ id: goal.botId, name: botName }}
        goal={goal}
        key={goal.id}
        routines={
          routines.error
            ? undefined
            : (routines.data?.routines ?? []).filter(
                (routine) => routine.goalId === goal.id,
              )
        }
      />
    );
  }

  return (
    <RoutineDetailMissing
      back={back}
      deleted={deleted}
      icon={IconTarget}
      kind="goal"
      read={goals}
    />
  );
}

/**
 * What deleting a goal takes with it. The server deletes the routines that run it too; when they
 * couldn't be read, the sentence says so without claiming there are none.
 */
function deleteWords(routines: readonly RoutineRecord[] | undefined): string {
  if (routines === undefined)
    return "It stops for good, with its runs and any schedules that run it.";
  return routines.length > 0
    ? "It stops for good, with its schedules and its runs."
    : "It stops for good, with its runs.";
}

/**
 * Everything about one goal: what can be done to it now (pause, run, complete — each immediate),
 * its wording (a draft, saved by its own button), where it stands, what starts it (its schedules,
 * events and triggers), and its runs.
 */
export function GoalPage({
  goal,
  routines,
  bot,
  back,
}: {
  goal: ResponsibilityRecord;
  /**
   * The routines that run it: on the Routines list they are its starts, changed here. Undefined when
   * the routines could not be read, so what starts it and what a delete takes with it are not known.
   */
  routines: readonly RoutineRecord[] | undefined;
  /** The Bot that owns this goal, surfaced in the action rail. */
  bot?: { id: string; name: string };
  /** The Routines list it came from. */
  back: LinkProps;
}) {
  const formId = useId();
  const [title, setTitle] = useState(goal.title);
  const [instruction, setInstruction] = useState(goal.instruction);
  const [successCriteria, setSuccessCriteria] = useState(goal.successCriteria);
  const [recurring, setRecurring] = useState(goal.recurring);
  const [endsWhenMet, setEndsWhenMet] = useState(goal.endsWhenMet);
  const [criteriaMissing, setCriteriaMissing] = useState(false);
  const triggers = useGoalTriggers(goal.id);
  const action = useMutation(responsibilityActionMutationOptions(queryClient));
  const edit = useMutation({
    mutationFn: (patch: {
      title: string;
      instruction: string;
      successCriteria: string;
      recurring: boolean;
      endsWhenMet: boolean;
    }) => updateResponsibility(goal.id, patch),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: responsibilityKeys.all }),
  });
  const remove = useMutation(deleteResponsibilityMutationOptions(queryClient));
  const { confirm, dialog: confirmDialog } = useConfirm();
  const navigate = useNavigate();
  const changed =
    title !== goal.title ||
    instruction !== goal.instruction ||
    successCriteria !== goal.successCriteria ||
    recurring !== goal.recurring ||
    endsWhenMet !== goal.endsWhenMet;
  // Not known: the sentence that leaves no schedule out.
  const starters =
    routines === undefined || routines.some((routine) => routine.enabled)
      ? "schedules, events and triggers"
      : "events and triggers";
  const standing = [
    goal.progress
      ? {
          key: "progress",
          label: "Progress",
          icon: IconProgress,
          text: goal.progress,
        }
      : null,
    goal.lastResult
      ? {
          key: "result",
          label: "Last result",
          icon: IconFlag,
          text: goal.lastResult,
        }
      : null,
  ].filter((entry) => entry !== null);

  return (
    <PageShell
      backButton={{ label: "Routines", linkProps: back }}
      description={summaryFor(goal, triggers.data, routines)}
      title={goal.title}
      width="wide"
    >
      <div className="mt-4 grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 flex flex-col">
          <PageSection className="mt-0 md:mt-0" title="Details">
            <form
              id={formId}
              onSubmit={(event) => {
                event.preventDefault();
                // A goal that ends when met has nothing to meet without an outcome. Other goals may
                // have none, so the field is only required for this one.
                if (endsWhenMet && !successCriteria.trim()) {
                  setCriteriaMissing(true);
                  return;
                }
                edit.mutate({
                  title,
                  instruction,
                  successCriteria,
                  recurring,
                  endsWhenMet,
                });
              }}
            >
              <BotCard className="mt-2">
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor={`${formId}-title`}>Name</FieldLabel>
                    <Input
                      id={`${formId}-title`}
                      maxLength={160}
                      onChange={(event) => setTitle(event.target.value)}
                      required
                      value={title}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${formId}-instruction`}>
                      What to do
                    </FieldLabel>
                    <Textarea
                      id={`${formId}-instruction`}
                      maxLength={6000}
                      onChange={(event) => setInstruction(event.target.value)}
                      required
                      value={instruction}
                    />
                  </Field>
                  <Field data-invalid={criteriaMissing ? true : undefined}>
                    {/* As New routine asks it. A goal that ends when met can't leave it empty. */}
                    <FieldLabel htmlFor={`${formId}-criteria`}>
                      {endsWhenMet ? "Done when" : "Done when (optional)"}
                    </FieldLabel>
                    <Textarea
                      aria-invalid={criteriaMissing ? true : undefined}
                      aria-required={endsWhenMet ? true : undefined}
                      id={`${formId}-criteria`}
                      maxLength={3000}
                      onChange={(event) => {
                        setSuccessCriteria(event.target.value);
                        setCriteriaMissing(false);
                      }}
                      value={successCriteria}
                    />
                    {criteriaMissing ? (
                      <FieldError>
                        It ends when this is met, so say what done looks like.
                      </FieldError>
                    ) : null}
                  </Field>

                  <div className="flex flex-col gap-3 rounded-[10px] border border-hairline bg-muted/20 p-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="flex items-center gap-1.5 font-medium text-foreground text-sm">
                          <IconRepeat
                            aria-hidden="true"
                            className="size-4 text-muted-foreground"
                          />
                          Recurring
                        </p>
                        <p className="text-muted-foreground text-xs">
                          Runs again and again without completing itself.
                        </p>
                      </div>
                      <Switch
                        aria-label="Recurring goal"
                        checked={recurring}
                        onCheckedChange={(checked) => {
                          setRecurring(checked);
                          if (checked) {
                            setEndsWhenMet(false);
                            setCriteriaMissing(false);
                          }
                        }}
                      />
                    </div>
                    <Separator />
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="flex items-center gap-1.5 font-medium text-foreground text-sm">
                          <IconCircleCheck
                            aria-hidden="true"
                            className="size-4 text-muted-foreground"
                          />
                          Ends when met
                        </p>
                        <p className="text-muted-foreground text-xs">
                          Completes automatically once a run meets the done-when
                          criteria.
                        </p>
                      </div>
                      <Switch
                        aria-label="Ends when met"
                        checked={endsWhenMet}
                        onCheckedChange={(checked) => {
                          setEndsWhenMet(checked);
                          if (checked) setRecurring(false);
                          else setCriteriaMissing(false);
                        }}
                      />
                    </div>
                  </div>
                </FieldGroup>
                {edit.error ? (
                  <p className="mt-4 text-destructive text-sm" role="alert">
                    {edit.error.message}
                  </p>
                ) : null}
                {/* The form's buttons: the way back first, then Save. */}
                <div className="mt-6 flex flex-wrap justify-end gap-2">
                  <Button
                    className="rounded-full"
                    disabled={!changed || edit.isPending}
                    onClick={() => {
                      setTitle(goal.title);
                      setInstruction(goal.instruction);
                      setSuccessCriteria(goal.successCriteria);
                      setRecurring(goal.recurring);
                      setEndsWhenMet(goal.endsWhenMet);
                      setCriteriaMissing(false);
                      edit.reset();
                    }}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    Discard changes
                  </Button>
                  <Button
                    className="rounded-full"
                    disabled={!changed || edit.isPending}
                    size="sm"
                    type="submit"
                  >
                    {edit.isPending ? "Saving…" : "Save"}
                  </Button>
                </div>
              </BotCard>
            </form>
          </PageSection>

          {standing.length ? (
            <PageSection title="Where it stands">
              {/* The Bot's own account of it: read, not acted on, so tonal groups rather than rows. */}
              <div className="mt-4 flex flex-col gap-2">
                {standing.map(({ key, label, icon: Icon, text }) => (
                  <div
                    className={cn(LIQUID_INSET, "min-w-0 rounded-[12px] p-4")}
                    key={key}
                  >
                    <p className="flex items-center gap-2 font-medium text-muted-foreground text-xs">
                      <Icon
                        aria-hidden
                        className="size-4 shrink-0"
                        stroke={1.75}
                      />
                      {label}
                    </p>
                    <div className="mt-2 min-w-0">
                      <RunMarkdown>{text}</RunMarkdown>
                    </div>
                  </div>
                ))}
              </div>
            </PageSection>
          ) : null}

          <GoalSchedules
            completed={goal.status === "completed"}
            paused={goal.status === "paused"}
            routines={routines}
          />

          {goal.subscriptions.length > 0 ? (
            <PageSection title="Events">
              <BotRows>
                {goal.subscriptions.map((subscription, index) => (
                  <Fragment
                    key={`${subscription.source}:${subscription.eventType}`}
                  >
                    {index > 0 ? <Separator /> : null}
                    <Item size="sm">
                      <ItemMedia variant="icon">
                        <IconWebhook />
                      </ItemMedia>
                      <ItemContent className="min-w-0">
                        <ItemTitle>{describeEvent(subscription)}</ItemTitle>
                        {/* The exact identifier under the words: this is where a person checks it. */}
                        <ItemDescription className="line-clamp-none break-all">
                          {eventIdentifier(subscription)}
                        </ItemDescription>
                      </ItemContent>
                    </Item>
                  </Fragment>
                ))}
              </BotRows>
            </PageSection>
          ) : null}

          <Triggers goal={goal} />
          <Runs channelId={goal.conversationId} goalId={goal.id} />
        </div>

        <aside className="lg:sticky lg:top-6">
          <PageSection className="mt-0 md:mt-0" title="Actions">
            <BotRows>
              {goal.status !== "completed" ? (
                <>
                  <Item size="sm">
                    <ItemMedia variant="icon">
                      <IconTarget />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>Active</ItemTitle>
                      <ItemDescription>
                        {goal.status === "active"
                          ? `Its ${starters} start it.`
                          : `Paused. Its ${starters} won't start it.`}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <GlassSwitch
                        aria-busy={action.isPending || undefined}
                        aria-label="Active"
                        checked={goal.status === "active"}
                        readOnly={action.isPending}
                        onCheckedChange={(active) =>
                          action.mutate({
                            id: goal.id,
                            action: active ? "resume" : "pause",
                          })
                        }
                      />
                    </ItemActions>
                  </Item>
                  <Separator />
                </>
              ) : null}
              {goal.status === "active" ? (
                <>
                  <Item
                    render={
                      <button
                        disabled={action.isPending}
                        onClick={() =>
                          action.mutate({ id: goal.id, action: "run" })
                        }
                        type="button"
                      />
                    }
                    size="sm"
                  >
                    <ItemMedia variant="icon">
                      <IconPlayerPlay />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>Run now</ItemTitle>
                      <ItemDescription>
                        Runs it now, for real. The Bot does the work and can
                        post and take actions.
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                  <Separator />
                </>
              ) : null}
              {goal.status !== "completed" ? (
                <>
                  <Item
                    render={
                      <button
                        disabled={action.isPending}
                        onClick={() =>
                          action.mutate({ id: goal.id, action: "complete" })
                        }
                        type="button"
                      />
                    }
                    size="sm"
                  >
                    <ItemMedia variant="icon">
                      <IconCircleCheck />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>Complete</ItemTitle>
                      <ItemDescription>
                        Mark it done. Nothing starts it after this.
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                  <Separator />
                </>
              ) : null}
              <Item
                render={
                  <Link
                    params={{ channelId: goal.conversationId }}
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
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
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
                      <ItemDescription>View Bot routines</ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <IconChevronRight className="size-4 text-muted-foreground" />
                    </ItemActions>
                  </Item>
                </>
              ) : null}
              <Separator />
              <DeleteRow
                description={deleteWords(routines)}
                label={`Delete the goal ${goal.title}`}
                onClick={async () => {
                  remove.reset();
                  const agreed = await confirm({
                    title: `Delete “${goal.title}”?`,
                    description: `${deleteWords(routines)} You can't undo this.`,
                    confirmLabel: "Delete Goal",
                    tone: "destructive",
                  });
                  if (!agreed) return;
                  // A refusal is said under these rows (`remove.error`).
                  remove.mutate(goal.id, {
                    // Usually the route has gone back already, on the list without it. This is for a
                    // list that couldn't be read again.
                    onSuccess: () => void navigate({ ...back, replace: true }),
                  });
                }}
                title="Delete goal"
              />
            </BotRows>
            {action.error || remove.error ? (
              <InlineError>
                {(action.error ?? remove.error)?.message}
              </InlineError>
            ) : null}
          </PageSection>
        </aside>
      </div>

      {confirmDialog}
    </PageShell>
  );
}

const RUN_LABEL: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  waiting: "Waiting for you",
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
};
const RUN_TONE: Record<string, "neutral" | "success" | "warning" | "danger"> = {
  waiting: "warning",
  succeeded: "success",
  failed: "danger",
};

/**
 * The runs, newest first, polled while the page is open so the one Run now started appears and
 * moves through its states without a reload.
 */
function Runs({ goalId, channelId }: { goalId: string; channelId: string }) {
  const runs = useGoalRuns(goalId);
  return (
    <PageSection title="Runs">
      {runs.isPending ? (
        <RowsShimmer label="Loading its runs" rows={2} />
      ) : runs.error ? (
        <InlineError
          onRetry={() => void runs.refetch()}
          retrying={runs.isFetching}
        >
          Couldn't load its runs.
        </InlineError>
      ) : runs.data.length ? (
        <BotRows>
          {runs.data.map((run, index) => (
            <Fragment key={run.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconHistory />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle className="tabular-nums">
                    {new Date(run.createdAt).toLocaleString(undefined, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </ItemTitle>
                  <ItemDescription>
                    <Pill tone={RUN_TONE[run.status] ?? "neutral"}>
                      {RUN_LABEL[run.status] ?? run.status}
                    </Pill>
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    aria-label="Open the conversation this ran in"
                    className="rounded-full"
                    render={
                      <Link params={{ channelId }} to="/channel/$channelId" />
                    }
                    size="sm"
                    variant="ghost"
                  >
                    Open
                  </Button>
                </ItemActions>
                {run.waiting || run.error || run.replyText ? (
                  // What the run said, as an inset group under its own line.
                  <ItemFooter
                    className={cn(
                      LIQUID_INSET,
                      "min-w-0 flex-col items-stretch rounded-[8px] p-3",
                    )}
                  >
                    {run.waiting && (
                      <p>
                        Waiting for {run.waiting.kind}. Answer at the top of
                        this Bot's page or in the conversation.
                      </p>
                    )}
                    {run.error && (
                      <p className="text-muted-foreground">{run.error}</p>
                    )}
                    {run.replyText && (
                      <RunMarkdown>{run.replyText}</RunMarkdown>
                    )}
                  </ItemFooter>
                ) : null}
              </Item>
            </Fragment>
          ))}
        </BotRows>
      ) : (
        <BotEmpty compact icon={IconHistory}>
          No runs yet.
        </BotEmpty>
      )}
    </PageSection>
  );
}

/**
 * A Bot's own words, drawn the way the conversation draws them.
 *
 * Progress, the last result and each run's reply are the Bot's markdown, and shown as plain text
 * they read as literal asterisks and backticks. Same renderer and components as the transcript, kept
 * to the row's size: no heading scale, tight paragraph and list spacing.
 */
function RunMarkdown({ children }: { children: string }) {
  return (
    <BotMarkdown
      className="min-w-0 text-sm [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-sm [&_li]:my-0 [&_ol]:my-1 [&_p]:my-1 [&_ul]:my-1 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
      components={markdownComponents}
      mode="static"
    >
      {children}
    </BotMarkdown>
  );
}
