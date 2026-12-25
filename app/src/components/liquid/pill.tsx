import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export type PillTone =
  | "neutral"
  | "accent"
  | "success"
  | "warning"
  | "danger"
  | "solid";

export interface PillProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: PillTone;
  /** A 6px dot before the words, in the tone's colour: a status rather than a count. */
  dot?: boolean;
  /** Subtle live pulse ring on the dot (ignored when `dot` is false or reduced motion is on). */
  pulse?: boolean;
  children?: ReactNode;
}

const TONE: Record<PillTone, string> = {
  neutral: "",
  accent:
    "border-[color-mix(in_oklab,var(--ring)_24%,var(--border))] bg-[color-mix(in_oklab,var(--ring)_12%,var(--card))] text-[color-mix(in_oklab,var(--ring)_72%,var(--foreground))]",
  // Light: the status colours are too bright to read at 12px on their own tint (measured 4.2:1
  // and 2.9:1), so the words take some of the foreground. Dark holds 7:1 and above as it is.
  success:
    "border-[color-mix(in_oklab,var(--success)_24%,transparent)] bg-success/12 text-[color-mix(in_oklab,var(--success)_72%,var(--foreground))] dark:text-success",
  warning:
    "border-[color-mix(in_oklab,var(--warning)_26%,transparent)] bg-warning/12 text-[color-mix(in_oklab,var(--warning)_58%,var(--foreground))] dark:text-warning",
  danger:
    "border-[color-mix(in_oklab,var(--destructive)_24%,transparent)] bg-destructive/10 text-destructive",
  solid: "border-transparent bg-primary text-primary-foreground shadow-none",
};

/**
 * A small capsule for a count or a one-word status: "3", "Draft", "On", "Needs you".
 *
 * Plain markup on the tokens. The kit's `GlassBadge` is for one decorative word ("New"); anything
 * that carries information is this.
 */
export function Pill({
  tone = "neutral",
  dot = false,
  pulse = false,
  className,
  children,
  ...rest
}: PillProps) {
  return (
    <span
      className={cn(
        "liquid-pill inline-flex h-5 min-w-5 shrink-0 items-center justify-center gap-1.5 rounded-full px-1.5 font-medium text-xs tabular-nums leading-none",
        dot && "pr-2",
        TONE[tone],
        className,
      )}
      data-slot="pill"
      data-tone={tone}
      {...rest}
    >
      {dot ? (
        pulse ? (
          <span
            aria-hidden="true"
            className="relative inline-flex size-1.5 shrink-0"
          >
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-current opacity-60 motion-reduce:animate-none" />
            <span className="relative inline-flex size-1.5 rounded-full bg-current" />
          </span>
        ) : (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-current"
          />
        )
      ) : null}
      {children}
    </span>
  );
}
