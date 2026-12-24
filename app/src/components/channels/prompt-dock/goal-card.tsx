import type { GoalControlAction, GoalSnapshot } from "@openbot/shared/bot-dock";
import {
  IconAlertCircle,
  IconCheck,
  IconChevronRight,
  IconHourglass,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerTrackNext,
  IconPlus,
  IconRotateClockwise,
  IconTarget,
  IconX,
} from "@tabler/icons-react";
import { type FormEvent, useEffect, useState } from "react";
import { cn } from "@/lib/utils";

export type GoalControl = (
  action: GoalControlAction,
  args?: { text?: string; index?: number },
) => Promise<unknown>;

const CONTRACT: [keyof GoalSnapshot["contract"], string][] = [
  ["outcome", "Done when"],
  ["verification", "Verify"],
  ["constraints", "Keep"],
  ["boundaries", "Scope"],
  ["stop_when", "Stop if"],
];

function formatDurationSeconds(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem ? `${m}m ${rem}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM ? `${h}h ${remM}m` : `${h}h`;
}

function Collapse({
  open,
  children,
}: {
  open: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      aria-hidden={!open}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
      data-open={open}
      inert={!open}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** One short phrase for where the goal stands. */
export function goalStatus(
  goal: GoalSnapshot,
  now = Date.now(),
): {
  label: string;
  tone: "active" | "waiting" | "paused" | "done" | "blocked";
} {
  const barrier = goal.wait_barrier;
  if (goal.status === "done") {
    return {
      label: `Done in ${goal.turns_used} ${goal.turns_used === 1 ? "turn" : "turns"}`,
      tone: "done",
    };
  }
  if (goal.status === "paused") {
    const budget =
      goal.turns_used >= goal.max_turns ||
      /budget/i.test(goal.paused_reason ?? "");
    return {
      label:
        goal.last_verdict === "blocked"
          ? "Blocked"
          : budget
            ? "Paused · budget used"
            : "Paused",
      tone: goal.last_verdict === "blocked" ? "blocked" : "paused",
    };
  }
  if (barrier) {
    const left =
      barrier.type === "until"
        ? Math.max(0, barrier.until_at * 1000 - now) / 1000
        : 0;
    return {
      label:
        barrier.type === "until"
          ? `Waiting · ${formatDurationSeconds(left)}`
          : "Waiting on a process",
      tone: "waiting",
    };
  }
  return {
    label: `Turn ${Math.min(goal.turns_used + 1, goal.max_turns)} of ${goal.max_turns}`,
    tone: "active",
  };
}

const VERDICT_ICON = {
  continue: IconRotateClockwise,
  done: IconCheck,
  blocked: IconAlertCircle,
  wait: IconHourglass,
} as const;

export interface GoalCardProps {
  goal: GoalSnapshot;
  busy?: boolean;
  onControl: GoalControl;
  readOnly?: boolean;
}

/**
 * The Bot's standing goal, docked flat above the composer: one line with status and turn budget,
 * opening into the contract, extra criteria, and the judge's latest verdict. Flat: no borders or shadows.
 */
export function GoalCard({
  goal,
  busy = false,
  onControl,
  readOnly = false,
}: GoalCardProps) {
  const finished = goal.status === "done";
  const [open, setOpen] = useState<boolean | null>(null);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const now = useNow(goal.wait_barrier?.type === "until");
  const expanded = open ?? false;
  const status = goalStatus(goal, now);
  const contract = CONTRACT.filter(([key]) => goal.contract[key]?.trim());
  const verdictKey = (goal.last_verdict ?? "") as keyof typeof VERDICT_ICON;
  const VerdictIcon = VERDICT_ICON[verdictKey];
  const live = status.tone === "active" && busy;

  const run = async (
    action: GoalControlAction,
    args?: { text?: string; index?: number },
  ) => {
    setPending(action);
    setError("");
    try {
      await onControl(action, args);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Goal update failed");
      return false;
    } finally {
      setPending(null);
    }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (text && (await run("subgoal.add", { text }))) {
      setDraft("");
      setAdding(false);
    }
  };

  const iconButton =
    "flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-40";
  const toneText =
    status.tone === "blocked"
      ? "text-destructive"
      : status.tone === "done" || status.tone === "paused"
        ? "text-muted-foreground"
        : "text-[var(--ring)]";

  return (
    <section
      aria-label="Goal"
      className="px-3 pt-2.5 pb-1 text-[13px] leading-5"
      data-goal-status={goal.status}
      data-open={expanded}
    >
      <header className="flex items-center gap-2">
        <button
          aria-expanded={expanded}
          aria-label="Goal"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          onClick={() => setOpen(!expanded)}
          type="button"
        >
          <IconChevronRight
            aria-hidden="true"
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
            stroke={2}
          />
          <span
            aria-hidden="true"
            className={cn(
              "flex size-4 shrink-0 items-center justify-center rounded-full",
              finished ? "bg-[var(--ring)] text-white" : toneText,
              live && "todo-node-active",
            )}
          >
            {finished ? (
              <IconCheck className="size-2.5" stroke={3.5} />
            ) : (
              <IconTarget className="size-3.5" stroke={2} />
            )}
          </span>
          <span className="shrink-0 font-semibold text-[13px] text-foreground">
            Goal
          </span>
          <span
            className={cn(
              "shrink-0 font-mono text-[11px] tabular-nums",
              toneText,
            )}
            data-goal-state={status.tone}
          >
            {status.label}
          </span>
          <span
            className={cn(
              "min-w-0 truncate text-[12px]",
              finished ? "text-muted-foreground" : "text-foreground",
            )}
            title={goal.title}
          >
            {goal.title}
          </span>
        </button>

        {!finished ? (
          <div
            aria-label="Goal turn budget"
            aria-valuemax={goal.max_turns}
            aria-valuemin={0}
            aria-valuenow={goal.turns_used}
            className="h-1 w-14 shrink-0 overflow-hidden rounded-full bg-border"
            role="progressbar"
          >
            <span
              className={cn(
                "block h-full rounded-full bg-[var(--ring)] transition-[width] duration-300",
                live && "todo-seg-active",
              )}
              style={{
                width: `${Math.min(100, (goal.turns_used / Math.max(1, goal.max_turns)) * 100)}%`,
              }}
            />
          </div>
        ) : null}

        {!readOnly && goal.status === "active" && goal.wait_barrier ? (
          <button
            aria-label="Stop waiting"
            className={iconButton}
            disabled={pending !== null}
            onClick={() => void run("goal.unwait")}
            title="Continue now"
            type="button"
          >
            <IconPlayerTrackNext className="size-3.5" stroke={2} />
          </button>
        ) : null}
        {!readOnly && goal.status === "active" ? (
          <button
            aria-label="Pause goal"
            className={iconButton}
            disabled={pending !== null}
            onClick={() => void run("goal.pause")}
            title="Pause"
            type="button"
          >
            <IconPlayerPause className="size-3.5" stroke={2} />
          </button>
        ) : null}
        {!readOnly && goal.status === "paused" ? (
          <button
            aria-label="Resume goal"
            className={iconButton}
            disabled={pending !== null}
            onClick={() => void run("goal.resume")}
            title="Resume"
            type="button"
          >
            <IconPlayerPlay className="size-3.5" stroke={2} />
          </button>
        ) : null}
        {!readOnly ? (
          <button
            aria-label={finished ? "Dismiss goal" : "Clear goal"}
            className={iconButton}
            disabled={pending !== null}
            onClick={() => void run("goal.clear")}
            title={finished ? "Dismiss" : "Clear"}
            type="button"
          >
            <IconX className="size-3.5" stroke={2} />
          </button>
        ) : null}
      </header>

      {error ? (
        <p className="mt-1 pl-5 text-[11px] text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      <Collapse open={expanded}>
        <div className="max-h-[40dvh] space-y-3 overflow-y-auto pt-2 pr-1 pb-2 pl-5">
          <p className="whitespace-pre-wrap break-words font-medium text-foreground">
            {goal.title}
          </p>

          {goal.last_reason ? (
            <div
              className={cn(
                "flex gap-2 text-[12px] leading-5",
                goal.last_verdict === "blocked"
                  ? "text-destructive"
                  : "text-muted-foreground",
              )}
              data-goal-verdict={goal.last_verdict ?? undefined}
            >
              {VerdictIcon ? (
                <VerdictIcon
                  aria-hidden="true"
                  className="mt-[3px] size-3.5 shrink-0"
                  stroke={2}
                />
              ) : null}
              <p className="min-w-0 break-words">
                <span className="sr-only">Latest check: </span>
                {goal.last_reason}
              </p>
            </div>
          ) : null}

          {goal.wait_barrier?.reason ? (
            <p className="flex gap-2 text-[12px] text-muted-foreground">
              <IconHourglass
                aria-hidden="true"
                className="mt-[3px] size-3.5 shrink-0"
                stroke={2}
              />
              <span>{goal.wait_barrier.reason}</span>
            </p>
          ) : null}

          {goal.status === "paused" &&
          goal.paused_reason &&
          goal.paused_reason !== "user-paused" ? (
            <p className="text-[12px] text-muted-foreground">
              Paused: {goal.paused_reason}
            </p>
          ) : null}

          {contract.length > 0 ? (
            <dl className="grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-1 text-[12px]">
              {contract.map(([key, label]) => (
                <div className="contents" key={key}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="min-w-0 break-words text-foreground">
                    {goal.contract[key]}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}

          {goal.subgoals.length > 0 || (!finished && !readOnly) ? (
            <div>
              <p className="mb-1 font-medium text-[11px] text-muted-foreground uppercase tracking-wide">
                Also required
              </p>
              <ul className="space-y-0.5">
                {goal.subgoals.map((text, index) => (
                  <li
                    className="group/sub flex min-h-6 items-start gap-2 text-[12px]"
                    key={text}
                  >
                    <span
                      aria-hidden="true"
                      className="mt-[7px] size-1.5 shrink-0 rounded-full bg-border"
                    />
                    <span className="min-w-0 flex-1 break-words text-foreground">
                      {text}
                    </span>
                    {!finished && !readOnly ? (
                      <button
                        aria-label={`Remove: ${text}`}
                        className={cn(
                          iconButton,
                          "opacity-0 focus-visible:opacity-100 group-hover/sub:opacity-100",
                        )}
                        disabled={pending !== null}
                        onClick={() => void run("subgoal.remove", { index })}
                        type="button"
                      >
                        <IconX className="size-3" stroke={2} />
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
              {!finished && !readOnly ? (
                adding ? (
                  <form className="mt-1 flex items-center gap-2" onSubmit={add}>
                    <input
                      aria-label="New requirement"
                      className="min-w-0 flex-1 rounded-full bg-surface-hover px-3 py-1 text-[12px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      maxLength={300}
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          setAdding(false);
                          setDraft("");
                        }
                      }}
                      placeholder="Another thing that must be true"
                      value={draft}
                    />
                    <button
                      className="cursor-pointer rounded-full px-2.5 py-1 font-medium text-[12px] text-[var(--ring)] hover:bg-surface-hover disabled:opacity-40"
                      disabled={!draft.trim() || pending !== null}
                      type="submit"
                    >
                      Add
                    </button>
                  </form>
                ) : (
                  <button
                    className="mt-0.5 flex cursor-pointer items-center gap-1.5 rounded-full px-1.5 py-0.5 text-[12px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    onClick={() => setAdding(true)}
                    type="button"
                  >
                    <IconPlus
                      aria-hidden="true"
                      className="size-3"
                      stroke={2}
                    />
                    <span>Add requirement</span>
                  </button>
                )
              ) : null}
            </div>
          ) : null}
        </div>
      </Collapse>
    </section>
  );
}
