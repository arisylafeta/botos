import type { ActionCardDataRow } from "@openbot/shared/action-card";
import { cn } from "@/lib/utils";

/**
 * Compact opaque well rendering up to the first 3 key/lead rows on a card face
 * (e.g. CI checks on Merge cards or metadata rows on Media cards).
 */
export function CardInlineRows({
  rows,
}: {
  rows: readonly ActionCardDataRow[];
}) {
  if (rows.length === 0) return null;

  return (
    <div
      className="flex flex-col gap-1 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-3"
      data-slot="card-inline-rows"
    >
      {rows.slice(0, 3).map((row) => (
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
  );
}
