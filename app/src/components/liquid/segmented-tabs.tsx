import type { ReactNode } from "react";
import { GlassTabs } from "@/components/liquid-glass";
import { useGlassTheme } from "@/hooks/use-glass-theme";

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

/**
 * Shared segmented control backed by real WebGL2 `GlassTabs` (refractive travelling glass lens),
 * keyed on `useGlassTheme()` so dark/light switches redraw cleanly.
 */
export function SegmentedTabs<T extends string>({
  options,
  value,
  onValueChange,
  "aria-label": ariaLabel,
  size = "sm",
  className,
}: SegmentedTabsProps<T>) {
  const glassTheme = useGlassTheme();
  return (
    <GlassTabs
      aria-label={ariaLabel}
      className={className}
      key={glassTheme}
      onValueChange={onValueChange}
      options={options.map((option) => ({
        value: option.value,
        icon: option.icon,
        "aria-label": option["aria-label"],
        label:
          option.count === undefined ? (
            option.label
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <span>{option.label}</span>
              <span className="text-[11px] opacity-65 tabular-nums">
                {option.count}
              </span>
            </span>
          ),
      }))}
      size={size}
      value={value}
    />
  );
}
