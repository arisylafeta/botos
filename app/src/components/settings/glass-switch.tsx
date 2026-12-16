import { useMemo } from "react";
import { Switch as KitSwitch } from "@/components/liquid-glass/controls/Switch";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";

/**
 * A token's colour as the browser computes it, for a canvas, which cannot read a CSS variable.
 * Asked of a throwaway element so `color-mix()` and a skin's override both resolve.
 */
function resolveColour(value: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  const probe = document.createElement("span");
  probe.style.color = value;
  probe.style.display = "none";
  document.body.append(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour || undefined;
}

/** The app's one accent (`--ring`) as a literal colour for a kit canvas control, per theme. */
export function useGlassAccent(): string | undefined {
  const theme = useGlassTheme();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the token's value changes with the theme.
  return useMemo(() => resolveColour("var(--ring)"), [theme]);
}

export interface GlassSwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** What the switch turns on, for a screen reader. The words beside it on screen, as a rule. */
  "aria-label": string;
  disabled?: boolean;
  /** 28px tall in a row; `sm` (22px) where the row is tight. */
  size?: "sm" | "md";
  className?: string;
}

/**
 * The kit's liquid glass switch for a settings row: the knob swells into a lens as it crosses,
 * can be dragged or flicked, and the track fills with the app's one accent.
 *
 * The kit's control takes no `aria-label` and only a literal colour, so this wraps it in a
 * `<label>` that carries the name, and hands it `--ring` as the browser computed it. Keyed on the
 * theme, since a canvas reads its colours when it mounts.
 *
 * Asked of area A as the app-wide `ui/switch` (docs/liquid-ui/STATUS.md); until then it lives
 * with the settings screens that use it.
 */
export function GlassSwitch({
  checked,
  onCheckedChange,
  "aria-label": ariaLabel,
  disabled = false,
  size = "md",
  className,
}: GlassSwitchProps) {
  const theme = useGlassTheme();
  const accent = useGlassAccent();
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the kit's switch inside is the control; the label gives it its name.
    <label
      className={cn("inline-flex shrink-0 items-center", className)}
      data-slot="glass-switch"
    >
      <span className="sr-only">{ariaLabel}</span>
      <KitSwitch
        checked={checked}
        color={accent}
        disabled={disabled}
        key={theme}
        label=""
        onChange={onCheckedChange}
        size={size}
        theme={theme}
      />
    </label>
  );
}
