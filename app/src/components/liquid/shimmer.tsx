import {
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
  useEffect,
  useState,
} from "react";
import { cn } from "@/lib/utils";

/*
 * The one shimmer engine. Every placeholder in the app is a `Shimmer` bar (`.glass-shimmer-bar` in
 * liquid.css: a calm tonal fill plus a GPU-composited highlight sweep that stops for reduced motion
 * and the Appearance "Shimmer: off" setting), grouped under one `ShimmerGroup` that announces
 * "Loading" once and reserves the layout's exact geometry from the first frame.
 */

function toCssSize(value: number | string): string {
  return typeof value === "number" ? `${value}px` : value;
}

export interface ShimmerProps extends Omit<ComponentProps<"span">, "children"> {
  w?: number | string;
  /** Bar height (12px default). `null` leaves the height to `className` (`h-4`, `size-8`). */
  h?: number | string | null;
  round?: boolean;
  radius?: number | string;
}

/** A placeholder bar. Decoration only: the surrounding `ShimmerGroup` is what is announced. */
export function Shimmer({
  w,
  h = 12,
  round = false,
  radius,
  className,
  style,
  ...rest
}: ShimmerProps) {
  const widthStyle: CSSProperties | undefined =
    w !== undefined && w !== "" ? { width: toCssSize(w) } : undefined;
  const radiusStyle: CSSProperties | undefined =
    !round && radius !== undefined
      ? { borderRadius: toCssSize(radius) }
      : undefined;

  return (
    <span
      aria-hidden="true"
      data-slot="shimmer"
      {...rest}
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
        ...(h === null ? undefined : { height: toCssSize(h) }),
        ...widthStyle,
        ...radiusStyle,
        ...style,
      }}
    />
  );
}

/** @deprecated Use `Shimmer`. Kept so existing imports keep working. */
export const ShimmerBar = Shimmer;
export type ShimmerBarProps = ShimmerProps;

export interface ShimmerTextProps {
  w?: number | string;
  lineHeight?: number | string;
  h?: number | string;
  className?: string;
}

/** A shimmer bar sized to stand in for one line of text (the line box is reserved, the bar centred). */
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
      <Shimmer h={h} w="100%" />
    </span>
  );
}

export interface ShimmerGroupProps {
  /** What is loading, read once: "Loading your Bots". Falls back to "Loading" if empty. */
  label?: string;
  children: ReactNode;
  className?: string;
  /**
   * Fade the bars in after this many ms so fast cached loads never flash a skeleton. The children
   * are always rendered from the first frame (only invisible), so the box is reserved and nothing
   * collapses or jumps when they fade in. `0` shows them at once.
   */
  delayMs?: number;
  /**
   * `status` unless the page announces its own news in a `status`: then the group is a
   * `progressbar`, so the page's one live region stays its own.
   */
  role?: "status" | "progressbar";
  style?: CSSProperties;
}

/** True once `ms` have passed (immediately for `ms <= 0`). */
function useDelayedVisible(ms: number): boolean {
  const [visible, setVisible] = useState(ms <= 0);
  useEffect(() => {
    if (ms <= 0) {
      setVisible(true);
      return;
    }
    setVisible(false);
    const timer = window.setTimeout(() => setVisible(true), ms);
    return () => window.clearTimeout(timer);
  }, [ms]);
  return visible;
}

/**
 * Wraps a shimmer layout: one `role="status"` with `aria-busy` and a single spoken label, every bar
 * hidden from assistive technology (each `Shimmer` is `aria-hidden`), and the layout reserved at once and faded in after `delayMs`.
 */
export function ShimmerGroup({
  label,
  children,
  className,
  delayMs = 150,
  role = "status",
  style,
}: ShimmerGroupProps) {
  const visible = useDelayedVisible(delayMs);
  const name = label?.trim() ? label : "Loading";
  return (
    <div
      // Named for `getByRole`/landmark lists (status takes no name from content), and spoken once
      // through the sr-only text below when it is a live `status`.
      {...{ "aria-label": name }}
      aria-busy="true"
      className={cn(
        // The opacity is on the group itself so a caller's layout classes still reach the children.
        delayMs > 0 && "transition-opacity duration-200 ease-out",
        visible ? "opacity-100" : "opacity-0",
        className,
      )}
      data-slot="shimmer-group"
      role={role}
      style={style}
    >
      {role === "status" ? <span className="sr-only">{name}</span> : null}
      {children}
    </div>
  );
}

/** @deprecated Use `ShimmerGroup`. Kept so existing imports keep working (no delay by default). */
export function Loading({
  delayMs = 0,
  ...props
}: Omit<ShimmerGroupProps, "delayMs"> & { delayMs?: number }) {
  return <ShimmerGroup delayMs={delayMs} {...props} />;
}
export type LoadingProps = ShimmerGroupProps;
