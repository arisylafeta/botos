import {
  type Icon,
  IconAlertTriangle,
  IconInfoCircle,
  IconRefresh,
} from "@tabler/icons-react";
import type * as React from "react";
import { SegmentedTabs, type SegmentedTabsProps } from "@/components/liquid";
import { GlassButton, type GlassButtonProps } from "@/components/liquid-glass";
import { Button } from "@/components/ui/button";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";

/**
 * The building blocks Admin and the shared management pages draw their own surfaces with: the
 * things `PageShell`, `PageRows` and `Item` do not cover. One notice, one status pill, one stat
 * tile, one primary action, one form bar, so thirty screens do not grow thirty of each.
 *
 * `surface` names the foundation's classes (liquid.css) by what a screen uses them for, so a screen
 * never spells out a layer's recipe and the recipe can change in one place.
 *
 * There is deliberately no stylesheet beside this file. One was imported from here, and its
 * `@layer components` block reached the page before the app's own stylesheet, which made
 * `components` the first layer declared and so the weakest: Tailwind's reset then outranked
 * `.liquid-field`, and every text field in the app lost its fill and its border. Everything here is
 * the foundation's classes and Tailwind utilities.
 */
export const surface = {
  /** An L3 card: translucent, hairline, top highlight, no blur. 14px. */
  card: "liquid-card rounded-card",
  /** A group inside a card. Never a second card. 12px unless the call site says otherwise. */
  inset: "liquid-inset rounded-[var(--radius-lg)]",
  /**
   * A card that is itself a link or a button: the foundation's interactive glass (it brightens
   * under the pointer, a light follows the pointer across it, and it gives on press).
   */
  pressable: "liquid-focus liquid-card-interactive liquid-sheen",
  /** A row inside a card with its own rounded hover fill. */
  row: "rounded-row transition-colors duration-fast ease-out active:bg-surface-pressed motion-reduce:transition-none [@media(hover:hover)]:hover:bg-surface-hover",
  /** A hairline between rows that stops 12px short of both edges. */
  divider: "liquid-divider-inset",
  /** The shared focus ring, for an element that is not a `ui/` primitive. */
  focus: "liquid-focus",
  /** Content arriving after a shimmer. */
  fadeIn: "liquid-fade-in",
} as const;

type Tone = "error" | "warning" | "info";

const NOTICE_ICON: Record<Tone, Icon> = {
  error: IconAlertTriangle,
  warning: IconAlertTriangle,
  info: IconInfoCircle,
};

const NOTICE_ICON_COLOR: Record<Tone, string> = {
  error: "text-destructive",
  warning: "text-warning",
  info: "text-muted-foreground",
};

/**
 * Something the page has to say in place: a list that could not be read, a feature that is not set
 * up, a caution beside a form. One sentence, an icon, and at most one way forward.
 *
 * A failed read passes `onRetry` (the query's `refetch`), so "Reload the page" is never the only
 * way out. An error is announced (`role="alert"`); the other tones are a note.
 *
 * The same props and the same drawing as `components/states/inline-notice.tsx` (Area E's, for the
 * whole app), which is not on this branch yet. Once both are in one tree this becomes a re-export
 * of that one, and no screen changes.
 */
export function InlineNotice({
  action,
  children,
  className,
  onRetry,
  retryLabel = "Try again",
  retrying = false,
  title,
  tone = "error",
}: {
  /** Instead of Try again, for a notice whose next step is something else. */
  action?: React.ReactNode;
  /** The sentence: what failed, in the person's terms, and one next step. */
  children?: React.ReactNode;
  className?: string;
  /** The query's `refetch`. Draws Try again. */
  onRetry?: () => void;
  retryLabel?: string;
  /** The retry is in flight. */
  retrying?: boolean;
  title?: string;
  tone?: Tone;
}) {
  const Icon = NOTICE_ICON[tone];
  return (
    <div
      className={cn(
        surface.card,
        "flex items-start gap-3 py-3 pr-4 pl-4 text-sm max-sm:flex-wrap",
        className,
      )}
      data-slot="inline-notice"
      data-tone={tone}
      role={tone === "error" ? "alert" : "note"}
    >
      <Icon
        aria-hidden="true"
        className={cn("mt-2 size-4 shrink-0", NOTICE_ICON_COLOR[tone])}
        stroke={1.75}
      />
      <div className="min-w-0 flex-1 py-1.5 leading-relaxed">
        {title ? <p className="font-medium">{title}</p> : null}
        {children ? (
          <div
            className={cn(
              "text-pretty",
              title ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {children}
          </div>
        ) : null}
      </div>
      {action ??
        (onRetry ? (
          <Button
            aria-busy={retrying || undefined}
            className="shrink-0 max-sm:ml-7"
            disabled={retrying}
            onClick={onRetry}
            size="sm"
            variant="secondary"
          >
            <IconRefresh
              className={cn(
                retrying && "animate-spin motion-reduce:animate-none",
              )}
            />
            {retryLabel}
          </Button>
        ) : null)}
    </div>
  );
}

type PillTone = "success" | "danger" | "warning" | "neutral" | "accent";

const PILL_TONE: Record<PillTone, string> = {
  success:
    "bg-[color-mix(in_oklch,var(--success)_14%,transparent)] text-[color-mix(in_oklch,var(--success)_82%,var(--foreground))]",
  danger:
    "bg-[color-mix(in_oklch,var(--destructive)_12%,transparent)] text-[color-mix(in_oklch,var(--destructive)_85%,var(--foreground))]",
  warning:
    "bg-[color-mix(in_oklch,var(--warning)_16%,transparent)] text-[color-mix(in_oklch,var(--warning)_70%,var(--foreground))]",
  neutral:
    "bg-[color-mix(in_oklch,var(--foreground)_6%,transparent)] text-muted-foreground",
  accent:
    "bg-[color-mix(in_oklch,var(--ring)_16%,transparent)] text-[color-mix(in_oklch,var(--ring)_60%,var(--foreground))]",
};

const PILL_DOT: Record<PillTone, string> = {
  success: "bg-success",
  danger: "bg-destructive",
  warning: "bg-warning",
  neutral: "bg-muted-foreground/60",
  accent: "bg-ring",
};

/** A short status in a capsule: "Ready", "Needs setup", "3 rules". Tokens only. */
export function StatusPill({
  children,
  className,
  dot = false,
  tone = "neutral",
  ...props
}: {
  children: React.ReactNode;
  className?: string;
  /** A leading dot, for a state something is in right now ("Running"). */
  dot?: boolean;
  tone?: PillTone;
} & Omit<React.ComponentProps<"span">, "children" | "className">) {
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 font-medium text-xs tabular-nums leading-none",
        PILL_TONE[tone],
        className,
      )}
      data-slot="status-pill"
      data-tone={tone}
      {...props}
    >
      {dot ? (
        <span
          aria-hidden="true"
          className={cn("size-1.5 rounded-full", PILL_DOT[tone])}
        />
      ) : null}
      {children}
    </span>
  );
}

/** One number a page reports, with what it counts under it. Sits in a grid of its peers. */
export function StatTile({
  className,
  hint,
  label,
  value,
}: {
  className?: string;
  /** A short qualifier under the label: "of 12 sent". */
  hint?: React.ReactNode;
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div
      className={cn(surface.card, "flex min-w-0 flex-col gap-1 p-4", className)}
      data-slot="stat-tile"
    >
      <dd className="font-semibold text-2xl tabular-nums leading-tight tracking-[-0.018em]">
        {value}
      </dd>
      <dt className="truncate font-medium text-sm">{label}</dt>
      {hint ? (
        <p className="text-muted-foreground text-xs leading-snug">{hint}</p>
      ) : null}
    </div>
  );
}

/**
 * The one primary action of a view, in tinted glass on `--primary`: a page header's Add button, an
 * empty state's first step, a form's Save. One per view; everything beside it is a plain button.
 *
 * `asChild` puts the glass on a router `<Link>`. Keyed on the theme so the canvas redraws when it
 * switches.
 */
const DISABLED_SIZE: Record<NonNullable<GlassButtonProps["size"]>, string> = {
  sm: "h-8 gap-1.5 px-4 text-[13px] [&_svg]:size-3.5",
  md: "h-10 gap-2 px-5 text-sm [&_svg]:size-4",
  lg: "h-12 gap-2 px-6 text-[15px] [&_svg]:size-[18px]",
  xl: "h-16 gap-2.5 px-8 text-lg [&_svg]:size-5",
};

export function PrimaryAction({
  className,
  size = "sm",
  ...props
}: GlassButtonProps) {
  const theme = useGlassTheme();
  /*
   * An action that cannot be taken yet is not glass. The kit only fades a disabled button, and
   * faded tinted glass keeps its rim and reads as a broken control; a flat quiet capsule of the
   * same size reads as "not yet", and nothing moves when it becomes the real button.
   */
  if (props.disabled && !props.asChild) {
    const { children, icon, iconPosition = "end" } = props;
    return (
      <button
        aria-busy={props["aria-busy"]}
        aria-describedby={props["aria-describedby"]}
        aria-label={props["aria-label"]}
        className={cn(
          "inline-flex shrink-0 cursor-not-allowed select-none items-center justify-center whitespace-nowrap rounded-full bg-inset font-medium text-muted-foreground",
          DISABLED_SIZE[size],
          className,
        )}
        data-slot="primary-action"
        disabled
        form={props.form}
        id={props.id}
        name={props.name}
        title={props.title}
        type={props.type ?? "button"}
      >
        {iconPosition === "start" ? icon : null}
        {children}
        {iconPosition === "end" ? icon : null}
      </button>
    );
  }
  return (
    <GlassButton
      className={cn("shrink-0 bg-primary text-primary-foreground", className)}
      key={theme}
      material="tinted"
      size={size}
      {...props}
    />
  );
}

/**
 * The foundation's `SegmentedTabs` (the kit's travelling lens), with the lens given an opaque
 * colour in the dark theme.
 *
 * The kit reads the lens's colour from the flat highlight's computed background and keeps only
 * its red, green and blue (`glass-lens.tsx`: `color = [c[0], c[1], c[2]]`). The foundation's
 * highlight is `--glass-card-fill`, which in dark is the foreground at 5.5%: with the alpha
 * dropped that is near-white, so the lens crossed the track as a white pill with its label lost.
 * The same tone mixed into the background, opaque, travels as the pill that rests there.
 * Requested of Area A for the wrapper itself; this goes when that lands.
 */
export function ViewTabs<T extends string>({
  className,
  ...props
}: SegmentedTabsProps<T>) {
  return (
    <SegmentedTabs<T>
      className={cn(
        "dark:[&_[data-glass-highlight]]:bg-[color-mix(in_oklch,var(--background),var(--foreground)_9%)]",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The buttons of a page-sized form, floating at the bottom of the scroller so Save is on screen
 * however long the form is. Cancel first, the primary action last.
 *
 * `status` is the one line that says where the form stands ("Unsaved changes", an error): it sits
 * at the start of the bar and wraps above the buttons on a narrow screen.
 */
export function FormActionBar({
  children,
  className,
  status,
}: {
  children: React.ReactNode;
  className?: string;
  status?: React.ReactNode;
}) {
  return (
    <div
      className={cn("sticky bottom-4 z-10 mt-8", className)}
      data-slot="form-action-bar"
    >
      <div className="liquid-float flex flex-row flex-wrap items-center justify-end gap-2 rounded-card bg-popover p-2 pl-4">
        {status ? (
          <div className="min-w-0 flex-1 basis-40 text-muted-foreground text-sm">
            {status}
          </div>
        ) : null}
        <div className="flex flex-row items-center gap-2">{children}</div>
      </div>
    </div>
  );
}

/** An exact name an admin types or sets: an env var, an id, a command. */
export function CodeChip({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <code
      className={cn(
        "rounded-[6px] bg-[color-mix(in_oklch,var(--foreground)_6%,transparent)] px-1.5 py-0.5 font-mono text-[0.8125rem] text-foreground",
        className,
      )}
    >
      {children}
    </code>
  );
}

/** A 32px tile holding the first letter of a name, for a thing with no mark of its own. */
export function Monogram({
  className,
  name,
}: {
  className?: string;
  name: string;
}) {
  const letter = name.trim().charAt(0).toUpperCase() || "?";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-[color-mix(in_oklch,var(--ring)_14%,transparent)] font-semibold text-[color-mix(in_oklch,var(--ring)_55%,var(--foreground))] text-sm",
        className,
      )}
    >
      {letter}
    </span>
  );
}
