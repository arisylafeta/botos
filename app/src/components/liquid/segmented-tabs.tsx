import { motion, useReducedMotion } from "motion/react";
import { type KeyboardEvent, type ReactNode, useId, useRef } from "react";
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
  /**
   * Share the track evenly: every segment takes an equal slice and tighter side padding, so a
   * full-width bar on a phone (`Providers | Chat | Voice | Image`) never squeezes its last label
   * against the edge. Implied by a `w-full` / `max-sm:w-full` in `className`, at the widths it covers.
   */
  fullWidth?: boolean;
}

/** An Apple segmented control's glide: fast, settles without overshooting the segment. */
const PILL_SPRING = {
  type: "spring",
  stiffness: 500,
  damping: 36,
  mass: 0.72,
} as const;

const SIZES = {
  sm: "h-7 gap-1.5 px-3 text-[12.5px] [&_svg:not([class*='size-'])]:size-3.5",
  md: "h-8 gap-1.5 px-3.5 text-[13px] [&_svg:not([class*='size-'])]:size-4",
  lg: "h-10 gap-2 px-4 text-sm [&_svg:not([class*='size-'])]:size-4",
} as const;

/**
 * Pure frosted macOS segmented control: a hairline track with a white pill that springs between
 * segments (`layoutId`, scoped per instance). Radio-group semantics with roving focus — arrows,
 * Home and End move and select, like a native segmented control. Reduced motion snaps the pill.
 */
export function SegmentedTabs<T extends string>({
  options,
  value,
  onValueChange,
  "aria-label": ariaLabel,
  size = "sm",
  className,
  fullWidth,
}: SegmentedTabsProps<T>) {
  const groupId = useId();
  const reduceMotion = useReducedMotion();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const focusableIndex = selectedIndex === -1 ? 0 : selectedIndex;
  /*
   * Equal segments wherever the track is full width: always with `fullWidth`, else only below
   * `sm` when the caller asked for `max-sm:w-full`.
   */
  const evenly =
    fullWidth || /(^|\s)w-full(\s|$)/.test(className ?? "")
      ? "flex-1 basis-0 px-2"
      : /(^|\s)max-sm:w-full(\s|$)/.test(className ?? "")
        ? "max-sm:flex-1 max-sm:basis-0 max-sm:px-2"
        : null;

  const select = (index: number) => {
    const option = options[index];
    if (!option) return;
    buttons.current[index]?.focus();
    if (option.value !== value) onValueChange(option.value);
  };

  const onKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    const last = options.length - 1;
    const next = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowDown: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      ArrowUp: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(next);
  };

  return (
    <div
      aria-label={ariaLabel}
      className={cn(
        "inline-flex max-w-full items-center rounded-full border border-foreground/[0.08] bg-foreground/[0.05] p-0.5 dark:bg-white/[0.05]",
        className,
      )}
      data-slot="segmented-tabs"
      role="radiogroup"
    >
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          // biome-ignore lint/a11y/useSemanticElements: a segmented control drawn as buttons with roving focus, as ARIA radio groups allow.
          <button
            aria-checked={active}
            aria-label={option["aria-label"]}
            className={cn(
              "relative isolate inline-flex min-w-0 flex-auto cursor-pointer select-none items-center justify-center whitespace-nowrap rounded-full font-medium outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) [&_svg]:shrink-0",
              active
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground",
              SIZES[size],
              evenly,
            )}
            data-state={active ? "active" : "inactive"}
            key={option.value}
            onClick={() => select(index)}
            onKeyDown={(event) => onKeyDown(event, index)}
            ref={(node) => {
              buttons.current[index] = node;
            }}
            role="radio"
            tabIndex={index === focusableIndex ? 0 : -1}
            type="button"
          >
            {active ? (
              <motion.span
                aria-hidden
                className="-z-10 absolute inset-0 rounded-full bg-background/95 shadow-[0_1px_3px_rgb(0_0_0/0.10),inset_0_1px_0_rgb(255_255_255/0.8)] dark:bg-white/[0.14] dark:shadow-[0_1px_3px_rgb(0_0_0/0.30),inset_0_1px_0_rgb(255_255_255/0.16)]"
                layoutId={`${groupId}-pill`}
                transition={reduceMotion ? { duration: 0 } : PILL_SPRING}
              />
            ) : null}
            {option.icon}
            <span className="truncate">{option.label}</span>
            {option.count === undefined ? null : (
              <span className="text-[11px] tabular-nums opacity-65">
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
