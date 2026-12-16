import { Link } from "@tanstack/react-router";
import {
  DelayedShimmer,
  InlineNotice,
  type PillTone,
  StatusDot,
  StatusPill,
  TONE_TEXT,
} from "@/components/connections/liquid-parts";
import { ShimmerBar } from "@/components/liquid";
import { relativeTime } from "@/lib/relative-time";
import type { RoutineRecord, RoutineRunRecord } from "@/lib/routines/queries";
import { cn } from "@/lib/utils";
import { useRoutineRuns } from "./use-routine-runs";

/*
 * What a routine has done, where a person sees a routine: its own row on the Routines list, its own
 * page, and each schedule on a goal's page, which is a routine folded into the goal's row. One set
 * of words and tones for a last run and for a run, so the three places say it the same way.
 */

/**
 * What the last-run cell says, and in what tone.
 *
 * `lastRun === null` and `lastRun.status === null` are different facts, and saying the wrong one
 * invents news: the first is "this routine has never finished a run," the second is "one is open
 * right now" — which is also what a run stuck open after repeated dispatch failures looks like from
 * here. Neither is a failure, so neither gets the destructive tone; only `status: "failed"` does.
 *
 * `tone` is what the words wear where they stand alone; `dot` is the mark beside them, which also
 * tells a quiet success from a run that never happened.
 */
export function lastRunLabel(lastRun: RoutineRecord["lastRun"]): {
  text: string;
  tone: PillTone;
  dot: PillTone | null;
} {
  if (lastRun === null)
    return { text: "Hasn't run yet", tone: "neutral", dot: null };
  if (lastRun.status === null)
    return { text: "Running…", tone: "neutral", dot: "accent" };
  const when = lastRun.at ? relativeTime(lastRun.at) : "recently";
  if (lastRun.status === "failed")
    return { text: `Failed ${when}`, tone: "danger", dot: "danger" };
  if (lastRun.status === "skipped")
    return { text: `Skipped ${when}`, tone: "warning", dot: "warning" };
  if (lastRun.status === "succeeded")
    return { text: `Ran ${when}`, tone: "neutral", dot: "success" };
  // An outcome this DTO doesn't recognise degrades to a neutral label rather than an invented
  // success: the contract typing (`RoutineRunOutcome | null`) makes a fourth outcome a build-time
  // error, and this is the runtime fallback if that ever slips through.
  return { text: `Finished ${when}`, tone: "neutral", dot: null };
}

/** When it last ran and how it went, as a pill whose dot carries the tone (`lastRunLabel`). */
export function LastRunChip({
  lastRun,
}: {
  lastRun: RoutineRecord["lastRun"];
}) {
  const label = lastRunLabel(lastRun);
  return (
    <StatusPill tone={label.tone}>
      {label.dot ? <StatusDot tone={label.dot} /> : null}
      {label.text}
    </StatusPill>
  );
}

/** A run's status in words, and the tone of its dot and its words. */
export const RUN_STATUS: Record<
  RoutineRunRecord["status"],
  { text: string; tone: PillTone; live?: boolean }
> = {
  running: { text: "Running", tone: "accent", live: true },
  succeeded: { text: "Succeeded", tone: "success" },
  failed: { text: "Failed", tone: "danger" },
  skipped: { text: "Skipped", tone: "warning" },
  waiting: { text: "Waiting for you", tone: "accent" },
};

/** What started a run. */
export const RUN_SOURCE: Record<RoutineRunRecord["source"], string> = {
  run_now: "Run now",
  trigger: "Triggered",
  schedule: "Scheduled",
};

/** How a run's status reads on its row. Nothing for one a newer server sends that this app doesn't know. */
export function runStatusOf(status: string) {
  const known: Partial<Record<string, (typeof RUN_STATUS)["running"]>> =
    RUN_STATUS;
  return known[status] ?? null;
}

/** A run's status as its dot and its word, the dot pulsing while the run is open. */
export function RunStatus({
  className,
  status,
}: {
  className?: string;
  status: string;
}) {
  const known = runStatusOf(status);
  if (!known) return null;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 font-medium",
        // Success is the quiet case: the dot says it, and the word stays the foreground's.
        known.tone === "success" ? "text-foreground" : TONE_TEXT[known.tone],
        className,
      )}
    >
      <StatusDot
        className={
          known.live ? "animate-pulse motion-reduce:animate-none" : undefined
        }
        tone={known.tone}
      />
      {known.text}
    </span>
  );
}

/** A run's status as a pill at its row's end, its dot pulsing while the run is open. */
export function RunPill({ status }: { status: string }) {
  const known = runStatusOf(status);
  if (!known) return null;
  return (
    <StatusPill
      className={
        known.live
          ? "[&>span]:animate-pulse motion-reduce:[&>span]:animate-none"
          : undefined
      }
      dot
      tone={known.tone}
    >
      {known.text}
    </StatusPill>
  );
}

/** The inset surface a schedule's history sits in, under its row and inside the row's card. */
const HISTORY = "liquid-inset w-full rounded-[var(--radius-lg)] px-3 py-1.5";

/**
 * Every firing of one routine, newest first, each linking to the conversation it ran in. The
 * compact list a goal's schedule opens under itself; a routine's own page draws its runs as rows.
 */
export function RoutineRuns({ routine }: { routine: RoutineRecord }) {
  const runs = useRoutineRuns(routine.id);
  // Pending draws the list's shape: "No runs yet." would otherwise flash for the fetch.
  if (runs.isPending)
    return (
      <DelayedShimmer className={HISTORY} label="Loading its runs">
        <div className="flex flex-col gap-1">
          {[96, 132].map((width) => (
            <div className="flex min-h-8 items-center gap-3" key={width}>
              <ShimmerBar h={6} round w={6} />
              <ShimmerBar h={10} w={64} />
              <ShimmerBar h={10} w={width} />
            </div>
          ))}
        </div>
      </DelayedShimmer>
    );
  if (runs.error)
    return (
      <InlineNotice
        className="w-full"
        onRetry={() => runs.refetch()}
        quiet
        retrying={runs.isFetching}
      >
        {runs.error.message}
      </InlineNotice>
    );
  if (!runs.data?.length)
    return (
      <p
        className={cn(
          HISTORY,
          "flex min-h-11 items-center text-muted-foreground text-sm",
        )}
      >
        No runs yet.
      </p>
    );
  return (
    <ul className={cn(HISTORY, "liquid-fade-in flex flex-col gap-1")}>
      {runs.data.map((run) => (
        <li
          className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-0.5 text-sm"
          key={run.id}
        >
          <RunStatus status={run.status} />
          <span className="text-muted-foreground tabular-nums">
            {RUN_SOURCE[run.source] ?? "Scheduled"} ·{" "}
            {relativeTime(run.startedAt)}
          </span>
          {routine.conversation.gone ? null : (
            <Link
              className="liquid-focus ml-auto rounded-xs text-muted-foreground underline decoration-foreground/25 underline-offset-4 transition-colors duration-fast ease-out hover:text-foreground"
              params={{ channelId: routine.conversation.id }}
              to="/channel/$channelId"
            >
              Open conversation
            </Link>
          )}
          {run.error ? (
            <span className="basis-full text-pretty pb-1 pl-3.5 text-muted-foreground text-xs max-sm:text-sm">
              {run.error}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
