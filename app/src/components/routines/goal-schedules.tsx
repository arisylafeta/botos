import {
  IconClock,
  IconDots,
  IconHistory,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import {
  FieldError,
  InlineNotice,
} from "@/components/connections/liquid-parts";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { useConfirm } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { useIsMobile } from "@/hooks/use-mobile";
import {
  deleteRoutineMutationOptions,
  setRoutineEnabledMutationOptions,
} from "@/lib/routines/mutations";
import type { RoutineRecord } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { LastRunChip, RoutineRuns } from "./routine-runs";

/**
 * The routines that run a goal, on the goal's page. On the Routines list such a routine is a
 * start of the goal's row rather than a row of its own, so this is where it is switched off or
 * deleted, through the same mutations its own row used, and where its last run and its history are,
 * as its own row showed them (`routine-runs.tsx`).
 *
 * A row is its schedule, one line of what it does to the goal, its last run as a pill, its switch
 * with the state in a word, and one menu for the rest: its run history, and Delete, which asks
 * first in a glass alert. On a phone the pill drops under the text, so nothing crowds the title.
 */
export function GoalSchedules({
  paused = false,
  completed = false,
  routines,
}: {
  /** The goal is paused, so an enabled schedule waits for it to resume. */
  paused?: boolean;
  /**
   * The goal is completed. Nothing starts it again, and the server refuses to switch its schedules
   * back on, so they have no switch: they keep their history and Delete.
   */
  completed?: boolean;
  /** Undefined when the routines couldn't be read: the section says so, and lists nothing. */
  routines: readonly RoutineRecord[] | undefined;
}) {
  const setEnabled = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const remove = useMutation(deleteRoutineMutationOptions(queryClient));
  // One alert for the whole list, so no row carries a glass pane of its own.
  const { confirm, dialog } = useConfirm();
  // A phone has no room for a row of buttons: there they are one menu.
  const phone = useIsMobile();
  /** Which schedule's run history is open. One at a time, as on the Routines list. */
  const [historyId, setHistoryId] = useState<string | null>(null);
  if (routines === undefined)
    return (
      <PageSection title="Schedules">
        <InlineNotice className="mt-3">
          Couldn't load this goal's schedules. Try again in a moment.
        </InlineNotice>
      </PageSection>
    );
  if (routines.length === 0) return null;
  return (
    <PageSection title="Schedules">
      <PageRows>
        {routines.map((routine, index) => {
          /** Which schedule's run history is open: one at a time. */
          const toggleHistory = () =>
            setHistoryId(historyId === routine.id ? null : routine.id);
          const askToDelete = async () => {
            remove.reset();
            const agreed = await confirm({
              title: `Delete "${routine.schedule}"?`,
              description:
                "This schedule stops starting the goal, and its run history goes with it. You can't undo this.",
              confirmLabel: "Delete Schedule",
            });
            if (agreed) remove.mutate(routine.id);
          };
          return (
            <Fragment key={routine.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconClock />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle>{routine.schedule}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {completed
                      ? "The goal is completed, so this schedule won't start it again."
                      : routine.enabled
                        ? paused
                          ? `Starts it again when you resume it · ${routine.timezone}`
                          : `Starts it on a schedule · ${routine.timezone}`
                        : "Off. This schedule won't start it."}
                  </ItemDescription>
                </ItemContent>
                <div className="flex shrink-0 items-center max-sm:order-last max-sm:-mt-1.5 max-sm:basis-full max-sm:pl-11">
                  <LastRunChip lastRun={routine.lastRun} />
                </div>
                <ItemActions className="shrink-0 gap-1">
                  {completed ? null : (
                    <>
                      {/* The state in a word, so the switch is not read by its colour alone. */}
                      <span
                        aria-hidden="true"
                        className="w-6 text-right text-muted-foreground text-sm"
                      >
                        {routine.enabled ? "On" : "Off"}
                      </span>
                      <Switch
                        aria-label={`Start it ${routine.schedule}`}
                        checked={routine.enabled}
                        className="mx-1.5"
                        disabled={
                          setEnabled.isPending &&
                          setEnabled.variables?.id === routine.id
                        }
                        onCheckedChange={(next) =>
                          setEnabled.mutate({ id: routine.id, enabled: next })
                        }
                      />
                    </>
                  )}
                  {phone ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            aria-label={`More for the schedule ${routine.schedule}`}
                            className="text-muted-foreground max-sm:size-11"
                            size="icon-sm"
                            variant="ghost"
                          >
                            <IconDots />
                          </Button>
                        }
                      />
                      <DropdownMenuContent
                        align="end"
                        className="w-auto min-w-44"
                      >
                        <DropdownMenuGroup>
                          <DropdownMenuItem onClick={toggleHistory}>
                            <IconHistory />
                            {historyId === routine.id
                              ? "Hide run history"
                              : "Run history"}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={remove.isPending}
                            onClick={askToDelete}
                            variant="destructive"
                          >
                            <IconTrash />
                            Delete schedule
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <>
                      <Button
                        aria-expanded={historyId === routine.id}
                        aria-label={`Run history for the schedule ${routine.schedule}`}
                        className="text-muted-foreground hover:text-foreground aria-expanded:text-foreground"
                        onClick={toggleHistory}
                        size="icon-sm"
                        title="Run history"
                        type="button"
                        variant="ghost"
                      >
                        <IconHistory aria-hidden="true" />
                      </Button>
                      <Button
                        aria-label={`Delete the schedule ${routine.schedule}`}
                        className="text-muted-foreground hover:text-foreground"
                        disabled={remove.isPending}
                        onClick={askToDelete}
                        size="icon-sm"
                        title="Delete schedule"
                        type="button"
                        variant="ghost"
                      >
                        <IconTrash aria-hidden="true" />
                      </Button>
                    </>
                  )}
                </ItemActions>
                {historyId === routine.id ? (
                  // An inset of its own under the row, not a rule across the card.
                  <div className="liquid-fade-in order-last basis-full">
                    <RoutineRuns routine={routine} />
                  </div>
                ) : null}
              </Item>
            </Fragment>
          );
        })}
      </PageRows>
      {setEnabled.error || remove.error ? (
        <FieldError className="mt-3">
          {setEnabled.error?.message ?? remove.error?.message}
        </FieldError>
      ) : null}
      {dialog}
    </PageSection>
  );
}
