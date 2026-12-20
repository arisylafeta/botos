import {
  Children,
  type ComponentProps,
  cloneElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";

/** Accepted for caller compatibility; CSS glass has one material. */
type GlassMaterial = "clear" | "tinted";
type GlassTempo = "default" | "quick";

export interface GlassIconButtonProps
  extends Omit<ComponentProps<"button">, "children"> {
  icon?: ReactNode;
  children?: ReactNode;
  "aria-label": string;
  size?: "sm" | "md";
  /** `primary` fills with the accent (send/call); `danger` reddens on hover. */
  tone?: "default" | "primary" | "danger";
  asChild?: boolean;
  /** Retained for caller compatibility; rendered with lightweight CSS frosted glass. */
  material?: GlassMaterial;
  pull?: boolean;
  tint?: number;
  tempo?: GlassTempo;
}

/**
 * Shared round macOS frosted glass icon button primitive:
 * 32px (`sm`) or 40px (`md`), lightweight translucent CSS glass with subtle top highlight.
 */
export function GlassIconButton({
  icon,
  children,
  size = "sm",
  tone = "default",
  className,
  asChild = false,
  type = "button",
  material: _material,
  pull: _pull,
  tint: _tint,
  tempo: _tempo,
  ...rest
}: GlassIconButtonProps) {
  const sizing = size === "md" ? "size-10" : "size-8";
  const classes = cn(
    "liquid-press inline-flex shrink-0 cursor-pointer select-none items-center justify-center rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    sizing,
    tone === "primary"
      ? "liquid-btn-glass-primary"
      : "liquid-btn-glass text-muted-foreground hover:text-foreground",
    tone === "danger" && "hover:text-destructive",
    className,
  );

  if (asChild) {
    const child = Children.only(children) as ReactElement<{
      className?: string;
      children?: ReactNode;
    }>;
    return cloneElement(child, {
      ...rest,
      className: cn(classes, child.props.className),
    } as Record<string, unknown>);
  }

  return (
    <button className={classes} type={type} {...rest}>
      {icon}
      {children}
    </button>
  );
}
