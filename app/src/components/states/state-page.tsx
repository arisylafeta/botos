import type * as React from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * The one layout every system state shares: route error, not found, forbidden and offline.
 *
 * A state can land in two places. Inside a shell (the app, Settings, Admin) the window already has
 * its backdrop and its one frosted panel, so the state sits quietly in the middle of that panel with
 * no surface of its own. With no shell around it (a failure above the layouts, a bad address before
 * sign-in) it paints the backdrop itself and holds its words in the one frosted pane, as Sign in
 * does. `layout` says which; left out, the page looks at where it was mounted.
 */
export type StateLayout = "embedded" | "page";

/** Where a shell's content panel starts. A state mounted under one of these is `embedded`. */
const SHELL = '[data-slot="sidebar-inset"], [data-state-host]';

export function StatePage({
  actions,
  children,
  detail,
  icon: Icon,
  layout,
  title,
  tone = "neutral",
}: {
  /** One primary action, then at most one quiet one. */
  actions?: React.ReactNode;
  /** One or two plain sentences: what happened, then what to do. */
  children?: React.ReactNode;
  /** A small technical line under the actions, for whoever is asked to help. */
  detail?: React.ReactNode;
  icon: React.ComponentType<{ className?: string; stroke?: number }>;
  layout?: StateLayout;
  title: string;
  tone?: "neutral" | "danger" | "warning";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState<StateLayout | null>(layout ?? null);
  // Before paint, so a state never draws one way and then the other.
  useLayoutEffect(() => {
    if (layout) return;
    setFound(ref.current?.closest(SHELL) ? "embedded" : "page");
  }, [layout]);
  const where = layout ?? found;

  const body = (
    <div
      className={cn(
        "liquid-enter flex w-full max-w-sm flex-col items-center text-center",
        where === "page" &&
          "glass-pane rounded-float border px-6 py-8 sm:px-8 sm:py-10",
      )}
      data-slot="state-page"
      data-tone={tone}
    >
      <div
        aria-hidden="true"
        className={cn(
          "liquid-inset flex size-14 items-center justify-center rounded-[16px]",
          tone === "danger" && "text-destructive",
          tone === "warning" && "text-warning",
          tone === "neutral" && "text-foreground",
        )}
      >
        <Icon className="size-6" stroke={1.75} />
      </div>
      <h1 className="mt-5 text-balance font-semibold text-xl leading-tight tracking-[-0.018em]">
        {title}
      </h1>
      {children ? (
        <p className="mt-2 max-w-[42ch] text-pretty text-muted-foreground text-sm leading-relaxed">
          {children}
        </p>
      ) : null}
      {actions ? (
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          {actions}
        </div>
      ) : null}
      {detail ? (
        <p className="mt-5 max-w-full break-words font-mono text-[0.8125rem] text-muted-foreground">
          {detail}
        </p>
      ) : null}
    </div>
  );

  return (
    <div
      className={cn(
        "flex w-full flex-1 items-center justify-center",
        where === "page"
          ? "glass-backdrop min-h-(--screen-h) p-4 text-foreground"
          : "min-h-0 px-4 py-12",
        // Held back for the one frame before the layout is known.
        where === null && "invisible",
      )}
      ref={ref}
    >
      {body}
    </div>
  );
}
