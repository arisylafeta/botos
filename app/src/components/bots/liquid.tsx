import type * as React from "react";
import { useEffect, useState } from "react";
import { PageRows } from "@/components/layout/page-shell";
import { Loading, Notice, ShimmerBar } from "@/components/liquid";
import { cn } from "@/lib/utils";

/*
 * The Bots area's liquid building blocks (docs/liquid-ui/PLAN.md, §1).
 *
 * The surfaces themselves are the foundation's (`liquid.css`: `.liquid-card`, `.liquid-inset`, the
 * restyled `PageRows` and `Item`). What is here is what the Bots screens share on top of them and
 * the foundation does not offer yet: a quiet empty state, an inline error with a retry and a
 * layout-matched shimmer. Controls (switches, selects, dialogs, the primary button, pills) are the
 * shared ones in `@/components/liquid` and `@/components/ui`, never redrawn here.
 */

/** A group inside a card: a tonal fill with no border. */
export const LIQUID_INSET = "liquid-inset";

/** The one focus ring (PLAN §1.8). */
export const LIQUID_FOCUS =
  "outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)";

/** L3 card: the foundation's lit glass card. Never blurred, never nested. */
export const LIQUID_CARD = "liquid-card rounded-card";

/**
 * A card of rows: the foundation's `PageRows` (a 14px card, 10px rows 4px inside it, inset
 * hairlines), with a row drawn as a `<button>` reading from the left like the links beside it.
 * Rows answer the pointer as every other row in the app does (`ui/item`).
 */
export function BotRows({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <PageRows className={cn("[&_button[data-slot=item]]:text-left", className)}>
      {children}
    </PageRows>
  );
}

/**
 * A Bot's own light, washed into the corner of a glass tile from its orb's palette, so the glass
 * has a colour to hold. Gradients, not blurs. Returns the `style` for an absolutely placed layer.
 */
export function auraStyle(colors: {
  c1: string;
  c2: string;
  c4: string;
}): React.CSSProperties {
  return {
    background: [
      `radial-gradient(90% 90% at 0% 0%, color-mix(in oklch, ${colors.c2} 30%, transparent), transparent 68%)`,
      `radial-gradient(70% 80% at 100% 100%, color-mix(in oklch, ${colors.c1} 16%, transparent), transparent 70%)`,
      `radial-gradient(60% 60% at 70% 0%, color-mix(in oklch, ${colors.c4} 14%, transparent), transparent 70%)`,
    ].join(", "),
  };
}

/** A card that holds content rather than rows. */
export function BotCard({
  children,
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div className={cn(LIQUID_CARD, "p-4 sm:p-5", className)} {...props}>
      {children}
    </div>
  );
}

/**
 * Something failed: the shared notice, in the place the rows would be, with a way to try again
 * when it was a load. Replaces bare red text, the pink alert box and errors drawn as empty states.
 */
export function InlineError({
  children,
  className,
  onRetry,
  retrying = false,
}: {
  children: React.ReactNode;
  className?: string;
  /** The query's `refetch`. */
  onRetry?: () => void;
  retrying?: boolean;
}) {
  return (
    <Notice
      className={cn("mt-3 items-center", className)}
      onRetry={onRetry}
      retrying={retrying}
      retryLabel="Try again"
      tone="error"
    >
      {children}
    </Notice>
  );
}

/**
 * A section with nothing in it. Quiet: an inset tile, a title, one sentence and at most one action,
 * in the card the rows would be in. `compact` is the one-line form for a section that is one of
 * several on a page, so three empty sections do not read as three posters.
 */
export function BotEmpty({
  action,
  children,
  className,
  compact = false,
  icon: Icon,
  title,
}: {
  action?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  compact?: boolean;
  icon?: React.ComponentType<{ className?: string; stroke?: number }>;
  title?: string;
}) {
  if (compact) {
    return (
      <div
        className={cn(
          LIQUID_INSET,
          "mt-3 flex min-h-14 items-center gap-3 rounded-card px-4 py-3",
          className,
        )}
      >
        {Icon ? (
          <Icon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
            stroke={1.75}
          />
        ) : null}
        <p className="min-w-0 flex-1 text-pretty text-muted-foreground text-sm">
          {title ? (
            <span className="font-medium text-foreground">{title}</span>
          ) : null}
          {title && children ? " " : null}
          {children}
        </p>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
    );
  }
  return (
    <div
      className={cn(
        LIQUID_CARD,
        "mt-3 flex flex-col items-center px-6 py-10 text-center",
        className,
      )}
    >
      {Icon ? (
        <div
          className={cn(
            LIQUID_INSET,
            "mb-4 grid size-14 place-items-center rounded-[16px] text-muted-foreground",
          )}
        >
          <Icon aria-hidden className="size-6" stroke={1.5} />
        </div>
      ) : null}
      {title ? (
        <p className="font-semibold text-base tracking-[-0.01em]">{title}</p>
      ) : null}
      {children ? (
        <p className="mt-1 max-w-[42ch] text-pretty text-muted-foreground text-sm leading-relaxed">
          {children}
        </p>
      ) : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

/** True once `ms` have passed, so a load that answers at once never flashes its shimmer. */
export function useDelayed(ms = 150): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(true), ms);
    return () => window.clearTimeout(timer);
  }, [ms]);
  return shown;
}

const BAR_WIDTHS = [148, 116, 172, 132, 160] as const;

/**
 * The shape of a card of rows that hasn't loaded: the same card, the same 32px mark and two bars
 * per row, at the loaded rows' height, so nothing moves when they arrive. Waits 150ms before it
 * draws; the box is reserved meanwhile.
 */
export function RowsShimmer({
  label,
  rows = 3,
  media = "icon",
  className,
}: {
  /** What is loading, read once: "Loading your Bots". */
  label: string;
  rows?: number;
  media?: "icon" | "avatar" | "none";
  className?: string;
}) {
  const shown = useDelayed();
  return (
    <Loading className={className} label={label}>
      <div
        aria-hidden
        className={cn(
          LIQUID_CARD,
          "mt-3 flex flex-col p-1 transition-opacity duration-fast",
          shown ? "opacity-100" : "opacity-0",
        )}
      >
        {Array.from({ length: rows }, (_, index) => (
          <div
            className="flex h-[62px] items-center gap-3 px-3 max-md:h-[66px]"
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
            key={index}
          >
            {media === "none" ? null : (
              <ShimmerBar
                h={32}
                radius={media === "avatar" ? 999 : 8}
                round={media === "avatar"}
                w={32}
              />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <ShimmerBar h={12} w={BAR_WIDTHS[index % BAR_WIDTHS.length]} />
              <ShimmerBar className="max-w-[60%]" h={10} w={220} />
            </div>
          </div>
        ))}
      </div>
    </Loading>
  );
}
