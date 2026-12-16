import {
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";

export interface SegmentedTabOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  icon?: ReactNode;
  "aria-label"?: string;
}

export interface SegmentedTabsProps<T extends string> {
  options: readonly SegmentedTabOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  "aria-label": string;
  size?: "sm" | "md" | "lg";
  className?: string;
}

const HEIGHT = { sm: "h-8", md: "h-10", lg: "h-12" } as const;
const ITEM = {
  sm: "px-3 text-[13px]",
  md: "px-4 text-sm",
  lg: "px-5 text-[15px]",
} as const;

/**
 * A choice among two to five sibling views, with a lens of glass that travels to the chosen one.
 *
 * CSS glass, not the kit's canvas `GlassTabs` it first wrapped. Measured on the kit's (software
 * renderer, by three areas): 15–30fps while the lens moved, long tasks up to 2s, unselected labels
 * at 3.9:1 in light, and in dark a lens that hid its own label until it settled. This one is a
 * capsule moved with `transform` on the compositor: 60fps, labels at 4.9:1 and above in both
 * themes, the label always over the lens. Same props, same roles (a radio group).
 *
 * Sizes, one family for the whole app (heights match `Button`/`GlassIconButton`):
 * - `sm`, 32px, 13px labels: a top bar or a drawer header, beside other 32px controls.
 * - `md`, 40px, 14px labels (the default): in a page, above the list it filters.
 * - `lg`, 48px, 15px labels: only beside other 48px controls (a hero).
 * Measured with motion on (lab, frames every ~30ms of a slowed switch, 2026-12-16): the label is
 * never under the lens's edge in a way that hides it; lowest label contrast 6.2:1 light, 7.1:1 dark.
 *
 * Arrow keys move the choice; Tab enters and leaves the group.
 */
export function SegmentedTabs<T extends string>({
  options,
  value,
  onValueChange,
  "aria-label": ariaLabel,
  size = "md",
  className,
}: SegmentedTabsProps<T>) {
  const group = useRef<HTMLDivElement>(null);
  const [lens, setLens] = useState<{ left: number; width: number } | null>(
    null,
  );

  // Where the chosen option is, measured after layout and again whenever the group resizes
  // (a count changes, the font loads, the window narrows).
  // biome-ignore lint/correctness/useExhaustiveDependencies: options and value move the lens.
  useLayoutEffect(() => {
    const element = group.current;
    if (!element) return;
    const measure = () => {
      const chosen = element.querySelector<HTMLElement>(
        '[aria-checked="true"]',
      );
      setLens(
        chosen ? { left: chosen.offsetLeft, width: chosen.offsetWidth } : null,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [options, value]);

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    event.preventDefault();
    const at = options.findIndex((option) => option.value === value);
    const next = options[(at + step + options.length) % options.length];
    if (!next) return;
    onValueChange(next.value);
    group.current
      ?.querySelector<HTMLElement>(`[data-value="${CSS.escape(next.value)}"]`)
      ?.focus();
  };

  return (
    <div
      aria-label={ariaLabel}
      className={cn(
        "liquid-track relative isolate inline-flex max-w-full shrink-0 items-center rounded-full p-0.5",
        HEIGHT[size],
        className,
      )}
      data-slot="segmented-tabs"
      onKeyDown={move}
      ref={group}
      role="radiogroup"
    >
      {/* The lens. Behind the labels, so a label is never dimmed or hidden by it. */}
      {lens ? (
        <span
          aria-hidden="true"
          className="liquid-tabs-lens liquid-tabs-lens-x absolute inset-y-0.5 left-0 -z-10 rounded-full"
          style={{
            width: lens.width,
            transform: `translateX(${lens.left}px)`,
          }}
        />
      ) : null}
      {options.map((option) => {
        const chosen = option.value === value;
        const hasCount = option.count !== undefined && option.count > 0;
        return (
          // biome-ignore lint/a11y/useSemanticElements: a radio drawn as a button, as the kit's was.
          <button
            aria-checked={chosen}
            aria-label={
              option["aria-label"] ??
              (hasCount ? `${option.label} (${option.count})` : undefined)
            }
            className={cn(
              "inline-flex h-full min-w-0 shrink items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-medium outline-none transition-[color,scale] duration-fast ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.97] motion-reduce:scale-100! [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0",
              ITEM[size],
              chosen
                ? "text-foreground"
                : "text-[color-mix(in_oklab,var(--muted-foreground)_82%,var(--foreground))] hover:text-foreground",
            )}
            data-value={option.value}
            key={option.value}
            onClick={() => onValueChange(option.value)}
            role="radio"
            tabIndex={chosen ? 0 : -1}
            type="button"
          >
            {option.icon}
            <span className="truncate">{option.label}</span>
            {hasCount ? (
              <span className="text-xs tabular-nums">
                {option.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
