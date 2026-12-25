import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { CAPABILITIES_SHELL_CLASS } from "@/components/connections/liquid-parts";
import { PageShell } from "@/components/layout/page-shell";
import { CheckInsSwitchSection } from "@/components/routines/check-ins-switch";
import { NewRoutineButton } from "@/components/routines/new-routine-button";
import {
  type RoutineKindFilter,
  RoutinesList,
} from "@/components/routines/routines-list";

/**
 * Every Bot's routines on one page: its routines, its goals and its check-ins, as one list. The
 * every-Bot scope of Routines, in the main menu beside Bots; each Bot's own are on its page
 * (`bots.$agentId.routines.tsx`). New routine has its own screen at `/routines/new`.
 *
 * Not Admin: a routine is something anybody has, scoped to the signed-in person on every read and
 * write. The switch for every Bot's check-ins at once sits under the list on All / Check-ins.
 */
export const Route = createFileRoute("/_authed/_app/routines")({
  component: RoutinesPage,
});

function RoutinesPage() {
  const [kindFilter, setKindFilter] = useState<RoutineKindFilter>("all");

  return (
    <PageShell
      action={<NewRoutineButton />}
      className={CAPABILITIES_SHELL_CLASS}
      info="Work your Bots do on their own — on a schedule, toward a goal, or by checking in when something changes."
      title="Routines"
      width="wide"
    >
      {/* The title row has New routine, so the empty list does not repeat it. */}
      <RoutinesList emptyAction={false} onKindChange={setKindFilter} />
      {kindFilter === "all" || kindFilter === "check-in" ? (
        <CheckInsSwitchSection />
      ) : null}
    </PageShell>
  );
}
