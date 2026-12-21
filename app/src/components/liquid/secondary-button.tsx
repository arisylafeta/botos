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
  md: "h-9 gap-1.5 px-4 text-sm [&_svg:not([class*='size-'])]:size-4",
  lg: "h-12 gap-2 px-6 text-[15px] [&_svg:not([class*='size-'])]:size-[18px]",
  xl: "h-16 gap-2.5 px-8 text-lg [&_svg:not([class*='size-'])]:size-5",
};

export interface SecondaryGlassButtonProps extends ComponentProps<"button"> {
  size?: GlassButtonSize;
  icon?: ReactNode;
  iconPosition?: "start" | "end";
  tone?: "default" | "danger";
  asChild?: boolean;
  /** Retained for caller compatibility; rendered with lightweight CSS frosted glass. */
  pull?: boolean;
  tint?: number;
  tempo?: GlassTempo;
}

/**
 * Shared neutral frosted glass pill button:
 * subtle translucent macOS glass surface with crisp hairline edge and top specular highlight.
 */
export function SecondaryGlassButton({
  children,
  className,
  icon,
  iconPosition = "start",
  size = "md",
  tone = "default",
  asChild = false,
  type = "button",
  pull: _pull,
  tint: _tint,
  tempo: _tempo,
  ...rest
}: SecondaryGlassButtonProps) {
  const classes = cn(
    "liquid-btn-glass liquid-press inline-flex shrink-0 cursor-pointer select-none items-center justify-center whitespace-nowrap rounded-full font-medium text-foreground outline-none disabled:text-muted-foreground aria-disabled:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:cursor-not-allowed aria-disabled:pointer-events-none [&_svg]:shrink-0",
    SIZES[size],
    tone === "danger" && "text-destructive!",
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
