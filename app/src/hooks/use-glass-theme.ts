import { useSyncExternalStore } from "react";
import { useOptionalTheme } from "@/components/theme-provider";

export type GlassTheme = "light" | "dark";

/** `class="dark"` on `<html>`, watched, for the places that draw glass with no `ThemeProvider` above. */
function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => observer.disconnect();
}

const documentIsDark = () =>
  document.documentElement.classList.contains("dark");

/**
 * OpenBot's light or dark mode, in the words the liquid-glass kit takes (`theme="dark"`).
 *
 * The kit reads `class="dark"` on `<html>` by itself, but a canvas-drawn control only reads it
 * when it mounts. A wrapper keys the control on this value, so a theme switch redraws it.
 *
 * It works with no `ThemeProvider` above it too (sign in, a system state drawn above the
 * providers, a component test): there it follows the class on `<html>`, which is what the provider
 * writes anyway.
 */
export function useGlassTheme(): GlassTheme {
  const theme = useOptionalTheme();
  const documentDark = useSyncExternalStore(
    subscribe,
    documentIsDark,
    () => false,
  );
  return (theme ? theme.dark : documentDark) ? "dark" : "light";
}
