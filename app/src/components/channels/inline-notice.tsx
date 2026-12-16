import { IconAlertTriangle } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Something failed to load, said in one sentence with a way to try again.
 *
 * The conversation screens' own copy of the error pattern in docs/liquid-ui/PLAN.md §1.10: a card,
 * a warning mark in the destructive colour, plain words in the foreground colour (red text on a red
 * wash is the least readable thing on a page), and Retry when the caller has one to offer. Local to
 * the chat area until the shared one lands in `components/states`; see STATUS.md, Requests to A.
 */
export function InlineNotice({
  children,
  onRetry,
  retrying = false,
  className,
  action,
}: {
  children: ReactNode;
  /** Re-runs what failed. Omit when there is nothing to re-run from here. */
  onRetry?: () => void;
  retrying?: boolean;
  className?: string;
  /** In place of Retry, when the way forward is something else. */
  action?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "liquid-card flex min-h-12 items-center gap-3 rounded-card px-3 py-2",
        className,
      )}
      data-slot="inline-notice"
      role="alert"
    >
      <span className="liquid-inset grid size-8 shrink-0 place-items-center rounded-[8px] text-destructive">
        <IconAlertTriangle aria-hidden className="size-4" stroke={1.75} />
      </span>
      <p className="min-w-0 flex-1 text-sm leading-relaxed">{children}</p>
      {action ??
        (onRetry ? (
          <Button
            aria-busy={retrying}
            disabled={retrying}
            onClick={onRetry}
            size="sm"
            variant="secondary"
          >
            Try again
          </Button>
        ) : null)}
    </div>
  );
}
