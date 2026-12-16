import {
  type Icon,
  IconAlertTriangle,
  IconCircleCheck,
  IconInfoCircle,
  IconRefresh,
} from "@tabler/icons-react";
import type * as React from "react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { GlassButton, type GlassButtonProps } from "@/components/liquid-glass";
import { Button } from "@/components/ui/button";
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
        quiet
          ? "liquid-inset rounded-[var(--radius-lg)]"
          : "liquid-card rounded-card",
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
      {action ? (
        <div className="flex shrink-0 items-center gap-2 max-sm:ml-7">
          {action}
        </div>
      ) : onRetry ? (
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

function watchRootClass(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributeFilter: ["class"],
    attributes: true,
  });
  return () => observer.disconnect();
}

/**
 * Light or dark, read from `class="dark"` on `<html>`, which is what the kit itself reads. Not
 * `useGlassTheme`: that needs `ThemeProvider` above it and throws without one, and a shared part is
 * also drawn where there is none (a list rendered on its own, as its tests render it).
 */
function useRootTheme(): "light" | "dark" {
  return useSyncExternalStore(
    watchRootClass,
    () =>
      document.documentElement.classList.contains("dark") ? "dark" : "light",
    () => "light",
  );
}

/**
 * The one primary action of a view, in tinted glass on `--primary`: a page header's New button, a
 * form's Save. One per view; everything beside it is a plain button.
 *
 * `asChild` puts the glass on a router `<Link>`. Keyed on the theme so the canvas redraws when it
 * switches.
 */
export function PrimaryAction({
  className,
  size = "sm",
  ...props
}: GlassButtonProps) {
  const theme = useRootTheme();
  return (
    <GlassButton
      className={cn(
        "shrink-0 bg-primary font-medium text-primary-foreground",
        className,
      )}
      key={theme}
      material="tinted"
      size={size}
      {...props}
    />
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

/**
 * Wraps a shimmer layout: reserves its box at once and fades the bars in after 150ms, so a read
 * that answers straight away shows nothing and nothing moves when the content arrives.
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
  const shown = useDelayed();
  const bars = (
    <div
      aria-hidden="true"
      className={cn(
        "transition-opacity duration-fast ease-out",
        shown ? "opacity-100" : "opacity-0",
      )}
    >
      {children}
    </div>
  );
  return role === "progressbar" ? (
    <div
      aria-busy="true"
      aria-label={label}
      className={className}
      role="progressbar"
    >
      {bars}
    </div>
  ) : (
    <div
      aria-busy="true"
      aria-label={label}
      className={className}
      role="status"
    >
      {bars}
    </div>
  );
}
