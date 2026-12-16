import {
  IconAlertTriangle,
  IconCircleCheck,
  IconInfoCircle,
} from "@tabler/icons-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type NoticeTone = "error" | "warning" | "info" | "success";

export interface NoticeProps {
  tone?: NoticeTone;
  /** A short lead, in medium weight, before the sentence. Optional. */
  title?: ReactNode;
  /** The plain sentence: what happened and, if it helps, what to do. */
  children?: ReactNode;
  /** Draws a Retry button that calls this, for something that failed to load. */
  onRetry?: () => void;
  /** Retry is in flight: the button is disabled and says so to assistive technology. */
  retrying?: boolean;
  retryLabel?: string;
  /** An action of your own in place of Retry. */
  action?: ReactNode;
  className?: string;
}

const ICON: Record<NoticeTone, typeof IconAlertTriangle> = {
  error: IconAlertTriangle,
  warning: IconAlertTriangle,
  info: IconInfoCircle,
  success: IconCircleCheck,
};

const ICON_COLOUR: Record<NoticeTone, string> = {
  error: "text-destructive",
  warning: "text-warning",
  info: "text-muted-foreground",
  success: "text-success",
};

/**
 * An inline notice: a liquid card with an icon, a plain sentence and at most one action.
 *
 * The shared shape for "this section could not load" (docs/liquid-ui/PLAN.md §1.10): pass
 * `onRetry={query.refetch}` and the reason as children. An error is announced at once
 * (`role="alert"`); the other tones wait their turn (`role="status"`).
 */
export function Notice({
  tone = "error",
  title,
  children,
  onRetry,
  retrying = false,
  retryLabel = "Retry",
  action,
  className,
}: NoticeProps) {
  const Icon = ICON[tone];
  return (
    <div
      className={cn(
        "liquid-card flex items-start gap-3 rounded-card px-4 py-3 text-sm",
        className,
      )}
      data-slot="notice"
      data-tone={tone}
      role={tone === "error" ? "alert" : "status"}
    >
      <Icon
        aria-hidden="true"
        className={cn("mt-0.5 size-4 shrink-0", ICON_COLOUR[tone])}
        stroke={1.75}
      />
      <p className="min-w-0 flex-1 text-pretty leading-relaxed">
        {title ? <span className="font-medium">{title} </span> : null}
        <span className={title ? "text-muted-foreground" : undefined}>
          {children}
        </span>
      </p>
      {action ??
        (onRetry ? (
          <Button
            aria-busy={retrying || undefined}
            className="-my-1 shrink-0"
            disabled={retrying}
            onClick={onRetry}
            size="sm"
            variant="secondary"
          >
            {retryLabel}
          </Button>
        ) : null)}
    </div>
  );
}
