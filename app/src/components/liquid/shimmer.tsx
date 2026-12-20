import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { cn } from "@/lib/utils";

function toCssSize(value: number | string): string {
  return typeof value === "number" ? `${value}px` : value;
}

export interface ShimmerBarProps {
  w?: number | string;
  h?: number | string;
  round?: boolean;
  radius?: number | string;
  className?: string;
  style?: CSSProperties;
}

/** One glass loading bar: light runs across it (`.glass-shimmer-bar` in styles/liquid.css). */
export function ShimmerBar({
  w,
  h = 12,
  round = false,
  radius,
  className,
  style,
}: ShimmerBarProps) {
  const widthStyle: CSSProperties | undefined =
    w !== undefined && w !== "" ? { width: toCssSize(w) } : undefined;
  const radiusStyle: CSSProperties | undefined =
    !round && radius !== undefined
      ? { borderRadius: toCssSize(radius) }
      : undefined;

  return (
    <span
      aria-hidden="true"
      className={cn(
        "glass-shimmer-bar block shrink-0",
        w === undefined && "w-full",
        round
          ? "rounded-full"
          : radius === undefined
            ? "rounded-[6px]"
            : undefined,
        className,
      )}
      style={{
        height: toCssSize(h),
        ...widthStyle,
        ...radiusStyle,
        ...style,
      }}
    />
  );
}

export interface ShimmerTextProps {
  w?: number | string;
  lineHeight?: number | string;
  h?: number | string;
  className?: string;
}

/** A shimmer bar sized to stand in for one line of text. */
export function ShimmerText({
  w = "60%",
  lineHeight = 20,
  h = 12,
  className,
}: ShimmerTextProps) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex max-w-full items-center align-middle",
        className,
      )}
      style={{ width: toCssSize(w), height: toCssSize(lineHeight) }}
    >
      <ShimmerBar w="100%" h={h} />
    </span>
  );
}

export interface LoadingProps {
  label?: string;
  children: ReactNode;
  className?: string;
  /** Wait this many ms before showing children so fast cached loads never flash skeletons. */
  delayMs?: number;
}

/** Wraps a shimmer layout so assistive technology hears one "Loading" in place of the bars. */
export function Loading({
  label = "Loading",
  children,
  className,
  delayMs = 0,
}: LoadingProps) {
  const [visible, setVisible] = useState(delayMs <= 0);

  useEffect(() => {
    if (delayMs <= 0) {
      setVisible(true);
      return;
    }
    setVisible(false);
    const timer = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs]);

  return (
    <div
      role="status"
      aria-busy="true"
      className={cn(delayMs > 0 && visible && "liquid-fade-in", className)}
    >
      <span className="sr-only">{label}</span>
      {visible ? children : null}
    </div>
  );
}
