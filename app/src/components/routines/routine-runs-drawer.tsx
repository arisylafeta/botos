import {
  IconCalendarTime,
  IconChevronDown,
  IconChevronRight,
  IconExternalLink,
  IconEyeOff,
  IconHistory,
  IconLoader2,
  IconMessage,
  IconPlayerPlay,
  IconRadar,
  IconTarget,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  DelayedShimmer,
  InlineNotice,
  type PillTone,
  StatusPill,
} from "@/components/connections/liquid-parts";
import { Pill, ShimmerBar } from "@/components/liquid";
import { useGoalRuns } from "@/components/responsibilities/use-goal-reads";
import { useRoutineRuns } from "@/components/routines/use-routine-runs";
import { lastCheckInLine } from "@/components/suggestions/proactive-panel";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { BotMarkdown, markdownComponents } from "@/lib/markdown";
import {
  type ProactiveSetting,
  proactiveSuggestionsQueryOptions,
  resolveSuggestionMutationOptions,
  sourceSite,
} from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import type {
  ResponsibilityRecord,
  ResponsibilityRunRecord,
} from "@/lib/responsibilities";
import { intervalLabel, routineDoes } from "@/lib/routines/merged";
import type { RoutineRecord } from "@/lib/routines/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { scheduleWords } from "./routine-page";
import { RUN_SOURCE, RunPill } from "./routine-runs";

export type RunsDrawerTarget =
  | { kind: "routine"; routine: RoutineRecord; botName?: string }
  | { kind: "goal"; goal: ResponsibilityRecord; botName?: string }
  | { kind: "check-in"; setting: ProactiveSetting; botName: string };

const GOAL_RUN_LABEL: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  waiting: "Waiting for you",
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
};

const GOAL_RUN_TONE: Record<string, PillTone> = {
  running: "accent",
  waiting: "warning",
  succeeded: "success",
  failed: "danger",
  skipped: "warning",
};

/** Format elapsed duration between two ISO timestamps, or null if not finished/invalid. */
export function formatRunDuration(
  startedAt: string | null | undefined,
  finishedAt: string | null | undefined,
): string | null {
  if (!startedAt || !finishedAt) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(finishedAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  const ms = end - start;
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60)
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

function DrawerLoading({ label }: { label: string }) {
  return (
    <DelayedShimmer className="flex flex-col gap-3" label={label}>
      {[1, 2, 3].map((row) => (
        <div
          className="flex flex-col gap-2 rounded-[12px] border border-border/70 bg-card/[0.97] p-3.5"
          key={row}
        >
          <div className="flex items-center justify-between gap-2">
            <ShimmerBar h={12} w={96} />
            <ShimmerBar h={18} round w={72} />
          </div>
          <ShimmerBar h={10} w={160} />
        </div>
      ))}
    </DelayedShimmer>
  );
}

function DrawerEmpty({
  icon: Icon,
  title,
  description,
}: {
  icon: typeof IconHistory;
  title: string;
  description?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-[14px] border border-border/70 border-dashed bg-muted/20 px-5 py-10 text-center">
      <div className="flex size-10 items-center justify-center rounded-full bg-muted/60 text-muted-foreground">
        <Icon aria-hidden="true" className="size-5" stroke={1.6} />
      </div>
      <p className="mt-3 font-medium text-foreground text-sm">{title}</p>
      {description ? (
        <p className="mt-1 max-w-xs text-muted-foreground text-xs">
          {description}
        </p>
      ) : null}
    </div>
  );
}

function RoutineRunsBody({ routine }: { routine: RoutineRecord }) {
  const runs = useRoutineRuns(routine.id);

  if (runs.isPending) return <DrawerLoading label="Loading routine runs" />;
  if (runs.error)
    return (
      <InlineNotice
        onRetry={() => void runs.refetch()}
        retrying={runs.isFetching}
        retryLabel="Retry"
      >
        Couldn't load runs.
      </InlineNotice>
    );
  if (!runs.data.length)
    return (
      <DrawerEmpty
        description="Runs will appear here after this schedule fires or you trigger Run now."
        icon={IconHistory}
        title="No runs yet"
      />
    );

  return (
    <ul className="flex flex-col gap-2.5">
      {runs.data.map((run) => {
        const duration = formatRunDuration(run.startedAt, run.finishedAt);
        return (
          <li
            className="flex flex-col gap-2 rounded-[12px] border border-border bg-card/[0.97] p-3.5 shadow-xs"
            key={run.id}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="font-medium text-foreground text-sm">
                  {RUN_SOURCE[run.source] ?? "Scheduled"}
                </span>
                {duration ? (
                  <span className="rounded-md bg-muted/70 px-1.5 py-0.5 text-[11px] text-muted-foreground tabular-nums">
                    {duration}
                  </span>
                ) : null}
              </div>
              <RunPill status={run.status} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs tabular-nums">
              <span>
                Started {relativeTime(run.startedAt)}
                {run.finishedAt
                  ? ` · Finished ${relativeTime(run.finishedAt)}`
                  : ""}
              </span>
              {routine.conversation.gone ? null : (
                <Link
                  className="inline-flex items-center gap-1 font-medium text-foreground/80 hover:text-foreground hover:underline"
                  params={{ channelId: routine.conversation.id }}
                  to="/channel/$channelId"
                >
                  <IconMessage aria-hidden="true" className="size-3.5" />
                  Open conversation
                </Link>
              )}
            </div>
            {run.error ? (
              <p className="rounded-[8px] bg-destructive/10 px-2.5 py-1.5 text-destructive text-xs">
                {run.error}
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function GoalRunCard({
  run,
  channelId,
  defaultExpanded,
}: {
  run: ResponsibilityRunRecord;
  channelId: string;
  defaultExpanded: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const duration = formatRunDuration(run.startedAt, run.finishedAt);
  const timestamp = run.startedAt ?? run.createdAt;
  const tone = GOAL_RUN_TONE[run.status] ?? "neutral";

  return (
    <li className="flex flex-col gap-2 rounded-[12px] border border-border bg-card/[0.97] p-3.5 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="font-medium text-foreground text-sm tabular-nums">
            {new Date(timestamp).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </span>
          {duration ? (
            <span className="rounded-md bg-muted/70 px-1.5 py-0.5 text-[11px] text-muted-foreground tabular-nums">
              {duration}
            </span>
          ) : null}
        </div>
        <StatusPill dot={run.status === "running"} tone={tone}>
          {GOAL_RUN_LABEL[run.status] ?? run.status}
        </StatusPill>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs tabular-nums">
        <span>
          {run.startedAt ? `Started ${relativeTime(run.startedAt)}` : "Queued"}
          {run.finishedAt ? ` · Finished ${relativeTime(run.finishedAt)}` : ""}
        </span>
        <Link
          className="inline-flex items-center gap-1 font-medium text-foreground/80 hover:text-foreground hover:underline"
          params={{ channelId }}
          to="/channel/$channelId"
        >
          <IconMessage aria-hidden="true" className="size-3.5" />
          Open conversation
        </Link>
      </div>

      {run.waiting ? (
        <p className="rounded-[8px] bg-amber-500/10 px-2.5 py-1.5 text-amber-700 text-xs dark:text-amber-300">
          Waiting for {run.waiting.kind}. Answer in the conversation or on the
          Bot's page.
        </p>
      ) : null}

      {run.error ? (
        <p className="rounded-[8px] bg-destructive/10 px-2.5 py-1.5 text-destructive text-xs">
          {run.error}
        </p>
      ) : null}

      {run.replyText ? (
        <div className="pt-0.5">
          <button
            aria-expanded={expanded}
            className="inline-flex items-center gap-1 font-medium text-muted-foreground text-xs transition-colors hover:text-foreground"
            onClick={() => setExpanded((prev) => !prev)}
            type="button"
          >
            {expanded ? (
              <IconChevronDown aria-hidden="true" className="size-3.5" />
            ) : (
              <IconChevronRight aria-hidden="true" className="size-3.5" />
            )}
            {expanded ? "Hide output" : "Show output"}
          </button>
          {expanded ? (
            <div className="liquid-inset mt-2 min-w-0 rounded-[10px] p-3">
              <BotMarkdown
                className="min-w-0 text-xs [&_h1]:text-xs [&_h2]:text-xs [&_h3]:text-xs [&_li]:my-0 [&_ol]:my-1 [&_p]:my-1 [&_ul]:my-1 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
                components={markdownComponents}
                mode="static"
              >
                {run.replyText}
              </BotMarkdown>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function GoalRunsBody({ goal }: { goal: ResponsibilityRecord }) {
  const runs = useGoalRuns(goal.id);

  if (runs.isPending) return <DrawerLoading label="Loading goal runs" />;
  if (runs.error)
    return (
      <InlineNotice
        onRetry={() => void runs.refetch()}
        retrying={runs.isFetching}
        retryLabel="Retry"
      >
        Couldn't load goal runs.
      </InlineNotice>
    );
  if (!runs.data.length)
    return (
      <DrawerEmpty
        description="Runs will appear here when this goal is triggered or run manually."
        icon={IconHistory}
        title="No runs yet"
      />
    );

  return (
    <ul className="flex flex-col gap-2.5">
      {runs.data.map((run, index) => (
        <GoalRunCard
          channelId={goal.conversationId}
          defaultExpanded={index === 0}
          key={run.id}
          run={run}
        />
      ))}
    </ul>
  );
}

function CheckInFindingsBody({ setting }: { setting: ProactiveSetting }) {
  const suggestions = useQuery(proactiveSuggestionsQueryOptions());
  const resolve = useMutation(resolveSuggestionMutationOptions(queryClient));
  const items = (suggestions.data ?? []).filter(
    (item) => item.checkInId === setting.id,
  );
  const lastSummary = lastCheckInLine(setting.lastRun);

  return (
    <div className="flex flex-col gap-3">
      {lastSummary ? (
        <div
          className={cn(
            "rounded-[12px] border border-border bg-muted/30 px-3.5 py-2.5 text-xs",
            setting.lastRun?.outcome === "failed"
              ? "border-destructive/30 bg-destructive/5 text-destructive"
              : "text-muted-foreground",
          )}
        >
          <p className="font-medium text-foreground">Latest check</p>
          <p className="mt-0.5 tabular-nums">{lastSummary}</p>
        </div>
      ) : null}

      {resolve.error ? (
        <p className="text-destructive text-xs" role="alert">
          {resolve.error.message}
        </p>
      ) : null}

      {suggestions.isPending ? (
        <DrawerLoading label="Loading check-in findings" />
      ) : suggestions.error ? (
        <InlineNotice
          onRetry={() => void suggestions.refetch()}
          retrying={suggestions.isFetching}
          retryLabel="Retry"
        >
          Couldn't load findings.
        </InlineNotice>
      ) : items.length === 0 ? (
        <DrawerEmpty
          description="When this check-in spots something that needs your attention, it will appear here."
          icon={IconRadar}
          title="No open findings"
        />
      ) : (
        <ul className="flex flex-col gap-2.5">
          {items.map((item) => {
            const site = item.sourceLink ? sourceSite(item.sourceLink) : null;
            const busy = resolve.isPending && resolve.variables?.id === item.id;
            return (
              <li
                className="flex flex-col gap-2 rounded-[12px] border border-border bg-card/[0.97] p-3.5 shadow-xs"
                key={item.id}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 font-medium text-foreground text-sm leading-snug">
                    {item.title}
                  </p>
                  <Pill tone={item.status === "open" ? "accent" : "neutral"}>
                    {item.status}
                  </Pill>
                </div>
                {item.detail ? (
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    {item.detail}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs tabular-nums">
                  <span>{relativeTime(item.createdAt)}</span>
                  {item.sourceApp ? <span>{item.sourceApp}</span> : null}
                  {item.sourceLink ? (
                    <a
                      className="inline-flex items-center gap-1 text-foreground/80 hover:text-foreground hover:underline"
                      href={item.sourceLink}
                      rel="noreferrer"
                      target="_blank"
                    >
                      {site ?? "Open source"}
                      <IconExternalLink aria-hidden="true" className="size-3" />
                    </a>
                  ) : null}
                </div>
                {item.status === "open" ? (
                  <div className="flex items-center gap-2 border-hairline border-t pt-2">
                    <Button
                      className="h-7 px-2.5 text-xs"
                      disabled={busy}
                      onClick={() =>
                        resolve.mutate({ id: item.id, action: "start" })
                      }
                      size="sm"
                      type="button"
                      variant="secondary"
                    >
                      {busy && resolve.variables?.action === "start" ? (
                        <IconLoader2
                          aria-hidden="true"
                          className="size-3.5 animate-spin motion-reduce:animate-none"
                        />
                      ) : (
                        <IconPlayerPlay
                          aria-hidden="true"
                          className="size-3.5"
                        />
                      )}
                      Start task
                    </Button>
                    <Button
                      className="h-7 px-2.5 text-xs text-muted-foreground"
                      disabled={busy}
                      onClick={() =>
                        resolve.mutate({ id: item.id, action: "dismiss" })
                      }
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      <IconEyeOff aria-hidden="true" className="size-3.5" />
                      Hide
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * Shared slide-over drawer for inspecting routine runs, goal runs (with duration and collapsible
 * markdown output), and check-in findings without leaving the Routines page.
 */
export function RoutineRunsDrawer({
  target,
  onOpenChange,
  agentId,
}: {
  target: RunsDrawerTarget | null;
  onOpenChange: (open: boolean) => void;
  agentId?: string;
}) {
  const title = !target
    ? ""
    : target.kind === "routine"
      ? (target.routine.title ?? routineDoes(target.routine))
      : target.kind === "goal"
        ? target.goal.title
        : target.setting.subject || `${target.botName}'s check-ins`;

  const subtitle = !target
    ? ""
    : target.kind === "routine"
      ? [target.botName, scheduleWords(target.routine)]
          .filter(Boolean)
          .join(" · ")
      : target.kind === "goal"
        ? [target.botName, "Goal runs"].filter(Boolean).join(" · ")
        : [target.botName, intervalLabel(target.setting.intervalMinutes)]
            .filter(Boolean)
            .join(" · ");

  const Icon = !target
    ? IconHistory
    : target.kind === "routine"
      ? IconCalendarTime
      : target.kind === "goal"
        ? IconTarget
        : IconRadar;

  return (
    <Sheet onOpenChange={onOpenChange} open={target !== null}>
      <SheetContent
        className="gap-0 p-0 data-[side=right]:w-[calc(100%-1rem)] data-[side=right]:sm:max-w-[512px]"
        side="right"
        variant="inset"
      >
        <SheetHeader className="border-hairline border-b px-5 py-4 pr-12">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
              <Icon aria-hidden="true" className="size-4" stroke={1.75} />
            </div>
            <div className="min-w-0 flex-1">
              <SheetTitle className="line-clamp-2 leading-snug">
                {title}
              </SheetTitle>
              <SheetDescription className="mt-0.5 truncate">
                {subtitle}
              </SheetDescription>
            </div>
          </div>
          {target ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-3 pl-9 text-xs">
              {target.kind === "routine" ? (
                <Link
                  className="font-medium text-foreground/80 hover:text-foreground hover:underline"
                  onClick={() => onOpenChange(false)}
                  params={{ routineId: target.routine.id }}
                  search={agentId ? { agentId } : {}}
                  to="/routines/schedules/$routineId"
                >
                  Open schedule details
                </Link>
              ) : target.kind === "goal" ? (
                <Link
                  className="font-medium text-foreground/80 hover:text-foreground hover:underline"
                  onClick={() => onOpenChange(false)}
                  params={{ goalId: target.goal.id }}
                  search={agentId ? { agentId } : {}}
                  to="/routines/goals/$goalId"
                >
                  Open goal details
                </Link>
              ) : (
                <Link
                  className="font-medium text-foreground/80 hover:text-foreground hover:underline"
                  onClick={() => onOpenChange(false)}
                  params={{ checkInId: target.setting.id }}
                  search={agentId ? { agentId } : {}}
                  to="/routines/check-ins/$checkInId"
                >
                  Open check-in details
                </Link>
              )}
              {target.kind === "check-in" && target.setting.conversationId ? (
                <Link
                  className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline"
                  onClick={() => onOpenChange(false)}
                  params={{ channelId: target.setting.conversationId }}
                  to="/channel/$channelId"
                >
                  <IconMessage aria-hidden="true" className="size-3.5" />
                  Conversation
                </Link>
              ) : null}
            </div>
          ) : null}
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {target?.kind === "routine" ? (
            <RoutineRunsBody routine={target.routine} />
          ) : target?.kind === "goal" ? (
            <GoalRunsBody goal={target.goal} />
          ) : target?.kind === "check-in" ? (
            <CheckInFindingsBody setting={target.setting} />
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
