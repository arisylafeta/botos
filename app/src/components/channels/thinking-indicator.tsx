import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Chevron wavefront delays (ms) for a 3x3 grid, ported from DenchClaw / rebattery-platform LoadingState. */
const CELLS = Array.from({ length: 9 }, (_, index) => ({
  id: `r${Math.floor(index / 3)}c${index % 3}`,
  delay: ((index % 3) + Math.abs(Math.floor(index / 3) - 1)) * 90,
}));

/** Strip trailing ellipsis ("…" or "...") so shimmering status labels stay clean and dot-free. */
export function stripTrailingEllipsis(label: string): string {
  return label.replace(/(?:…|\.\.\.)+$/, "").trimEnd();
}

/** 3x3 pixel grid with a chevron wavefront; sized to sit in a trace step's node slot. */
export function PixelGrid({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 grid-cols-[repeat(3,3.5px)] gap-[1.5px] text-foreground",
        className,
      )}
      data-slot="pixel-grid"
    >
      {CELLS.map(({ id, delay }) => (
        <span
          className="chat-pixel-cell size-[3.5px] rounded-[1px] bg-current"
          key={id}
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  );
}

/** The thinking indicator: 3x3 chevron wavefront pixel grid plus a shimmering label. */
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
  return (
    <span
      className={cn(
        "inline-flex w-fit max-w-full min-w-0 items-center gap-2.5",
        className,
      )}
      data-slot="thinking-indicator"
      role={asStatus ? "status" : undefined}
    >
      <PixelGrid />
      <span
        className={cn(
          "chat-shimmer-label min-w-0 truncate font-medium text-[13px] leading-5",
          labelClassName,
        )}
      >
        {children}
      </span>
    </span>
  );
}
