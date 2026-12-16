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

/** Tabs with the kit's travelling glass lens, an optional count after each label. 40px (`md`) unless told otherwise. */
export function SegmentedTabs<T extends string>({
  options,
  value,
  onValueChange,
  "aria-label": ariaLabel,
  size = "md",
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
              <span className="text-xs tabular-nums opacity-60">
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
      // Tokens only, so the track and the lens follow the theme and every skin. Important, because
      // the kit writes its own track fill on the same element.
      highlightClassName="bg-(--glass-card-fill) shadow-glass-1"
      className={cn("bg-inset!", className)}
    />
  );
}
