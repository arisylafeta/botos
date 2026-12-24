import type {
  SubagentDockItem,
  SubagentStatus,
} from "@openbot/shared/bot-dock";
import {
  IconAlertCircle,
  IconCheck,
  IconChevronRight,
} from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";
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

function SubagentRow({
  agent,
  botId,
  botSeed,
  botAvatarDesign,
}: {
  agent: SubagentDockItem;
  botId?: string;
  botSeed?: string;
  botAvatarDesign?: BotAvatarDesign | null;
}) {
  const [showOutput, setShowOutput] = useState(false);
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

  const outputPreview =
    agent.summary ||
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
        <summary className="flex min-h-7 cursor-pointer list-none items-center gap-2 text-[12px] max-md:min-h-11 [&::-webkit-details-marker]:hidden">
          <IconChevronRight
            aria-hidden="true"
            className="size-3 shrink-0 text-muted-foreground transition-transform group-open/agent:rotate-90"
            stroke={2}
          />
          {failed ? (
            <IconAlertCircle
              aria-hidden="true"
              className="size-3.5 shrink-0 text-destructive"
              stroke={2}
            />
          ) : botSeed ? (
            <span className={terminal ? "opacity-60" : "todo-node-active"}>
              <BotOSAvatar
                avatarDesign={botAvatarDesign}
                botId={botId}
                danceOnly
                seed={botSeed}
                size={16}
                working={!terminal}
              />
            </span>
          ) : terminal ? (
            <IconCheck
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
              stroke={2.5}
            />
          ) : (
            <span
              aria-hidden="true"
              className="todo-node-active size-2 shrink-0 rounded-full bg-[var(--ring)]"
            />
          )}
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            {agent.role ? `${agent.role} · ${agent.goal}` : agent.goal}
          </span>
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
            {statusText} ·{" "}
            <Elapsed
              completedAt={terminal ? agent.updatedAt : undefined}
              seconds={terminal ? agent.durationSeconds : undefined}
              startedAt={agent.startedAt}
            />
          </span>
        </summary>

        <div className="space-y-1 pb-2 pl-5 text-[11px] leading-5 text-muted-foreground">
          {stats ? <p className="m-0">{stats}</p> : null}
          {latest ? (
            <p className="m-0 line-clamp-3 break-words">
              {!terminal ? "Now: " : ""}
              {latest}
            </p>
          ) : null}
          {outputPreview ? (
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              <button
                aria-expanded={showOutput}
                className="cursor-pointer rounded-full px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                onClick={() => setShowOutput((v) => !v)}
                type="button"
              >
                {showOutput ? "Hide output" : "View output"}
              </button>
            </div>
          ) : null}
          {showOutput && outputPreview ? (
            <output aria-label="Subagent output" className="block">
              <pre className="m-0 max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-surface-hover p-2 font-mono text-[11px] leading-5 text-foreground">
                {outputPreview}
              </pre>
            </output>
          ) : null}
        </div>
      </details>
    </section>
  );
}

export interface SubagentGroupProps {
  items: readonly SubagentDockItem[];
  botId?: string;
  botSeed?: string;
  botAvatarDesign?: BotAvatarDesign | null;
  /** Render as a compact muted inline disclosure in the active chat trace instead of inside PromptDock. */
  inline?: boolean;
}

/** All subagents behind one line: "Working with 2 subagents" (inline) or "2 subagents working · 1 done". */
export function SubagentGroup({
  items,
  botId,
  botSeed,
  botAvatarDesign,
  inline = false,
}: SubagentGroupProps) {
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
      className={cn("group/agents", inline ? "px-2 pb-1.5" : "px-3 py-1")}
    >
      <summary className="relative flex min-h-4 cursor-pointer list-none items-center gap-1.5 text-[11.5px] leading-4 max-md:after:absolute max-md:after:-inset-y-2 max-md:after:inset-x-0 max-md:after:content-[''] [&::-webkit-details-marker]:hidden">
        <IconChevronRight
          aria-hidden="true"
          className="size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none group-open/agents:rotate-90"
          stroke={2}
        />
        <span
          aria-hidden="true"
          className={cn(
            "size-2 shrink-0 rounded-full",
            hasProblems && !running ? "bg-destructive" : "bg-[var(--ring)]",
            running ? "todo-node-active" : hasProblems ? "" : "opacity-40",
          )}
        />
        <span
          className={cn(
            "font-medium",
            hasProblems
              ? "text-destructive"
              : inline
                ? "text-muted-foreground"
                : running
                  ? "text-foreground"
                  : "text-muted-foreground",
          )}
          role="status"
        >
          {label}
        </span>
      </summary>
      <div className="max-h-[40dvh] overflow-y-auto pb-1">
        {items.map((agent) => (
          <SubagentRow
            agent={agent}
            botAvatarDesign={botAvatarDesign}
            botId={botId}
            botSeed={botSeed}
            key={agent.id}
          />
        ))}
      </div>
    </details>
  );
}
