import type { ActionCard } from "@openbot/shared/action-card";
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
  onOpen?: () => void;
}

export function BriefingCardBody({
  card,
  resolving = false,
  openLabel = "Open",
  onOpen,
}: BriefingCardBodyProps) {
  const resolvedMetrics: BriefingMetric[] = card.rows
    .map((row) => ({
      key: row.key,
      value: row.lead,
      tone: row.tone,
    }))
    .slice(0, 3);

  const stepsPreview =
    card.preview?.type === "steps" && card.preview.steps.length > 0
      ? card.preview
      : null;
  const artifactPreview =
    card.preview?.type === "artifact" ? card.preview : null;
  const errorPreview = card.preview?.type === "error" ? card.preview : null;

  return (
    <div className="flex flex-col gap-2.5" data-slot="briefing-card-body">
      {artifactPreview ? (
        <div className="flex flex-col gap-1 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-2.5">
          <span className="truncate text-[12px] font-medium text-foreground">
            {artifactPreview.title}
          </span>
          {artifactPreview.summary ? (
            <p className="m-0 line-clamp-2 whitespace-pre-wrap text-[11.5px] leading-[1.4] text-muted-foreground">
              {artifactPreview.summary}
            </p>
          ) : null}
        </div>
      ) : null}

      {errorPreview ? (
        <div className="flex flex-col gap-1 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-2.5">
          <p className="m-0 text-[12px] font-medium leading-[1.4] text-destructive">
            {errorPreview.summary}
          </p>
          {errorPreview.trace ? (
            <p className="m-0 line-clamp-2 font-mono text-[11px] leading-[1.4] text-muted-foreground">
              {errorPreview.trace}
            </p>
          ) : null}
        </div>
      ) : null}

      {stepsPreview ? (
        <div className="flex flex-col gap-2 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-2.5">
          {stepsPreview.note ? (
            <p className="m-0 text-[11.5px] text-muted-foreground">
              {stepsPreview.note}
            </p>
          ) : null}
          <ol className="m-0 flex list-none flex-col gap-1 p-0">
            {stepsPreview.steps.slice(0, 3).map((step, index) => (
              <li
                className="flex min-w-0 items-baseline gap-2 text-[12px]"
                key={`${step.title}-${step.meta}`}
              >
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                  {index + 1}.
                </span>
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {step.title}
                </span>
                {step.meta ? (
                  <span className="ml-auto min-w-0 max-w-[45%] truncate font-mono text-[11px] tabular-nums text-muted-foreground">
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

      {onOpen ? (
        <div className="flex items-center gap-2">
          <button
            className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-foreground/[0.06] px-3 text-[12px] font-medium text-foreground transition-colors hover:bg-foreground/[0.1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
            disabled={resolving}
            onClick={onOpen}
            type="button"
          >
            {openLabel}
          </button>
        </div>
      ) : null}
    </div>
  );
}
