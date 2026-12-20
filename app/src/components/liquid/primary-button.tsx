import {
  Children,
  type ComponentProps,
  cloneElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";

type GlassButtonSize = "sm" | "md" | "lg" | "xl";
/** Accepted for caller compatibility; CSS glass has no tempo. */
type GlassTempo = "default" | "quick";

const SIZES: Record<GlassButtonSize, string> = {
  sm: "h-8 gap-1.5 px-4 text-[13px] [&_svg:not([class*='size-'])]:size-3.5",
  md: "h-10 gap-2 px-5 text-sm [&_svg:not([class*='size-'])]:size-4",
  lg: "h-12 gap-2 px-6 text-[15px] [&_svg:not([class*='size-'])]:size-[18px]",
  xl: "h-16 gap-2.5 px-8 text-lg [&_svg:not([class*='size-'])]:size-5",
};

export interface PrimaryButtonProps extends ComponentProps<"button"> {
  size?: GlassButtonSize;
  icon?: ReactNode;
  iconPosition?: "start" | "end";
  asChild?: boolean;
  /** Retained for caller compatibility; rendered with lightweight CSS tinted glass. */
  pull?: boolean;
  tint?: number;
  tempo?: GlassTempo;
}

/**
 * The primary action of a view: lightweight tinted frosted glass in `--primary`.
 * Supports `asChild` around a router `<Link>`, `icon`, and `size`.
 */
export function PrimaryButton({
  children,
  className,
  icon,
  iconPosition = "start",
  size = "md",
  asChild = false,
  type = "button",
  pull: _pull,
  tint: _tint,
  tempo: _tempo,
  ...rest
}: PrimaryButtonProps) {
  const classes = cn(
    "liquid-btn-glass-primary liquid-press inline-flex shrink-0 cursor-pointer select-none items-center justify-center whitespace-nowrap rounded-full font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:shrink-0",
    SIZES[size],
    className,
  );

  const renderContent = (label: ReactNode) => (
    <>
      {icon && iconPosition === "start" ? icon : null}
      {label}
      {icon && iconPosition === "end" ? icon : null}
    </>
  );

  if (asChild) {
    const child = Children.only(children) as ReactElement<{
      className?: string;
      children?: ReactNode;
    }>;
    return cloneElement(
      child,
      {
        ...rest,
        className: cn(classes, child.props.className),
      } as Record<string, unknown>,
      renderContent(child.props.children),
    );
  }

  return (
    <button className={classes} type={type} {...rest}>
      {renderContent(children)}
    </button>
  );
}
