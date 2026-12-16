import { useTheme } from "@/components/theme-provider";

export type GlassTheme = "light" | "dark";

/**
 * OpenBot's light or dark mode, in the words the liquid-glass kit takes (`theme="dark"`).
 *
 * The kit reads `class="dark"` on `<html>` by itself, but a canvas-drawn control only reads it
 * when it mounts. A wrapper keys the control on this value, so a theme switch redraws it.
 */
export function useGlassTheme(): GlassTheme {
  return useTheme().dark ? "dark" : "light";
}
