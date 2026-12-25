import type {
  SubagentDockItem,
  SubagentStatus,
} from "@openbot/shared/bot-dock";
import { IconChevronRight } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { formatDurationSeconds } from "./shared";

function isTerminalSubagent(status: SubagentStatus): boolean {
  return (
    status === "completed" || status === "failed" || status === "interrupted"
  );
}

function compactCount(value: number): string {
  return value >= 1000
    ? `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}k`
    : String(value);
}

function Elapsed({
  startedAt,
  completedAt,
  seconds,
}: {
  startedAt: number;
  completedAt?: number;
  seconds?: number;
}) {
  const [now, setNow] = useState(() => Date.now());
  const running = completedAt === undefined && seconds === undefined;

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const secs =
    seconds !== undefined ? seconds : ((completedAt ?? now) - startedAt) / 1000;
  return <>{formatDurationSeconds(secs)}</>;
}

const SUMMARY_CLASS =
  "group/summary flex min-h-7 cursor-pointer list-none items-center gap-2 rounded-[7px] px-2 py-1 text-[12.5px] leading-5 outline-none transition-colors duration-fast ease-out hover:bg-surface-hover/70 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) max-md:min-h-11 [&::-webkit-details-marker]:hidden";

function SubagentRow({ agent }: { agent: SubagentDockItem }) {
  const terminal = isTerminalSubagent(agent.status);
  const failed = agent.status === "failed" || agent.status === "interrupted";

  const latest = terminal
    ? agent.summary
    : (agent.activity.at(-1)?.text ??
      (agent.currentTool ? `Using ${agent.currentTool}` : undefined));

  const totalTokens = (agent.inputTokens ?? 0) + (agent.outputTokens ?? 0);
  const stats = [
    agent.toolCount
      ? `${agent.toolCount} ${agent.toolCount === 1 ? "tool" : "tools"}`
      : "",
    totalTokens > 0 ? `${compactCount(totalTokens)} tokens` : "",
    agent.model ?? "",
  ]
    .filter(Boolean)
    .join(" · ");

  const statusText = !terminal
    ? "Running"
    : agent.status === "failed"
      ? "Failed"
      : agent.status === "interrupted"
        ? "Stopped"
        : "Done";

  const output =
    latest ||
    agent.outputTail
      .map(
        (t) =>
          `${t.is_error ? "✗" : "✓"} ${t.tool}${t.preview ? ` — ${t.preview}` : ""}`,
      )
      .join("\n");

  return (
    <section
      aria-label={`Subagent: ${agent.role || agent.goal}`}
      className="min-w-0"
      data-subagent-id={agent.id}
    >
      <details className="group/agent">
        <summary className={SUMMARY_CLASS}>
          <span
            className={cn(
              "min-w-0 truncate font-medium",
              failed ? "text-destructive" : "text-foreground/85",
              !terminal && "tool-line-running",
            )}
          >
            {agent.role ? `${agent.role} · ${agent.goal}` : agent.goal}
          </span>
          <span className="ml-auto shrink-0 text-[12px] tabular-nums text-muted-foreground">
            {statusText} ·{" "}
            <Elapsed
              completedAt={terminal ? agent.updatedAt : undefined}
              seconds={terminal ? agent.durationSeconds : undefined}
              startedAt={agent.startedAt}
            />
          </span>
          <IconChevronRight
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none group-open/agent:rotate-90"
            stroke={2}
          />
        </summary>
        <div className="space-y-1 px-2 pb-2 text-[12.5px] leading-5 text-muted-foreground">
          {stats ? <p className="m-0">{stats}</p> : null}
          {output ? (
            <output
              aria-label="Subagent output"
              className="block max-h-60 overflow-auto whitespace-pre-wrap break-words"
            >
              {output}
            </output>
          ) : null}
        </div>
      </details>
    </section>
  );
}

export interface SubagentGroupProps {
  items: readonly SubagentDockItem[];
  /** Sit at the right end of the working strip's line, above the composer. */
  inline?: boolean;
}

/** All subagents behind one line: "Working with 2 subagents" (inline) or "2 subagents working · 1 done". */
export function SubagentGroup({ items, inline = false }: SubagentGroupProps) {
  if (!items.length) return null;

  const running = items.filter(
    (agent) => !isTerminalSubagent(agent.status),
  ).length;
  const completed = items.filter(
    (agent) => agent.status === "completed",
  ).length;
  const failed = items.filter((agent) => agent.status === "failed").length;
  const interrupted = items.filter(
    (agent) => agent.status === "interrupted",
  ).length;
  const hasProblems = failed > 0 || interrupted > 0;
  const plural = (count: number) =>
    `${count} ${count === 1 ? "subagent" : "subagents"}`;

  let label: string;
  if (running > 0) {
    const trailing = [
      completed > 0 ? `${completed} done` : "",
      failed > 0 ? `${failed} failed` : "",
      interrupted > 0 ? `${interrupted} interrupted` : "",
    ].filter(Boolean);
    label = inline
      ? `Working with ${plural(running)}${trailing.length ? ` · ${trailing.join(" · ")}` : ""}`
      : `${plural(running)} working${trailing.length ? ` · ${trailing.join(" · ")}` : ""}`;
  } else if (!hasProblems) {
    label = `${plural(items.length)} done`;
  } else if (completed === 0 && interrupted === 0) {
    label = `${plural(failed)} failed`;
  } else if (completed === 0 && failed === 0) {
    label = `${plural(interrupted)} interrupted`;
  } else {
    const parts = [
      completed > 0 ? `${completed} done` : "",
      failed > 0 ? `${failed} failed` : "",
      interrupted > 0 ? `${interrupted} interrupted` : "",
    ].filter(Boolean);
    label = `${plural(items.length)} · ${parts.join(" · ")}`;
  }

  return (
    <details
      aria-label="Subagents"
      className={cn(
        "group/agents",
        inline
          ? // Over the strip's line: the summary stays on it, the list opens above.
            "pointer-events-none absolute inset-x-0 bottom-full z-10 h-9"
          : "px-3 py-1",
      )}
    >
      <summary
        className={cn(
          "pointer-events-auto flex h-9 cursor-pointer list-none items-center gap-1 rounded-[7px] px-2 text-[12.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) [&::-webkit-details-marker]:hidden",
          inline ? "ml-auto w-fit max-w-[60%]" : "w-fit",
        )}
      >
        <span
          className={cn(
            "truncate font-medium",
            hasProblems ? "text-destructive" : "text-muted-foreground",
            running > 0 && "tool-line-running",
          )}
          role="status"
        >
          {label}
        </span>
        <IconChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none group-open/agents:rotate-90"
          stroke={2}
        />
      </summary>
      <div
        className={cn(
          "max-h-[40dvh] overflow-y-auto pb-1",
          inline &&
            "pointer-events-auto absolute inset-x-0 bottom-full bg-background/95 backdrop-blur-sm",
        )}
      >
        {items.map((agent) => (
          <SubagentRow agent={agent} key={agent.id} />
        ))}
      </div>
    </details>
  );
}
