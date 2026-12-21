import * as React from "react";
import { cn } from "@/lib/utils";
import { InfoTip } from "../liquid/info-tip";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";

/**
 * `prose` is the default because configuration is mostly reading, and every screen uses it so none is
 * wider than another. It is `max-w-3xl`, 768px: room for a row's label
 * and its control side by side. Page and section descriptions use the column's full width, so they line
 * up with the rows under them.
 *
 * `full` exists for one page. An audit log is a table you scan, and forcing it into the prose column
 * would wrap every row. The page is exactly the window's height and does not scroll: the title sits
 * at the pane's left edge, lined up with the table's first column rather than centred above a table
 * that is not, and the children fill what is left, so the table can be the one thing that scrolls.
 * It is not a licence for anything else to be wide. It is no column, so `PageShell` draws it itself.
 */
export type ShellWidth = "prose" | "wide" | "full";

/** `prose` is 40rem (640px, macOS System Settings width) and `wide` 72rem. */
const COLUMN_WIDTH: Record<Exclude<ShellWidth, "full">, string> = {
  prose: "max-w-[40rem]",
  wide: "max-w-[72rem]",
};

/**
 * The scroller and the centred `prose` column every configuration screen sits in, without the bar. The
 * bar needs the router, so `PageShell` draws it and passes `bar` to say whether it did; this file
 * imports nothing from the router so the extension can render the same column.
 */
export function PageColumn({
  bar,
  barContent,
  barTitle,
  children,
  className,
  width = "prose",
}: {
  /**
   * Whether the bar holds controls (the sidebar toggle, a Back link) and so takes its own height at
   * the top of the page. Without them it still appears, as a title bar, once the heading has
   * scrolled away, but takes no room before that.
   */
  bar: boolean;
  /** What the bar holds (the sidebar toggle, a Back link). Drawn stuck to the top of the scroller. */
  barContent?: React.ReactNode;
  /** The page's title, shown in the bar once the page's own heading has scrolled away. */
  barTitle?: string;
  children: React.ReactNode;
  className?: string;
  width?: Exclude<ShellWidth, "full">;
}) {
  /*
   * Whether the heading has left the top of the scroller. One boolean that flips at a threshold,
   * so scrolling re-renders this twice per trip, not once per frame.
   */
  const [scrolled, setScrolled] = React.useState(false);
  /*
   * A bar with controls sits above the heading, so the heading is gone a little later than on a
   * page whose heading starts at the top.
   */
  const threshold = bar ? 56 : 48;
  const onScroll = React.useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      const past = event.currentTarget.scrollTop > threshold;
      setScrolled((was) => (was === past ? was : past));
    },
    [threshold],
  );
  const hasBarContent = bar && barContent != null;

  return (
    <>
      {/*
       * The scroller. Every shell — app, admin, settings — is exactly the window's height and holds
       * the page in an inset panel that never grows past it, so a page taller than the window
       * scrolls here, inside the panel, and the panel's rounded corners stay on screen.
       *
       * `min-h-0` is the load-bearing half of `min-h-0 flex-1`: a flex item's default `min-height:
       * auto` refuses to shrink below its content, so `flex-1` alone would grow this past the panel
       * and the overflow would be clipped instead of scrolled.
       *
       * Separate from the centred column below so the scrollbar rides the pane's edge instead of
       * appearing inside the measure with content either side of it.
       */}
      <div
        className="min-h-0 flex-1 overflow-y-auto"
        data-slot="page-scroller"
        onScroll={onScroll}
      >
        {hasBarContent ? (
          /*
           * The bar rides the top of the scroller. At rest it is bare, so the page reads as one
           * sheet; once the heading has scrolled under it, it frosts over and says the page's name,
           * as a large title collapses into a navigation bar. No rule under it: the blur is the edge.
           */
          <div
            className={cn(
              "sticky top-0 z-10 flex h-12 w-full shrink-0 items-center gap-1 px-3 md:h-14",
              scrolled && "liquid-bar",
            )}
            data-scrolled={scrolled ? "" : undefined}
            data-slot="page-bar"
          >
            {barContent}
            {/* Drawn only once the heading is gone, so the page never says its name twice at once. */}
            {barTitle && scrolled ? (
              <span
                aria-hidden="true"
                className="liquid-fade-in min-w-0 flex-1 truncate px-1.5 font-semibold text-sm"
              >
                {barTitle}
              </span>
            ) : null}
          </div>
        ) : barTitle ? (
          /*
           * No controls to hold (a desktop window with the sidebar open): the same bar, but it takes
           * no room until it is needed. A zero-height sticky anchor holds it, so the heading keeps
           * its place at the top; past the threshold it fades in over the content as a frosted
           * title bar. Clear and click-through until then, so nothing under it is blocked.
           */
          <div className="sticky top-0 z-10 h-0" data-slot="page-bar-anchor">
            <div
              aria-hidden="true"
              className={cn(
                "absolute inset-x-0 top-0 flex h-12 items-center px-5 transition-opacity duration-200 ease-out motion-reduce:transition-none md:h-14 md:px-8",
                scrolled
                  ? "liquid-bar opacity-100"
                  : "pointer-events-none opacity-0",
              )}
              data-scrolled={scrolled ? "" : undefined}
              data-slot="page-bar"
            >
              <span
                className={cn(
                  "mx-auto w-full min-w-0 truncate font-semibold text-sm",
                  COLUMN_WIDTH[width],
                )}
              >
                {barTitle}
              </span>
            </div>
          </div>
        ) : null}
        <div
          className={cn(
            /*
             * The page's rhythm lives here, so a screen gets it by being a child rather than by
             * choosing a margin. The title block sits 28px above whatever comes first, tighter than
             * the 32–36px between sections, so the heading reads as part of the page it introduces
             * rather than as one more block at the same distance as all the others. Tabs are the
             * exception: they belong to the title, so they sit 24px under it and the content 28px
             * under them. These outrank the child's own `mt-*`, which is the point: a first section
             * or notice keeps its usual margin everywhere else and loses it only here.
             */
            "liquid-enter mx-auto flex w-full flex-col px-5 pb-20 md:px-8 md:pb-16",
            "[&>header+*]:mt-7 [&>header+nav]:mt-6 [&>header+nav+*]:mt-7",
            /*
             * Under a bar the heading sits just below it; without one it keeps enough room above
             * that it lands about where a subpage's heading does, rather than hard against the top.
             */
            bar ? "pt-3 md:pt-4" : "pt-7 md:pt-10",
            COLUMN_WIDTH[width],
            className,
          )}
        >
          {children}
        </div>
      </div>
    </>
  );
}

/** The heading's `?`: `info` when given, else the description when it is asked to be a tip. */
function headingTip(
  info: React.ReactNode,
  description: React.ReactNode,
  descriptionAsTooltip: boolean | undefined,
): React.ReactNode {
  if (info) return info;
  if (descriptionAsTooltip && description) return description;
  return null;
}

/** The page's title, its one primary action and its description. */
export function PageHeader({
  action,
  description,
  descriptionAsTooltip,
  info,
  title,
}: {
  action?: React.ReactNode;
  description?: React.ReactNode;
  /** Move `description` into a `?` beside the title instead of a paragraph under it. */
  descriptionAsTooltip?: boolean;
  /** An explanation behind a `?` beside the title. */
  info?: React.ReactNode;
  title: string;
}) {
  const tip = headingTip(info, description, descriptionAsTooltip);
  return (
    <header className="flex flex-col" data-slot="page-header">
      {/*
       * The title and its action share one row at least as tall as the action (a 32 to 36px pill),
       * so the button sits centred on the title's line inside the row instead of hanging below it
       * into the description. Every page gets the same row height, with an action or without.
       */}
      <div className="flex min-h-9 flex-row items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-1.5">
          <h1
            className="min-w-0 text-balance font-semibold text-[22px] leading-[28px] tracking-[-0.022em]"
            data-slot="page-title"
          >
            {title}
          </h1>
          {/* 1px down: the circle centres on the cap height, not on the line box. */}
          {tip ? (
            <InfoTip className="translate-y-px" label={`About ${title}`}>
              {tip}
            </InfoTip>
          ) : null}
        </div>
        {action ? (
          <div className="flex shrink-0 items-center">{action}</div>
        ) : null}
      </div>
      {description && !descriptionAsTooltip ? (
        <p className="mt-2.5 max-w-[56ch] text-pretty text-[13px] text-muted-foreground/85 leading-[19px]">
          {description}
        </p>
      ) : null}
    </header>
  );
}

/**
 * A titled group of rows.
 *
 * The gap above a section is deliberately large. These pages are lists of unrelated decisions, and
 * the space is what stops the eye running two of them together — it is doing the work a divider
 * would otherwise do, without drawing a line.
 */
export function PageSection({
  action,
  children,
  className,
  description,
  descriptionAsTooltip,
  id,
  info,
  title,
}: {
  action?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  description?: React.ReactNode;
  /** Move `description` into a `?` beside the title instead of a line under it. */
  descriptionAsTooltip?: boolean;
  /** An explanation behind a `?` beside the title. */
  info?: React.ReactNode;
  /** For an address that opens the page at this section, as its hash. */
  id?: string;
  title?: string;
}) {
  const tip = title
    ? headingTip(info, description, descriptionAsTooltip)
    : null;
  return (
    <section className={cn("mt-8 md:mt-9", className)} id={id}>
      {title ? (
        /*
         * 2px in, not 12px: the heading lines up with the page title's left edge (a hair inside,
         * for the side bearing of a smaller glyph) instead of drifting toward the rows' text.
         */
        <div className="flex min-h-6 flex-row items-center justify-between gap-4 px-0.5">
          {/*
           * Close to body size and lighter than the page title, so the sections read as parts of
           * the page rather than as a second row of titles competing with it.
           */}
          <div className="flex min-w-0 items-center gap-1">
            <h2 className="font-semibold text-[13px] text-foreground/85 tracking-[-0.006em]">
              {title}
            </h2>
            {tip ? <InfoTip label={`About ${title}`}>{tip}</InfoTip> : null}
          </div>
          {action}
        </div>
      ) : null}
      {description && !(descriptionAsTooltip && title) ? (
        <p className="mt-0.5 max-w-[60ch] px-0.5 text-pretty text-[12.5px] text-muted-foreground/85 leading-[18px]">
          {description}
        </p>
      ) : null}
      {children}
    </section>
  );
}

/** The one focus ring, shared by every pressable surface. */
const SURFACE_FOCUS =
  "outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)";

/**
 * The card itself: `.liquid-surface` (liquid.css) at 14px, the same surface `surface.card` draws for
 * stat tiles and notices, so everything stacked on a page is one family. A lit-from-above fill, a
 * top highlight, one hairline, a calm 1px lift in both themes.
 */
const SURFACE_BASE = "liquid-surface rounded-[14px]";

/**
 * The canonical content surface, so `PageRows`, `PageCard` and feature screens draw one card.
 *
 * - `default` — a resting card: rows, a form, a notice-sized offer.
 * - `interactive` — the same card pressed as a whole (a tile, a link card): brightens on hover with
 *   the pointer sheen, gives a little on press, takes the shared focus ring.
 * - `option` — a filled inset choice in a picker list (no border, so a list of them reads as things
 *   to pick rather than a stack of cards). `aria-pressed` marks the chosen one with the selection
 *   fill and an inset accent ring, drawn inside so choosing never shifts the rows.
 *
 * Elevation is declared once here; never nest one of these inside another.
 */
export const SURFACE_CARD_CLASSES = {
  default: SURFACE_BASE,
  // The foundation's pressable card: brightens and lifts under the pointer, sheen, gives on press.
  interactive: cn(
    SURFACE_BASE,
    "liquid-card-interactive liquid-sheen cursor-pointer",
  ),
  option: cn(
    "liquid-inset",
    SURFACE_FOCUS,
    "group/option flex w-full items-center gap-3 rounded-[12px] p-3 text-left",
    "transition-[background-color,transform] duration-150 ease-out motion-reduce:transition-none",
    "hover:bg-foreground/[0.06] active:scale-[0.99] active:bg-foreground/[0.08] motion-reduce:active:scale-100",
    "dark:active:bg-foreground/[0.1] dark:hover:bg-foreground/[0.08]",
    "disabled:pointer-events-none disabled:opacity-50",
    "aria-pressed:bg-sidebar-accent aria-pressed:ring-[1.5px] aria-pressed:ring-[color-mix(in_oklch,var(--ring)_60%,transparent)] aria-pressed:ring-inset",
    "aria-pressed:hover:bg-sidebar-accent dark:aria-pressed:bg-sidebar-accent dark:aria-pressed:hover:bg-sidebar-accent",
  ),
} as const;

export type SurfaceCardVariant = keyof typeof SURFACE_CARD_CLASSES;

/** A `div` drawn as the canonical surface. For a pressable card, put the classes on the element. */
export function SurfaceCard({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & { variant?: SurfaceCardVariant }) {
  return (
    <div
      className={cn(SURFACE_CARD_CLASSES[variant], className)}
      data-slot="surface-card"
      data-variant={variant}
      {...props}
    />
  );
}

/**
 * The card that rows live in.
 *
 * Rows are `<Item size="sm">` with a `<Separator />` between them; this is only the border around
 * them. Rendering nothing when there is nothing is deliberate — an empty bordered box reads as a
 * thing that failed to load, where absence reads as nothing to see yet.
 */
export function PageRows({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    /*
     * A macOS grouped inset list card (14px radius, p-0, overflow-hidden) so flush rows clip
     * cleanly to the card's corners on hover. Inset hairline dividers align with text (14px inset
     * for text-only rows, 52px left inset when preceded by a row with leading icon media).
     */
    <div
      className={cn(
        SURFACE_CARD_CLASSES.default,
        "mt-3 flex flex-col overflow-hidden p-0",
        "[&_[data-slot=item]]:rounded-none [&_button[data-slot=item]]:text-left",
        "[&_[data-slot=separator][data-orientation=horizontal]]:mr-3.5 [&_[data-slot=separator][data-orientation=horizontal]]:ml-3.5 [&_[data-slot=separator][data-orientation=horizontal]]:w-auto [&_[data-slot=separator][data-orientation=horizontal]]:bg-foreground/[0.08]",
        "[&_[data-slot=item]:has([data-slot=item-media])+[data-slot=separator][data-orientation=horizontal]]:ml-[52px]",
        className,
      )}
      data-slot="page-rows"
    >
      {children}
    </div>
  );
}

/**
 * The card a page-sized form sits in: the fields, then its buttons on the right.
 *
 * For a screen that exists to fill something in, reached from a list by its Add button, with
 * `PageShell`'s back button returning to it. The same border and fill as `PageRows`, so a form and
 * a list read as the same kind of surface, padded rather than divided because it holds fields.
 */
export function PageCard({
  children,
  className,
  footer,
}: {
  children: React.ReactNode;
  className?: string;
  /** The form's buttons, Cancel then the primary action. */
  footer?: React.ReactNode;
}) {
  return (
    <div className={cn(SURFACE_CARD_CLASSES.default, "p-4", className)}>
      {children}
      {footer ? (
        <div className="mt-6 flex justify-end gap-2">{footer}</div>
      ) : null}
    </div>
  );
}

/**
 * What a section says when it has nothing to list, drawn as shadcn's empty state.
 *
 * A calm card where the rows would be, so the section keeps its shape: the icon says what kind of
 * thing would be here, the title says that there is none, the description says how one arrives, and
 * `action` is the button that adds the first one when the page has one to offer.
 *
 * Only the description is required. A section that is empty for a reason rather than because
 * nothing was added yet (a feature turned off, a search with no match) can say just that.
 */
export function PageEmpty({
  action,
  children,
  icon: Icon,
  inline = false,
  title,
}: {
  action?: React.ReactNode;
  children?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  /**
   * One quiet line, for a section that is empty inside a card or between other rows, where a
   * whole empty state would shout. The title (if any) leads the sentence; the action sits at its end.
   * No card of its own: under other cards (a row of stat tiles, say) put it in `PageRows`, so it
   * is one more card of the same kind rather than a second, heavier surface.
   */
  inline?: boolean;
  title?: string;
}) {
  if (inline) {
    return (
      <div
        className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 text-sm"
        data-slot="empty"
        data-variant="inline"
      >
        <p className="min-w-0 flex-1 text-pretty text-muted-foreground leading-relaxed">
          {title ? (
            <span className="font-medium text-foreground">{title}. </span>
          ) : null}
          {children}
        </p>
        {action}
      </div>
    );
  }
  return (
    // The same calm surface as the rows it stands in for; no pattern, so the words carry it.
    <Empty className={cn(SURFACE_BASE, "mt-3 gap-4 px-6 py-11")}>
      <EmptyHeader className="max-w-[22rem] gap-1.5">
        {Icon ? (
          <EmptyMedia
            className="mb-1 size-11 rounded-[10px] [&_svg:not([class*='size-'])]:size-[22px]"
            variant="icon"
          >
            <Icon />
          </EmptyMedia>
        ) : null}
        {title ? (
          <EmptyTitle className="text-[14px] leading-5">{title}</EmptyTitle>
        ) : null}
        {children ? (
          <EmptyDescription className="max-w-[38ch] text-pretty text-[13px] leading-[19px]">
            {children}
          </EmptyDescription>
        ) : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}
