import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceShell } from "@/components/layout/workspace-shell";
import { CheckInsSwitchSection } from "@/components/routines/check-ins-switch";
import { NewRoutineButton } from "@/components/routines/new-routine-button";
import { RoutinesList } from "@/components/routines/routines-list";

/**
 * Every Bot's routines on one page: its routines, its goals and its check-ins, as one list. The
 * every-Bot scope of Routines, in the main menu beside Bots; each Bot's own are on its page
 * (`bots.$agentId.routines.tsx`). New routine has its own screen at `/routines/new`.
 *
 * Not Admin: a routine is something anybody has, scoped to the signed-in person on every read and
 * write. The switch for every Bot's check-ins at once sits under the list, in a section of its own.
 */
export const Route = createFileRoute("/_authed/_app/routines")({
  component: RoutinesPage,
});

function RoutinesPage() {
  return (
    <WorkspaceShell
      action={<NewRoutineButton />}
      description="Your Bots work on their own: on a schedule, toward a goal, or by checking in when something changes. Ask a Bot to set one up, or use New routine."
      title="Routines"
    >
      {/* The title row has New routine, so the empty list does not repeat it. */}
      <RoutinesList emptyAction={false} layout="grid" />
      <CheckInsSwitchSection />
    </WorkspaceShell>
  );
}
