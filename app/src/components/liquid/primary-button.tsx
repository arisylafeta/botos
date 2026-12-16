import { createElement, isValidElement, type ReactElement } from "react";
import type { GlassButtonProps } from "@/components/liquid-glass";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type PrimaryButtonProps = Omit<GlassButtonProps, "material">;

const SIZE = {
  sm: "h-8 gap-1.5 px-4 text-[13px] [&_svg:not([class*='size-'])]:size-3.5",
  md: "h-10 gap-2 px-5 text-sm [&_svg:not([class*='size-'])]:size-4",
  lg: "h-12 gap-2 rounded-full px-6 text-[15px] [&_svg:not([class*='size-'])]:size-[18px]",
  xl: "h-16 gap-2.5 rounded-full px-8 text-lg [&_svg:not([class*='size-'])]:size-5",
} as const;

/**
 * The `asChild` element with no `children` prop at all. The button draws the icon and the label
 * itself and Base UI merges the render element's own props last, so a `children: undefined` left on
 * it would win and the button would come out empty.
 */
function withoutChildren(child: ReactElement<{ children?: React.ReactNode }>) {
  const { children: _children, ...props } = child.props;
  return createElement(child.type, { ...props, key: child.key });
}

/**
 * The one primary action of a view: tinted glass in `--primary`, a step larger than `Button`.
 *
 * CSS glass (`.liquid-button-primary`): lit top edge, sheen, a shadow in its own colour, a squeeze
 * on press. It first wrapped the kit's canvas `GlassButton`; one of those on a page cost every
 * dialog, menu and keystroke on that page long tasks on the software renderer, and the QA rule is
 * that anything pressed is CSS glass. The props are the kit button's, so call sites did not change:
 * `asChild` around a router `<Link>` for an action that navigates, `icon`, `size`.
 */
export function PrimaryButton({
  asChild,
  children,
  className,
  icon,
  iconPosition = "start",
  size = "md",
  // The kit's own knobs: nothing to tune on CSS glass.
  tint: _tint,
  pull: _pull,
  tempo: _tempo,
  ...rest
}: PrimaryButtonProps) {
  const child =
    asChild && isValidElement(children)
      ? (children as ReactElement<{ children?: React.ReactNode }>)
      : null;
  const content = child ? child.props.children : children;
  return (
    <Button
      className={cn(SIZE[size ?? "md"], className)}
      data-slot="primary-button"
      render={child ? withoutChildren(child) : undefined}
      // The kit button's native props are a button's own; only its glass knobs were dropped.
      {...(rest as React.ComponentProps<typeof Button>)}
    >
      {iconPosition === "start" ? icon : null}
      {content}
      {iconPosition === "end" ? icon : null}
    </Button>
  );
}
