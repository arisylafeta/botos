import {
  IconAlertTriangle,
  IconInfoCircle,
  IconRefresh,
} from "@tabler/icons-react";
import type * as React from "react";
import { GlassButton, type GlassButtonProps } from "@/components/liquid-glass";
import { Button } from "@/components/ui/button";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";
import "./liquid-parts.css";

/**
 * The building blocks Admin and the shared management pages draw their own surfaces with: the
 * things `PageShell`, `PageRows` and `Item` do not cover. One notice, one status pill, one stat
 * tile, one primary action, one form bar, so thirty screens do not grow thirty of each.
 *
 * The class names are in one place so a surface can move to the foundation's own class
 * (`.liquid-card`, `.liquid-inset`) by changing a string here.
 */
export const surface = {
  /** An L3 card: translucent, hairline, top highlight, no blur. */
  card: "mg-card",
  /** A group inside a card. */
  inset: "mg-inset",
  /** A card that is itself a link or a button. */
  pressable: "mg-pressable",
  /** A row inside a card with its own rounded hover fill. */
  row: "mg-row",
  /** A hairline between rows that stops 12px short of both edges. */
  divider: "mg-divider",
  /** The shared focus ring, for an element that is not a `ui/` primitive. */
  focus: "mg-focus",
  /** Content arriving after a shimmer. */
  fadeIn: "mg-fade-in",
} as const;

type Tone = "error" | "warning" | "info";

const NOTICE_ICON: Record<Tone, React.ComponentType<{ className?: string }>> = {
  error: IconAlertTriangle,
  warning: IconAlertTriangle,
  info: IconInfoCircle,
};

const NOTICE_ICON_COLOR: Record<Tone, string> = {
  error: "text-destructive",
  warning:
    "text-[var(--warning,color-mix(in_oklch,var(--destructive)_55%,orange))]",
  info: "text-muted-foreground",
};

/**
 * Something the page has to say in place: a list that could not be read, a feature that is not set
 * up, a caution beside a form. One sentence, an icon, and at most one way forward.
 *
 * A failed read passes `onRetry` (the query's `refetch`), so "Reload the page" is never the only
 * way out. An error is announced (`role="alert"`); the other tones are not.
 */
export function InlineNotice({
  action,
  children,
  className,
  onRetry,
  retrying = false,
  title,
  tone = "error",
}: {
  /** One control of the notice's own: a link to a setup guide, a button. */
  action?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  onRetry?: () => void;
  retrying?: boolean;
  title?: string;
  tone?: Tone;
}) {
  const Icon = NOTICE_ICON[tone];
  return (
    <div
      className={cn(
        surface.card,
        "flex flex-row items-start gap-3 p-4 text-sm",
        className,
      )}
      data-slot="inline-notice"
      data-tone={tone}
      role={tone === "error" ? "alert" : undefined}
    >
      <Icon
        aria-hidden="true"
        className={cn("mt-0.5 size-4 shrink-0", NOTICE_ICON_COLOR[tone])}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {title ? <p className="font-medium leading-snug">{title}</p> : null}
        {children ? (
          <div
            className={cn(
              "text-pretty leading-relaxed",
              title ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {children}
          </div>
        ) : null}
      </div>
      {action}
      {onRetry ? (
        <Button
          aria-busy={retrying}
          className="shrink-0"
          disabled={retrying}
          onClick={onRetry}
          size="sm"
          variant="secondary"
        >
          <IconRefresh className={retrying ? "animate-spin" : undefined} />
          Try again
        </Button>
      ) : null}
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
    "bg-[color-mix(in_oklch,var(--warning,color-mix(in_oklch,var(--destructive)_55%,orange))_16%,transparent)] text-[color-mix(in_oklch,var(--warning,color-mix(in_oklch,var(--destructive)_55%,orange))_70%,var(--foreground))]",
  neutral:
    "bg-[color-mix(in_oklch,var(--foreground)_6%,transparent)] text-muted-foreground",
  accent:
    "bg-[color-mix(in_oklch,var(--ring)_16%,transparent)] text-[color-mix(in_oklch,var(--ring)_60%,var(--foreground))]",
};

const PILL_DOT: Record<PillTone, string> = {
  success: "bg-success",
  danger: "bg-destructive",
  warning:
    "bg-[var(--warning,color-mix(in_oklch,var(--destructive)_55%,orange))]",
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
export function PrimaryAction({
  className,
  size = "sm",
  ...props
}: GlassButtonProps) {
  const theme = useGlassTheme();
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
      <div className="mg-action-bar flex flex-row flex-wrap items-center justify-end gap-2 p-2 pl-4">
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
