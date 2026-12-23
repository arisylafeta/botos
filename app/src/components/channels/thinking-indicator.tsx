import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Strip trailing ellipsis ("…" or "...") so shimmering status labels stay clean and dot-free. */
export function stripTrailingEllipsis(label: string): string {
  return label.replace(/(?:…|\.\.\.)+$/, "").trimEnd();
}

/** The thinking indicator: clean, dot-free shimmering status text. */
export function ThinkingIndicator({
  children,
  className,
  labelClassName,
  asStatus = true,
}: {
  children: ReactNode;
  className?: string;
  labelClassName?: string;
  /** Announce via `role="status"` when rendered standalone (disable when inside a button or outer status region). */
  asStatus?: boolean;
}) {
  const content =
    typeof children === "string" ? stripTrailingEllipsis(children) : children;

  return (
    <span
      className={cn(
        "inline-flex w-fit max-w-full min-w-0 items-center",
        className,
      )}
      data-slot="thinking-indicator"
      role={asStatus ? "status" : undefined}
    >
      <span
        className={cn(
          "chat-shimmer-label min-w-0 truncate font-medium text-[13px] leading-5",
          labelClassName,
        )}
      >
        {content}
      </span>
    </span>
  );
}
