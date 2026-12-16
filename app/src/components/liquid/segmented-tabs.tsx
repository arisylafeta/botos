import { type ReactNode, useMemo } from "react";
import { type GlassTabOption, GlassTabs } from "@/components/liquid-glass";
import { useGlassTheme } from "@/hooks/use-glass-theme";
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

/** Tabs with the kit's travelling glass lens, an optional count after each label. */
export function SegmentedTabs<T extends string>({
  options,
  value,
  onValueChange,
  "aria-label": ariaLabel,
  size = "sm",
  className,
}: SegmentedTabsProps<T>) {
  const theme = useGlassTheme();

  const mappedOptions = useMemo<readonly GlassTabOption<T>[]>(
    () =>
      options.map((option) => {
        const hasCount = option.count !== undefined && option.count > 0;
        return {
          value: option.value,
          icon: option.icon,
          "aria-label":
            option["aria-label"] ??
            (hasCount ? `${option.label} (${option.count})` : undefined),
          label: hasCount ? (
            <span className="inline-flex items-center gap-1.5">
              <span>{option.label}</span>
              <span className="text-[11px] tabular-nums opacity-60">
                {option.count}
              </span>
            </span>
          ) : (
            option.label
          ),
        };
      }),
    [options],
  );

  return (
    <GlassTabs<T>
      key={theme}
      size={size}
      aria-label={ariaLabel}
      value={value}
      onValueChange={onValueChange}
      options={mappedOptions}
      highlightClassName="bg-white/90 shadow-[0_1px_3px_rgba(15,23,42,0.12)] dark:bg-white/15 dark:shadow-none"
      className={cn("bg-black/[0.06] dark:bg-white/[0.08]", className)}
    />
  );
}
