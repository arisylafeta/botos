import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => observer.disconnect();
}

/**
 * "light" or "dark", read from `<html class="dark">` itself, to key a canvas-drawn glass control on
 * so a theme switch redraws it.
 *
 * `useGlassTheme` gives the same answer but needs the `ThemeProvider` above it. The screens in this
 * area also draw where there is none: a system state above the providers, Sign in before the app
 * has mounted them, a component under test. The class is what the kit reads anyway.
 */
export function useThemeKey(): "light" | "dark" {
  return useSyncExternalStore(
    subscribe,
    () =>
      document.documentElement.classList.contains("dark") ? "dark" : "light",
    () => "light",
  );
}
