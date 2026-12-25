import type { ActionCard } from "@openbot/shared/action-card";
import { cn } from "@/lib/utils";

export interface BriefingMetric {
  key: string;
  value: string;
  tone?: "neutral" | "good" | "warn" | "danger";
}

export interface BriefingCardBodyProps {
  card: ActionCard;
  metrics?: BriefingMetric[];
  resolving?: boolean;
  openLabel?: string;
  dismissLabel?: string;
  onOpen?: () => void;
  onDismiss?: () => void;
}

export function BriefingCardBody({
  card,
  metrics,
  resolving = false,
  openLabel = "Open",
  dismissLabel = "Dismiss",
  onOpen,
  onDismiss,
}: BriefingCardBodyProps) {
  const resolvedMetrics: BriefingMetric[] = (
    metrics ??
    card.rows.map((row) => ({
      key: row.key,
      value: row.lead,
      tone: row.tone,
    }))
  ).slice(0, 3);

  const summaryText =
    card.summary ||
    (card.preview?.type === "artifact" ? card.preview.summary : undefined) ||
    (card.preview?.type === "error" ? card.preview.summary : undefined);

  const hasActions = Boolean(onOpen || onDismiss);

  return (
    <div className="flex flex-col gap-3" data-slot="briefing-card-body">
      {summaryText ? (
        <p className="m-0 line-clamp-3 text-[12px] leading-[1.45] text-muted-foreground">
          {summaryText}
        </p>
      ) : null}

      {resolvedMetrics.length > 0 ? (
        <div
          className={cn(
            "grid gap-2 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-2",
            resolvedMetrics.length === 1 && "grid-cols-1",
            resolvedMetrics.length === 2 && "grid-cols-2",
            resolvedMetrics.length >= 3 && "grid-cols-3",
          )}
        >
          {resolvedMetrics.map((metric) => (
            <div
              className="flex min-w-0 flex-col gap-0.5 px-1"
              key={metric.key}
            >
              <span className="truncate text-[11px] text-muted-foreground">
                {metric.key}
              </span>
              <span
                className={cn(
                  "truncate text-[12.5px] font-medium tabular-nums",
                  metric.tone === "good" &&
                    "text-emerald-600 dark:text-emerald-400",
                  metric.tone === "warn" &&
                    "text-amber-600 dark:text-amber-400",
                  metric.tone === "danger" && "text-destructive",
                  (!metric.tone || metric.tone === "neutral") &&
                    "text-foreground",
                )}
              >
                {metric.value}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {hasActions ? (
        <div className="flex items-center gap-2">
          {onOpen ? (
            <button
              className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full bg-foreground/[0.06] px-3 text-[12px] font-medium text-foreground transition-colors hover:bg-foreground/[0.1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50"
              disabled={resolving}
              onClick={onOpen}
              type="button"
            >
              {openLabel}
            </button>
          ) : null}
          {onDismiss ? (
            <button
              className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full bg-foreground/[0.06] px-3 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.1] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50"
              disabled={resolving}
              onClick={onDismiss}
              type="button"
            >
              {dismissLabel}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
