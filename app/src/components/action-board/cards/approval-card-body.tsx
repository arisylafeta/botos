import type { ActionCard } from "@openbot/shared/action-card";
import { IconLock } from "@tabler/icons-react";
import { useState } from "react";
import { cn } from "@/lib/utils";

export interface ApprovalCardBodyProps {
  card: ActionCard;
  resolving?: boolean;
  approveLabel?: string;
  rejectLabel?: string;
  onApprove: () => void;
  onReject: () => void;
}

export function ApprovalCardBody({
  card,
  resolving = false,
  approveLabel,
  rejectLabel = "Reject",
  onApprove,
  onReject,
}: ApprovalCardBodyProps) {
  const [summaryExpanded, setSummaryExpanded] = useState(false);

  const resolvedApproveLabel =
    approveLabel ??
    (card.ctaLabel && card.ctaLabel !== "Slide to confirm"
      ? card.ctaLabel
      : "Approve");

  const preview = card.preview;
  const summaryCanExpand = Boolean(
    card.summary && (card.summary.length > 160 || card.summary.includes("\n")),
  );

  return (
    <div className="flex flex-col gap-3" data-slot="approval-card-body">
      {/* Inline preview well (opaque in_oklab, concentric 8px radius) */}
      {preview?.type === "draft" ? (
        <div className="flex flex-col gap-2 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-3">
          <div className="flex flex-col gap-1 text-[11.5px]">
            <div className="flex items-baseline gap-2">
              <span className="shrink-0 text-muted-foreground">To</span>
              <span className="min-w-0 break-words font-medium text-foreground">
                {preview.to}
              </span>
            </div>
            {preview.subject ? (
              <div className="flex items-baseline gap-2">
                <span className="shrink-0 text-muted-foreground">Subject</span>
                <span className="min-w-0 truncate font-medium text-foreground">
                  {preview.subject}
                </span>
              </div>
            ) : null}
          </div>
          <p className="m-0 line-clamp-3 whitespace-pre-wrap text-[12px] leading-[1.45] text-foreground/85">
            {preview.body}
          </p>
        </div>
      ) : preview?.type === "command" ? (
        <div className="flex flex-col gap-2 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-3">
          {preview.target ? (
            <div className="flex items-baseline gap-2 text-[11.5px]">
              <span className="shrink-0 text-muted-foreground">Target</span>
              <span className="min-w-0 break-words font-medium text-foreground">
                {preview.target}
              </span>
            </div>
          ) : null}
          <code className="block break-all whitespace-pre-wrap font-mono text-[11.5px] leading-[1.45] text-foreground">
            {preview.command}
          </code>
          <p className="m-0 break-words text-[11.5px] leading-[1.4] text-muted-foreground">
            {preview.impact}
          </p>
        </div>
      ) : preview?.type === "steps" ? (
        <div className="flex flex-col gap-2 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-3">
          <p className="m-0 text-[11.5px] text-muted-foreground">
            {preview.note}
          </p>
          <ol className="m-0 flex list-none flex-col gap-1 p-0">
            {preview.steps.slice(0, 3).map((step, index) => (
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
      ) : preview?.type === "error" ? (
        <div className="flex flex-col gap-1 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-3">
          <p className="m-0 text-[12px] font-medium text-destructive">
            {preview.summary}
          </p>
          {preview.trace ? (
            <p className="m-0 line-clamp-3 font-mono text-[11px] leading-[1.4] text-muted-foreground">
              {preview.trace}
            </p>
          ) : null}
        </div>
      ) : card.rows.length > 0 ? (
        <div className="flex flex-col gap-1 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-3">
          {card.rows.slice(0, 3).map((row) => (
            <div
              className="flex items-baseline justify-between gap-2 text-[12px]"
              key={row.key}
            >
              <span className="shrink-0 text-[11.5px] text-muted-foreground">
                {row.key}
              </span>
              <span
                className={cn(
                  "min-w-0 break-words text-right font-mono text-[11.5px] tabular-nums",
                  row.tone === "good" &&
                    "font-medium text-emerald-700 dark:text-emerald-400",
                  row.tone === "warn" &&
                    "font-medium text-amber-700 dark:text-amber-400",
                  row.tone === "danger" && "font-medium text-destructive",
                  (!row.tone || row.tone === "neutral") && "text-foreground",
                )}
              >
                {row.lead}
              </span>
            </div>
          ))}
        </div>
      ) : card.summary ? (
        <div className="flex flex-col items-start gap-1 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-3">
          <p
            className={cn(
              "m-0 whitespace-pre-wrap text-[12px] leading-[1.45] text-foreground/85",
              summaryCanExpand && !summaryExpanded && "line-clamp-3",
            )}
          >
            {card.summary}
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

      {card.safetyFloor ? (
        <div className="flex items-start gap-1.5 text-[11.5px] leading-[1.4] text-amber-700 dark:text-amber-400">
          <IconLock className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{card.safetyFloor}</span>
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <button
          className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-primary px-3.5 text-[12px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
          disabled={resolving}
          onClick={onApprove}
          type="button"
        >
          {resolvedApproveLabel}
        </button>
        <button
          className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-foreground/[0.06] px-3 text-[12px] font-medium text-foreground transition-colors hover:bg-foreground/[0.1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
          disabled={resolving}
          onClick={onReject}
          type="button"
        >
          {rejectLabel}
        </button>
      </div>
    </div>
  );
}
