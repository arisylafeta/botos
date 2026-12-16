import type * as React from "react";
import { cn } from "@/lib/utils";

export type StatusTone = "success" | "warning" | "danger" | "neutral";

const TONE: Record<StatusTone, string> = {
  success: "bg-success/10 text-success",
  warning: "bg-warning/10 text-warning",
  danger: "bg-destructive/10 text-destructive",
  neutral: "bg-inset text-muted-foreground",
};

/**
 * A row's state in a word: Ready, Needs setup, Connected, Stopped.
 *
 * One capsule on the status tokens, so it holds in both themes and every skin: a tint of the
 * colour behind the colour itself. The word carries the meaning; the colour only repeats it, and
 * `dot` adds a mark for a state that is live (connected, running, recording).
 */
export function StatusPill({
  children,
  className,
  dot = false,
  tone = "neutral",
  ...props
}: React.ComponentProps<"span"> & {
  dot?: boolean;
  tone?: StatusTone;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 font-medium text-xs",
        TONE[tone],
        className,
      )}
      data-slot="status-pill"
      data-tone={tone}
      {...props}
    >
      {dot ? (
        <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      ) : null}
      {children}
    </span>
  );
}
