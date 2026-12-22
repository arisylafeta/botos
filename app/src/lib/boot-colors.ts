/**
 * The skin's canvas and rail colors, cached for `index.html`'s boot script.
 *
 * `#boot-shell` paints before the app's CSS (and so before any skin stylesheet) has arrived. The
 * boot script reads this cache and paints the shell in the skin's own colors, so a skin never
 * flashes the neutral fallback first. Each entry names the light/dark and skin it was read under,
 * and the boot script uses it only when both match: a dark cache never paints a light shell.
 *
 * Refreshed once the app's CSS is in, and again whenever the skin or light/dark changes.
 */
import { DEFAULT_SKIN } from "@/skins/types";
import { waitForAppCss } from "./boot-shell";

export const BOOT_COLORS_STORAGE_KEY = "supabots.boot-colors.v1";

/** What `index.html` reads. `skin` is the skin id as `data-skin` names it, the default included. */
export type BootColors = {
  bg: string;
  rail: string;
  line: string;
  dark: boolean;
  skin: string;
};

let scheduled = false;

/** Reads the drawn colors off `<html>` as they are right now; `null` when the CSS isn't there. */
export function readBootColors(root: HTMLElement): BootColors | null {
  const style = getComputedStyle(root);
  const bg = style.getPropertyValue("--background").trim();
  const rail = style.getPropertyValue("--sidebar").trim();
  if (!bg || !rail) return null;
  return {
    bg,
    rail,
    line: style.getPropertyValue("--border").trim(),
    dark: root.classList.contains("dark"),
    skin: root.dataset.skin || DEFAULT_SKIN,
  };
}

/**
 * Caches the current skin's colors for the next boot, once the app's CSS has loaded and the change
 * that asked for it has been drawn. Calls within the same frame share one read. No-op outside a
 * browser.
 */
export function cacheBootColors(): void {
  if (
    scheduled ||
    typeof document === "undefined" ||
    typeof window === "undefined"
  )
    return;
  scheduled = true;
  waitForAppCss(() => {
    window.requestAnimationFrame(() => {
      scheduled = false;
      const colors = readBootColors(document.documentElement);
      if (!colors) return;
      try {
        window.localStorage.setItem(
          BOOT_COLORS_STORAGE_KEY,
          JSON.stringify(colors),
        );
      } catch {}
    });
  });
}
