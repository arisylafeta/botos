import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface SurfacePaneProps extends HTMLAttributes<HTMLElement> {
  as?: "main" | "div" | "section";
  children?: ReactNode;
}

/** A frosted glass pane (`.glass-pane` in styles/liquid.css): blurred, translucent, a top highlight. */
export function SurfacePane({
  as: Tag = "div",
  className,
  children,
  ...rest
}: SurfacePaneProps) {
  return (
    <Tag className={cn("glass-pane", className)} {...rest}>
      {children}
    </Tag>
  );
}
