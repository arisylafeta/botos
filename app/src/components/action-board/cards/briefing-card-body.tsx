import type { ActionCard } from "@openbot/shared/action-card";
import { useState } from "react";
import { cn } from "@/lib/utils";

export interface BriefingMetric {
  key: string;
  value: string;
  tone?: "neutral" | "good" | "warn" | "danger";
}

export interface BriefingCardBodyProps {
  card: ActionCard;
  resolving?: boolean;
  openLabel?: string;
  dismissLabel?: string;
  onOpen?: () => void;
  onDismiss?: () => void;
}

export function BriefingCardBody({
  card,
  resolving = false,
  openLabel = "Open",
  dismissLabel = "Dismiss",
  onOpen,
  onDismiss,
}: BriefingCardBodyProps) {
  const [summaryExpanded, setSummaryExpanded] = useState(false);

  const resolvedMetrics: BriefingMetric[] = card.rows
    .map((row) => ({
      key: row.key,
      value: row.lead,
      tone: row.tone,
    }))
    .slice(0, 3);

  const summaryText =
    card.summary ||
    (card.preview?.type === "artifact" ? card.preview.summary : undefined) ||
    (card.preview?.type === "error" ? card.preview.summary : undefined);
  const summaryCanExpand = Boolean(
    summaryText && (summaryText.length > 160 || summaryText.includes("\n")),
  );

  const stepsPreview =
    card.preview?.type === "steps" && card.preview.steps.length > 0
      ? card.preview
      : null;

  const hasActions = Boolean(onOpen || onDismiss);

  return (
    <div className="flex flex-col gap-3" data-slot="briefing-card-body">
      {summaryText ? (
        <div className="flex flex-col items-start gap-1">
          <p
            className={cn(
              "m-0 whitespace-pre-wrap text-[12px] leading-[1.45] text-muted-foreground",
              summaryCanExpand && !summaryExpanded && "line-clamp-3",
            )}
          >
            {summaryText}
          </p>
          {summaryCanExpand ? (
            <button
              aria-expanded={summaryExpanded}
              className="cursor-pointer rounded text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] max-md:min-h-11"
              onClick={() => setSummaryExpanded((prev) => !prev)}
              type="button"
            >
              {summaryExpanded ? "Show less" : "Show more"}
            </button>
          ) : null}
        </div>
      ) : null}

      {stepsPreview ? (
        <div className="flex flex-col gap-2 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-3">
          {stepsPreview.note ? (
            <p className="m-0 text-[11.5px] text-muted-foreground">
              {stepsPreview.note}
            </p>
          ) : null}
          <ol className="m-0 flex list-none flex-col gap-1 p-0">
            {stepsPreview.steps.slice(0, 3).map((step, index) => (
              <li
                className="flex items-baseline gap-2 text-[12px]"
                key={`${step.title}-${step.meta}`}
              >
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                  {index + 1}.
                </span>
                <span className="min-w-0 truncate font-medium text-foreground">
                  {step.title}
                </span>
                {step.meta ? (
                  <span className="ml-auto shrink-0 truncate font-mono text-[11px] tabular-nums text-muted-foreground">
                    {step.meta}
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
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
                    "text-emerald-700 dark:text-emerald-400",
                  metric.tone === "warn" &&
                    "text-amber-700 dark:text-amber-400",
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
              className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-foreground/[0.06] px-3 text-[12px] font-medium text-foreground transition-colors hover:bg-foreground/[0.1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
              disabled={resolving}
              onClick={onOpen}
              type="button"
            >
              {openLabel}
            </button>
          ) : null}
          {onDismiss ? (
            <button
              className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-foreground/[0.06] px-3 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.1] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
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
