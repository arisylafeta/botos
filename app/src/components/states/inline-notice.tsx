import {
  IconAlertTriangle,
  IconInfoCircle,
  IconRefresh,
} from "@tabler/icons-react";
import type * as React from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A notice in the flow of a page: something here failed, or there is one thing to know.
 *
 * The one shape for a section that could not load. It replaces the bare red sentence, the pink
 * banner and the empty state that was really an error: an icon in the notice's own colour, a plain
 * sentence, and Try again wired to the query's `refetch`. An error is announced (`role="alert"`);
 * a note is not.
 *
 * It takes its top margin from where it stands, like `PageRows` and `PageEmpty`, so it can stand
 * where the rows would have been.
 */
export function InlineNotice({
  action,
  children,
  className,
  onRetry,
  retryLabel = "Try again",
  retrying = false,
  title,
  tone = "error",
}: {
  /** Instead of Try again, for a notice whose next step is something else. */
  action?: React.ReactNode;
  /** The sentence: what failed, in the person's terms, and one next step. */
  children: React.ReactNode;
  className?: string;
  /** The query's `refetch`. Draws Try again. */
  onRetry?: () => void;
  retryLabel?: string;
  /** The retry is in flight. */
  retrying?: boolean;
  title?: string;
  tone?: "error" | "warning" | "info";
}) {
  const Icon = tone === "info" ? IconInfoCircle : IconAlertTriangle;
  return (
    <div
      className={cn(
        "liquid-card flex items-start gap-3 rounded-card border p-3 pl-4 text-sm max-sm:flex-wrap",
        className,
      )}
      data-slot="inline-notice"
      data-tone={tone}
      role={tone === "error" ? "alert" : "note"}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-2 size-4 shrink-0",
          tone === "error" && "text-destructive",
          tone === "warning" && "text-warning",
          tone === "info" && "text-muted-foreground",
        )}
        stroke={1.75}
      />
      <div className="min-w-0 flex-1 py-1.5 leading-relaxed">
        {title ? <p className="font-medium">{title}</p> : null}
        <div
          className={cn(
            "text-pretty",
            title ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {children}
        </div>
      </div>
      {action ??
        (onRetry ? (
          <Button
            aria-busy={retrying || undefined}
            className="shrink-0 max-sm:ml-7"
            disabled={retrying}
            onClick={onRetry}
            size="sm"
            variant="secondary"
          >
            <IconRefresh
              className={cn(
                retrying && "animate-spin motion-reduce:animate-none",
              )}
            />
            {retryLabel}
          </Button>
        ) : null)}
    </div>
  );
}
