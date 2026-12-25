import {
  type Icon,
  IconAlertTriangle,
  IconCircleCheck,
  IconDots,
  IconInfoCircle,
  IconRefresh,
} from "@tabler/icons-react";
import type * as React from "react";
import {
  PrimaryButton,
  type PrimaryButtonProps,
  ShimmerGroup,
} from "@/components/liquid";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * The building blocks Connections, Routines, Skills, Memory and the browser share for what
 * `PageShell`, `PageRows` and `Item` do not cover: one notice, one status pill, one primary action.
 *
 * LOCAL STAND-INS (docs/liquid-ui/PLAN.md §3). `InlineNotice`, `StatusPill` and `PrimaryAction` have
 * the same props and the same drawing as `components/manage/liquid-parts.tsx` (Admin's) and
 * `components/states/inline-notice.tsx` (the whole app's). Once one of those is shared from
 * `components/liquid`, each of these becomes a re-export and no screen changes.
 */

/**
 * Unified crisp non-frosted Settings v2.1 card surface shared across Capabilities pages:
 * nearly-opaque card fill, zero backdrop-blur frost, hairline border, and subtle shadow.
 */
export const CRISP_CARD_SURFACE =
  "rounded-[14px] border border-border bg-card/[0.97] bg-none shadow-xs backdrop-blur-none";

/**
 * Settings v2.1 surface overrides for Capabilities `PageShell` containers:
 * crisp non-frosted cards (`PageRows`, `SurfaceCard`, non-inline `PageEmpty`),
 * tightened section rhythm, and compact row cadence while preserving brand logos.
 */
export const CAPABILITIES_SHELL_CLASS = [
  "[&_section]:mt-5 md:[&_section]:mt-6",
  "[&_[data-slot=page-rows]]:mt-2",
  "[&_[data-slot=page-rows]]:bg-none",
  "[&_[data-slot=page-rows]]:bg-card/[0.97]",
  "[&_[data-slot=page-rows]]:backdrop-blur-none",
  "[&_[data-slot=page-rows]]:border",
  "[&_[data-slot=page-rows]]:border-border",
  "[&_[data-slot=page-rows]]:shadow-xs",
  "[&_[data-slot=surface-card]]:bg-none",
  "[&_[data-slot=surface-card]]:bg-card/[0.97]",
  "[&_[data-slot=surface-card]]:backdrop-blur-none",
  "[&_[data-slot=surface-card]]:border",
  "[&_[data-slot=surface-card]]:border-border",
  "[&_[data-slot=surface-card]]:shadow-xs",
  "[&_[data-slot=empty]:not([data-variant=inline])]:mt-2",
  "[&_[data-slot=empty]:not([data-variant=inline])]:bg-none",
  "[&_[data-slot=empty]:not([data-variant=inline])]:bg-card/[0.97]",
  "[&_[data-slot=empty]:not([data-variant=inline])]:backdrop-blur-none",
  "[&_[data-slot=empty]:not([data-variant=inline])]:border",
  "[&_[data-slot=empty]:not([data-variant=inline])]:border-border",
  "[&_[data-slot=empty]:not([data-variant=inline])]:shadow-xs",
  "[&_[data-slot=item]]:min-h-10",
  "[&_[data-slot=item]]:py-2.5",
].join(" ");

type Tone = "error" | "warning" | "info" | "success";

const NOTICE_ICON: Record<Tone, Icon> = {
  error: IconAlertTriangle,
  warning: IconAlertTriangle,
  info: IconInfoCircle,
  success: IconCircleCheck,
};

const NOTICE_ICON_COLOR: Record<Tone, string> = {
  error: "text-destructive",
  warning: "text-warning",
  info: "text-muted-foreground",
  success: "text-success",
};

/**
 * Something the page has to say in place: a list that could not be read, a feature that is not set
 * up, a caution beside a form. One sentence, an icon, and at most one way forward.
 *
 * A failed read passes `onRetry` (the query's `refetch`). An error is announced (`role="alert"`),
 * good news is a `status`, the other tones are a note. Pass `role` where a test or a screen reader
 * needs another.
 *
 * `quiet` draws it without the card, for a notice that already sits inside a card or a dialog: a
 * card in a card is the one thing the layers forbid.
 */
export function InlineNotice({
  action,
  children,
  className,
  onRetry,
  quiet = false,
  retryLabel = "Try again",
  retrying = false,
  title,
  tone = "error",
  ...props
}: {
  /** Instead of Try again, for a notice whose next step is something else. */
  action?: React.ReactNode;
  /** The sentence: what failed, in the person's terms, and one next step. */
  children?: React.ReactNode;
  className?: string;
  /** The query's `refetch`. Draws Try again. */
  onRetry?: () => void;
  /** No card of its own: a tonal inset, for inside a card or a dialog. */
  quiet?: boolean;
  retryLabel?: string;
  /** The retry is in flight. */
  retrying?: boolean;
  title?: string;
  tone?: Tone;
} & Omit<React.ComponentProps<"div">, "children" | "className" | "title">) {
  const NoticeIcon = NOTICE_ICON[tone];
  return (
    <div
      className={cn(
        quiet ? "liquid-inset rounded-[var(--radius-lg)]" : CRISP_CARD_SURFACE,
        "liquid-fade-in flex items-start gap-3 p-2 pl-3.5 text-sm max-sm:flex-wrap",
        className,
      )}
      data-slot="inline-notice"
      data-tone={tone}
      role={tone === "error" ? "alert" : tone === "success" ? "status" : "note"}
      {...props}
    >
      <NoticeIcon
        aria-hidden="true"
        className={cn("mt-2 size-4 shrink-0", NOTICE_ICON_COLOR[tone])}
        stroke={1.75}
      />
      {/* On a phone the sentence takes the whole line and the action wraps under it, so a button
          beside it never squeezes the words into a column three words wide. */}
      <div className="min-w-0 flex-1 py-1.5 leading-relaxed max-sm:basis-[calc(100%-1.75rem)]">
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
      {action ? (
        <div className="flex shrink-0 items-center gap-2 max-sm:mb-1 max-sm:ml-7">
          {action}
        </div>
      ) : onRetry ? (
        <Button
          aria-busy={retrying || undefined}
          className="shrink-0 max-sm:mb-1 max-sm:ml-7"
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
      ) : null}
    </div>
  );
}

/**
 * A form's or a dialog's one-line error, under the field or above the buttons. Not a card: it sits
 * inside one. The icon carries the tone so the sentence is not told by colour alone.
 */
export function FieldError({
  children,
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      className={cn(
        "liquid-fade-in flex items-start gap-1.5 text-pretty text-destructive text-sm",
        className,
      )}
      role="alert"
      {...props}
    >
      <IconAlertTriangle
        aria-hidden="true"
        className="mt-0.5 size-3.5 shrink-0"
        stroke={1.75}
      />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

export type PillTone = "success" | "danger" | "warning" | "neutral" | "accent";

const PILL_TONE: Record<PillTone, string> = {
  success:
    "bg-[color-mix(in_oklab,var(--success)_14%,transparent)] text-[color-mix(in_oklab,var(--success)_82%,var(--foreground))]",
  danger:
    "bg-[color-mix(in_oklab,var(--destructive)_12%,transparent)] text-[color-mix(in_oklab,var(--destructive)_85%,var(--foreground))]",
  warning:
    "bg-[color-mix(in_oklab,var(--warning)_16%,transparent)] text-[color-mix(in_oklab,var(--warning)_70%,var(--foreground))]",
  neutral:
    "bg-[color-mix(in_oklab,var(--foreground)_6%,transparent)] text-muted-foreground",
  accent:
    "bg-[color-mix(in_oklab,var(--ring)_16%,transparent)] text-[color-mix(in_oklab,var(--ring)_60%,var(--foreground))]",
};

const PILL_DOT: Record<PillTone, string> = {
  success: "bg-success",
  danger: "bg-destructive",
  warning: "bg-warning",
  neutral: "bg-muted-foreground/60",
  accent: "bg-ring",
};

/** The text colour a status takes when it is words in a sentence and not a pill. Tokens only. */
export const TONE_TEXT: Record<PillTone, string> = {
  success: "text-[color-mix(in_oklch,var(--success)_82%,var(--foreground))]",
  danger: "text-destructive",
  warning: "text-[color-mix(in_oklch,var(--warning)_70%,var(--foreground))]",
  neutral: "text-muted-foreground",
  accent: "text-[color-mix(in_oklch,var(--ring)_60%,var(--foreground))]",
};

/** A short status in a capsule: "Connected", "Paused", "Schedule". Tokens only. */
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

/** A status dot on its own, for beside a word that already says the state. */
export function StatusDot({
  className,
  tone = "neutral",
}: {
  className?: string;
  tone?: PillTone;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-1.5 shrink-0 rounded-full",
        PILL_DOT[tone],
        className,
      )}
    />
  );
}

/**
 * The one primary action of a view: `PrimaryButton` (CSS glass on `--primary`) at the 32px size the
 * page headers use. It used to wrap the kit's canvas `GlassButton`; anything pressed is CSS glass
 * now, so this only keeps the old name and size for the screens that still import it from here.
 * New code imports `PrimaryButton` from `@/components/liquid`.
 */
export function PrimaryAction({
  className,
  size = "sm",
  ...props
}: PrimaryButtonProps) {
  return (
    <PrimaryButton
      className={cn("shrink-0 font-medium", className)}
      size={size}
      {...props}
    />
  );
}

/**
 * Wraps a shimmer layout: reserves its box at once and fades the bars in after 150ms, so a read
 * that answers straight away shows nothing and nothing moves when the content arrives. A thin
 * alias of `ShimmerGroup`.
 */
export function DelayedShimmer({
  children,
  className,
  label,
  role = "status",
}: {
  children: React.ReactNode;
  className?: string;
  /** What is loading, read once: "Loading your connections". */
  label: string;
  /**
   * `status` unless the page announces its own news in a `status` (a landing notice, a saved
   * line): then the shimmer is a `progressbar`, so the one live region stays the page's.
   */
  role?: "status" | "progressbar";
}) {
  return (
    <ShimmerGroup className={className} label={label} role={role}>
      {children}
    </ShimmerGroup>
  );
}

/**
 * A card or tile that is pressed as a whole: the liquid card with a hairline, a fill on hover, a
 * squeeze on press and the shared focus ring. No lift, and no fill of its own over the card's.
 * On an `Item`, pass it as `className` with no `variant`.
 */
export const PRESSABLE_CARD = cn(
  CRISP_CARD_SURFACE,
  "liquid-press liquid-focus transition-colors duration-fast ease-out hover:bg-surface-hover active:bg-surface-pressed",
);

export interface RowAction {
  /** The button's words, and the menu item's. */
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Tinted as something that ends or removes. */
  destructive?: boolean;
  /** Drawn after the words: an arrow for an action that leaves OpenBot. */
  trailing?: React.ReactNode;
  /** `outline` unless told otherwise. A destructive action is always `destructive`. */
  variant?: "outline" | "secondary" | "ghost";
}

/**
 * A row's actions as buttons, for 640px and wider. Its other half is `RowActionsMenu`, which holds
 * the same actions under one "…" on a phone. A single action is a button at every width.
 */
export function RowActionButtons({
  actions,
  className,
}: {
  actions: readonly RowAction[];
  className?: string;
}) {
  if (actions.length === 0) return null;
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2",
        actions.length > 1 && "max-sm:hidden",
        className,
      )}
      data-slot="row-action-buttons"
    >
      {actions.map((action) => (
        <Button
          disabled={action.disabled}
          key={action.label}
          onClick={action.onSelect}
          size="sm"
          type="button"
          variant={
            action.destructive ? "destructive" : (action.variant ?? "outline")
          }
        >
          {action.label}
          {action.trailing}
        </Button>
      ))}
    </div>
  );
}

/**
 * The same actions under one "…" button, shown below 640px only, where a row of buttons would wrap
 * into a pile. Draws nothing for fewer than two actions: one action stays a button.
 */
export function RowActionsMenu({
  actions,
  className,
  label = "More actions",
}: {
  actions: readonly RowAction[];
  className?: string;
  /** The "…" button's accessible name. */
  label?: string;
}) {
  if (actions.length < 2) return null;
  return (
    <div className={cn("sm:hidden", className)} data-slot="row-actions-menu">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={label}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <IconDots />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-auto min-w-44">
          <DropdownMenuGroup>
            {actions.map((action) => (
              <DropdownMenuItem
                disabled={action.disabled}
                key={action.label}
                onClick={action.onSelect}
                variant={action.destructive ? "destructive" : "default"}
              >
                {action.label}
                {action.trailing}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/**
 * The classes of the row at the head of an app's own page: its 44px mark, a title, a sentence at
 * body size that is never clamped, and the state or the one press at the row's end.
 *
 * From 640px the sentence sits under the title, beside the mark. On a phone the mark, the title
 * and the state share the first line and the sentence takes the full width under them, so it is
 * never squeezed into a column between the mark and a button. Put each on the matching `Item` part;
 * `footer` is for an `ItemFooter` of buttons, which stays last.
 */
export const HEAD_ROW = {
  item: "gap-x-3.5 gap-y-2.5",
  content: "min-w-0 max-sm:contents",
  title: "max-sm:w-auto max-sm:flex-1 max-sm:self-center",
  sentence:
    "line-clamp-none text-pretty text-sm leading-relaxed max-sm:order-last max-sm:basis-full",
  actions: "self-start max-sm:self-center",
  footer: "max-sm:order-last",
} as const;
