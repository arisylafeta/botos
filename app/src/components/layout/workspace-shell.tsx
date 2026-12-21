import type * as React from "react";
import { cn } from "@/lib/utils";
import { SidebarToggle, useSidebarToggleVisible } from "./sidebar-toggle";

/**
 * The frame the workspace's capability pages (Bots, Routines, Memory, Skills, Connections) sit in.
 *
 * `PageShell` is a 640px reading column for configuration: one decision per row. These pages are
 * collections a person scans and opens, so they get a wide canvas and a grid of cards instead, under
 * one compact frosted bar that keeps the page's name and its one primary action in reach while the
 * collection scrolls beneath it.
 *
 * The bar rides inside the scroller (sticky), so the content actually passes under the blur rather
 * than stopping at a hard edge.
 */
export function WorkspaceShell({
  action,
  children,
  className,
  count,
  description,
  title,
  toolbar,
}: {
  /** The page's one primary verb, drawn at the bar's right edge. */
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  /** How many things the page holds, as a muted pill beside the title. */
  count?: number;
  /** One quiet line about the page, at the top of the canvas. */
  description?: React.ReactNode;
  /** Filters, tabs or search, beside the description (or on their own row without one). */
  toolbar?: React.ReactNode;
  title: string;
}) {
  const showToggle = useSidebarToggleVisible();
  return (
    <div
      className="min-h-0 min-w-0 flex-1 overflow-y-auto"
      data-slot="workspace-scroller"
    >
      <div
        className="sticky top-0 z-20 flex h-[52px] shrink-0 items-center justify-between gap-3 border-foreground/[0.06] border-b bg-background/80 px-4 backdrop-blur-xl md:px-6"
        data-slot="workspace-bar"
      >
        <div className="flex min-w-0 items-center gap-2">
          {showToggle ? <SidebarToggle /> : null}
          <h1 className="truncate font-semibold text-[15px] text-foreground tracking-[-0.015em]">
            {title}
          </h1>
          {count !== undefined ? (
            <span className="shrink-0 rounded-full bg-foreground/[0.06] px-2 py-0.5 font-medium text-[11px] text-muted-foreground tabular-nums">
              {count}
            </span>
          ) : null}
        </div>
        {action ? (
          <div className="flex shrink-0 items-center gap-2">{action}</div>
        ) : null}
      </div>
      <div
        className={cn(
          "liquid-enter mx-auto w-full max-w-[1080px] px-4 py-6 pb-20 md:px-8",
          /*
           * Whatever comes first on the canvas (a section, a notice, a board drawn by another
           * component with its own top margin) starts at the canvas's padding, not 32px under it.
           */
          "[&>:first-child]:mt-0 [&>[data-slot=workspace-subheader]+*]:mt-0",
          className,
        )}
      >
        {description || toolbar ? (
          <div
            className={cn(
              "mb-6 flex flex-col gap-3",
              description && "sm:flex-row sm:items-center sm:justify-between",
            )}
            data-slot="workspace-subheader"
          >
            {description ? (
              <p className="max-w-[68ch] text-pretty text-[13px] text-muted-foreground leading-[19px]">
                {description}
              </p>
            ) : null}
            {toolbar ? (
              <div
                className={cn(
                  "flex min-w-0 items-center gap-2",
                  description ? "shrink-0" : "w-full",
                )}
              >
                {toolbar}
              </div>
            ) : null}
          </div>
        ) : null}
        {children}
      </div>
    </div>
  );
}

/** A labelled group of cards on the canvas: a tracked uppercase label, its count, and one verb. */
export function WorkspaceSection({
  action,
  children,
  className,
  count,
  description,
  id,
  title,
}: {
  action?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  count?: number;
  description?: React.ReactNode;
  id?: string;
  title?: string;
}) {
  return (
    <section className={cn("mt-8 first:mt-0", className)} id={id}>
      {title || action ? (
        <div className="flex min-h-6 items-center justify-between gap-4 px-0.5">
          {title ? (
            <h2 className="flex min-w-0 items-baseline gap-1.5 font-medium text-[11px] text-muted-foreground/75 uppercase tracking-[0.06em]">
              <span className="truncate">{title}</span>
              {count !== undefined ? (
                <span className="tabular-nums">{count}</span>
              ) : null}
            </h2>
          ) : (
            <span />
          )}
          {action}
        </div>
      ) : null}
      {description ? (
        <p className="mt-0.5 max-w-[68ch] text-pretty px-0.5 text-[12.5px] text-muted-foreground/85 leading-[18px]">
          {description}
        </p>
      ) : null}
      {children}
    </section>
  );
}

const GRID_COLS = {
  2: "sm:grid-cols-2",
  3: "sm:grid-cols-2 lg:grid-cols-3",
} as const;

/**
 * Cards in a responsive grid: one column on a phone, two from `sm`, three from `lg` by default.
 * `as="ul"` makes it a list, for a collection whose cards are each wrapped in an `<li>`.
 */
export function WorkspaceGrid({
  as: Tag = "div",
  children,
  className,
  cols = 3,
  ...props
}: React.HTMLAttributes<HTMLElement> & {
  as?: "div" | "ul";
  cols?: 2 | 3;
}) {
  return (
    <Tag
      className={cn("mt-3 grid grid-cols-1 gap-3", GRID_COLS[cols], className)}
      data-slot="workspace-grid"
      {...props}
    >
      {children}
    </Tag>
  );
}

const CARD_BASE =
  "relative min-w-0 rounded-[14px] border border-foreground/[0.07] bg-card/85 p-4 dark:bg-white/[0.035]";

const CARD_INTERACTIVE =
  "cursor-pointer outline-none transition-[background-color,border-color,transform] duration-150 ease-out hover:border-foreground/[0.13] hover:bg-card focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100 dark:hover:bg-white/[0.055]";

/** The card classes, for a pressable element (a `Link`, a `button`) that is itself the card. */
export function workspaceCardClasses({
  className,
  interactive = false,
}: {
  className?: string;
  interactive?: boolean;
} = {}) {
  return cn(
    CARD_BASE,
    interactive && CARD_INTERACTIVE,
    "group/card",
    className,
  );
}

/**
 * One thing in a collection: a 14px card with a hairline, no shadow and no inner borders. Elevation
 * is declared here once; never nest one inside another.
 */
export function WorkspaceCard({
  className,
  interactive = false,
  ...props
}: React.ComponentProps<"div"> & { interactive?: boolean }) {
  return (
    <div
      className={workspaceCardClasses({ className, interactive })}
      data-slot="workspace-card"
      {...props}
    />
  );
}

/**
 * For a hover-revealed control on a card (a `…` menu): hidden until the card is hovered or focused
 * within, while its menu is open, and always on a touch screen, where there is no hover.
 */
export const REVEAL_ON_CARD_HOVER =
  "opacity-0 transition-opacity duration-150 ease-out group-focus-within/card:opacity-100 group-hover/card:opacity-100 data-[popup-open]:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100";
