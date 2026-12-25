import { createFileRoute } from "@tanstack/react-router";
import { CAPABILITIES_SHELL_CLASS } from "@/components/connections/liquid-parts";
import { PageShell } from "@/components/layout/page-shell";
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
    <PageShell
      action={<NewRoutineButton />}
      className={`${CAPABILITIES_SHELL_CLASS} [&_[data-slot=item-media]]:size-5 [&_[data-slot=item-media]]:bg-transparent [&_[data-slot=item-media]]:text-muted-foreground [&_[data-slot=item]:has([data-slot=item-media])+[data-slot=separator][data-orientation=horizontal]]:ml-11`}
      description="Work your Bots do on their own."
      info="Routines run on a schedule, toward a goal, or by checking in when something changes. Ask a Bot to set one up, or use New routine."
      title="Routines"
    >
      {/* The title row has New routine, so the empty list does not repeat it. */}
      <RoutinesList emptyAction={false} />
      <CheckInsSwitchSection />
    </PageShell>
  );
}
