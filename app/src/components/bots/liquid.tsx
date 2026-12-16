import { IconAlertTriangle } from "@tabler/icons-react";
import type * as React from "react";
import { useEffect, useState } from "react";
import { PageRows } from "@/components/layout/page-shell";
import { Loading, ShimmerBar } from "@/components/liquid";
import { GlassButton } from "@/components/liquid-glass";
import { Button } from "@/components/ui/button";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";

/*
 * The Bots area's liquid building blocks (docs/liquid-ui/PLAN.md, §1).
 *
 * LOCAL STAND-INS. The shared layers (`.liquid-card`, `.liquid-inset`, the restyled `PageRows`,
 * `Item`, `PageEmpty`, the inline error notice) belong to the foundation area. Until they land,
 * these draw the same thing from tokens, each carrying the shared class name beside its own
 * utilities so the shared rule takes over without a change here. Every Bots screen goes through
 * this file, so removing a stand-in is one edit.
 */

/** L3 card: translucent `--card`, a hairline and a top highlight. Never blurred, never nested. */
export const LIQUID_CARD = cn(
  "liquid-card rounded-[14px] border border-[color-mix(in_oklch,var(--foreground)_8%,transparent)] bg-card/90",
  "shadow-[inset_0_1px_0_rgb(255_255_255/0.9),0_1px_2px_rgb(15_23_42/0.04)]",
  "dark:border-white/[0.07] dark:bg-card/70 dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.06)]",
);

/** A group inside a card: a tonal fill with no border. */
export const LIQUID_INSET =
  "liquid-inset bg-foreground/[0.035] dark:bg-foreground/[0.05]";

/** The one focus ring (PLAN §1.8). */
export const LIQUID_FOCUS =
  "outline-none focus-visible:ring-[3px] focus-visible:ring-[color-mix(in_oklch,var(--ring)_45%,transparent)]";

/**
 * A card of rows: `PageRows` drawn as an L3 card. Rows are 10px pills inside the card's 6px
 * padding (14 − 6 ≈ 8–10, concentric), fill on hover and on press, and their dividers stay inset.
 */
export function BotRows({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <PageRows
      className={cn(
        LIQUID_CARD,
        "p-1.5 dark:border-white/[0.07]",
        "[&_[data-slot=item]]:rounded-[10px] [&_[data-slot=item]]:px-3 [&_[data-slot=item]]:py-3",
        "[&_[data-slot=item]]:transition-colors [&_[data-slot=item]]:duration-150",
        "[&_a[data-slot=item]:hover]:bg-foreground/[0.04] [&_button[data-slot=item]:hover]:bg-foreground/[0.04]",
        "[&_a[data-slot=item]:active]:bg-foreground/[0.07] [&_button[data-slot=item]:active]:bg-foreground/[0.07]",
        "dark:[&_a[data-slot=item]:hover]:bg-foreground/[0.06] dark:[&_button[data-slot=item]:hover]:bg-foreground/[0.06]",
        "[&_button[data-slot=item]]:text-left",
        // The 32px icon tile: an inset, not a bordered box.
        "[&_[data-slot=item-media][data-variant=icon]]:rounded-[8px] [&_[data-slot=item-media][data-variant=icon]]:bg-foreground/[0.045] [&_[data-slot=item-media][data-variant=icon]]:ring-0",
        "dark:[&_[data-slot=item-media][data-variant=icon]]:bg-foreground/[0.07]",
        // Dividers stop 12px short of both edges and never touch a hovered row's fill.
        "[&_[data-slot=separator][data-orientation=horizontal]]:mx-3 [&_[data-slot=separator][data-orientation=horizontal]]:bg-[color-mix(in_oklch,var(--foreground)_7%,transparent)]",
        className,
      )}
    >
      {children}
    </PageRows>
  );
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

type PillTone = "neutral" | "primary" | "success" | "warning" | "destructive";

const PILL_TONE: Record<PillTone, string> = {
  neutral:
    "bg-foreground/[0.06] text-muted-foreground dark:bg-foreground/[0.09]",
  primary: "bg-primary text-primary-foreground",
  success:
    "bg-[color-mix(in_oklch,var(--success)_14%,transparent)] text-success",
  warning:
    "bg-[color-mix(in_oklch,var(--warning,var(--destructive))_14%,transparent)] text-[var(--warning,var(--destructive))]",
  destructive:
    "bg-[color-mix(in_oklch,var(--destructive)_12%,transparent)] text-destructive",
};

/** A count or a short status, on tokens: "16 tools", "Paused", "Admin needed". */
export function Pill({
  children,
  className,
  tone = "neutral",
  ...props
}: React.ComponentProps<"span"> & { tone?: PillTone }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 font-medium text-xs tabular-nums leading-none",
        PILL_TONE[tone],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}

/**
 * The page's one bold action: tinted glass on `--primary`. At most one per view. Pass a router
 * `Link` as the child with `asChild` to keep its navigation.
 */
export function PrimaryAction({
  className,
  size = "sm",
  ...props
}: React.ComponentProps<typeof GlassButton>) {
  const theme = useGlassTheme();
  return (
    <GlassButton
      key={theme}
      material="tinted"
      size={size}
      className={cn(
        "shrink-0 bg-primary font-medium text-primary-foreground",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Something failed to load: one card, the sentence, and a way to try again. Replaces bare red
 * text, the pink alert box and errors drawn as empty states.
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
    <div
      className={cn(
        LIQUID_CARD,
        "mt-4 flex items-center gap-3 px-4 py-3",
        className,
      )}
      role="alert"
    >
      <IconAlertTriangle
        aria-hidden
        className="size-4 shrink-0 text-destructive"
        stroke={1.75}
      />
      <p className="min-w-0 flex-1 text-pretty text-sm">{children}</p>
      {onRetry ? (
        <Button
          aria-busy={retrying}
          className="shrink-0 rounded-full"
          disabled={retrying}
          onClick={onRetry}
          size="sm"
          variant="secondary"
        >
          Try again
        </Button>
      ) : null}
    </div>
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
          "mt-4 flex min-h-14 items-center gap-3 rounded-[12px] px-4 py-3",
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
        "mt-4 flex flex-col items-center px-6 py-10 text-center",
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
          "mt-4 flex flex-col p-1.5 transition-opacity duration-150",
          shown ? "opacity-100" : "opacity-0",
        )}
      >
        {Array.from({ length: rows }, (_, index) => (
          <div
            className="flex h-[62px] items-center gap-3 px-3"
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
