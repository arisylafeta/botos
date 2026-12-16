import { IconClock, IconHistory, IconTrash } from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import {
  FieldError,
  InlineNotice,
} from "@/components/connections/liquid-parts";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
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
  /** The schedule a delete is being confirmed for. A second press deletes it. */
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  /** Which schedule's run history is open. One at a time, as on the Routines list. */
  const [historyId, setHistoryId] = useState<string | null>(null);
  if (routines === undefined)
    return (
      <PageSection title="Schedules">
        <InlineNotice className="mt-3">
          Couldn't load this goal's schedules. Reload the page.
        </InlineNotice>
      </PageSection>
    );
  if (routines.length === 0) return null;
  return (
    <PageSection title="Schedules">
      <PageRows>
        {routines.map((routine, index) => (
          <Fragment key={routine.id}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconClock />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{routine.schedule}</ItemTitle>
                <ItemDescription>
                  {completed
                    ? "The goal is completed, so this schedule won't start it again."
                    : routine.enabled
                      ? paused
                        ? `Starts it again when you resume it · ${routine.timezone}`
                        : `Starts it on a schedule · ${routine.timezone}`
                      : "Off. This schedule won't start it."}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                {completed ? null : (
                  <Switch
                    aria-label={`Start it ${routine.schedule}`}
                    checked={routine.enabled}
                    disabled={
                      setEnabled.isPending &&
                      setEnabled.variables?.id === routine.id
                    }
                    onCheckedChange={(next) =>
                      setEnabled.mutate({ id: routine.id, enabled: next })
                    }
                  />
                )}
                <Button
                  aria-label={
                    confirmingId === routine.id
                      ? `Confirm deleting the schedule ${routine.schedule}`
                      : `Delete the schedule ${routine.schedule}`
                  }
                  disabled={remove.isPending}
                  onClick={() => {
                    if (confirmingId !== routine.id) {
                      remove.reset();
                      setConfirmingId(routine.id);
                      return;
                    }
                    remove.mutate(routine.id, {
                      onSuccess: () => setConfirmingId(null),
                    });
                  }}
                  className={
                    confirmingId === routine.id
                      ? undefined
                      : "text-muted-foreground hover:text-foreground"
                  }
                  size={confirmingId === routine.id ? "sm" : "icon-sm"}
                  type="button"
                  variant={
                    confirmingId === routine.id ? "destructive" : "ghost"
                  }
                >
                  <IconTrash aria-hidden="true" />
                  {confirmingId === routine.id ? "Delete for good" : null}
                </Button>
              </ItemActions>
              <ItemFooter className="flex-wrap gap-2 pl-11">
                <LastRunChip lastRun={routine.lastRun} />
                <Button
                  aria-expanded={historyId === routine.id}
                  aria-label={`Run history for the schedule ${routine.schedule}`}
                  onClick={() =>
                    setHistoryId(historyId === routine.id ? null : routine.id)
                  }
                  className="text-muted-foreground aria-expanded:text-foreground"
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <IconHistory aria-hidden="true" />
                  History
                </Button>
              </ItemFooter>
              {historyId === routine.id ? (
                // An inset of its own under the row, not a rule across the card.
                <div className="liquid-fade-in basis-full">
                  <RoutineRuns routine={routine} />
                </div>
              ) : null}
            </Item>
          </Fragment>
        ))}
      </PageRows>
      {setEnabled.error || remove.error ? (
        <FieldError className="mt-3">
          {setEnabled.error?.message ?? remove.error?.message}
        </FieldError>
      ) : null}
    </PageSection>
  );
}
