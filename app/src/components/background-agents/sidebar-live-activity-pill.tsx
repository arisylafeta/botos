import { Link } from "@tanstack/react-router";
import {
  type BackgroundAgentSession,
  isActiveBackgroundSession,
  isNeedsDecisionSession,
  useBackgroundAgentSessions,
} from "@/lib/background-agents";
import { cn } from "@/lib/utils";
import { BgStatusDot } from "./bg-parts";

export interface SidebarBackgroundActivityPillViewProps {
  sessions: readonly BackgroundAgentSession[];
  onNavigate?: () => void;
  className?: string;
}

/**
 * Pure presentational pulsing `#3291ff` (`bg-ring`) live activity pill sitting right above
 * `SidebarFooter`. Renders NOTHING (`null`) when no active background runs exist.
 */
export function SidebarBackgroundActivityPillView({
  sessions,
  onNavigate,
  className,
}: SidebarBackgroundActivityPillViewProps) {
  const active = sessions.filter((s) => isActiveBackgroundSession(s));
  if (active.length === 0) return null;

  const needsDecisionCount = active.filter((s) =>
    isNeedsDecisionSession(s),
  ).length;
  const runningCount = active.length - needsDecisionCount;

  const label =
    needsDecisionCount > 0 && runningCount > 0
      ? `${runningCount} running · ${needsDecisionCount} need decision`
      : needsDecisionCount > 0
        ? `${needsDecisionCount} ${needsDecisionCount === 1 ? "run needs" : "runs need"} decision`
        : `${runningCount} background ${runningCount === 1 ? "run" : "runs"} active`;

  return (
    <div
      className={cn("shrink-0 px-2 pb-2", className)}
      data-slot="sidebar-live-bg-runs"
    >
      <Link
        aria-label={`Open Background Agents Mission Control: ${label}`}
        className="flex w-full items-center gap-2 rounded-full border border-hairline bg-inset px-2.5 py-1.5 font-medium text-[11.5px] text-foreground outline-none transition-[background-color,border-color] duration-fast ease-out hover:border-foreground/15 hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
        onClick={onNavigate}
        search={{ tab: "runs" }}
        to="/background-agents"
      >
        <BgStatusDot pulse tone="accent" />
        <span className="min-w-0 flex-1 truncate tabular-nums">{label}</span>
      </Link>
    </div>
  );
}

/**
 * Live sidebar indicator querying `/api/background-agents/sessions` quietly in the background.
 * Renders nothing when 0 active runs exist or if the endpoint is unavailable.
 */
export function SidebarBackgroundActivityPill({
  onNavigate,
  className,
}: {
  onNavigate?: () => void;
  className?: string;
}) {
  const sessionsQuery = useBackgroundAgentSessions({
    refetchInterval: 20_000,
  });

  return (
    <SidebarBackgroundActivityPillView
      className={className}
      onNavigate={onNavigate}
      sessions={sessionsQuery.data?.sessions ?? []}
    />
  );
}
