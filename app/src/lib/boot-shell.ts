/**
 * The instant shell `index.html` draws before any script arrives (`#boot-shell`), taken away once
 * React has drawn a real screen in its place.
 *
 * Called from a layout effect, so the real screen is already in the DOM when the frame starts to
 * fade: the person sees the frame dissolve into the app, never a blank page between the two.
 * Idempotent, and a no-op outside a browser.
 */
import { useLayoutEffect } from "react";

const FADE_MS = 160;

let dismissing = false;

export function dismissBootShell(): void {
  if (dismissing || typeof document === "undefined") return;
  dismissing = true;
  const root = document.documentElement;
  const shell = document.getElementById("boot-shell");
  // Only a shell that is showing fades. `data-boot-shell="done"` hides it at once, so it is set
  // after the fade, not before.
  if (!shell || root.dataset.bootShell !== "app") {
    root.dataset.bootShell = "done";
    removeBootShell();
    return;
  }
  shell.style.opacity = "0";
  window.setTimeout(() => {
    root.dataset.bootShell = "done";
    removeBootShell();
  }, FADE_MS);
}

function removeBootShell(): void {
  document.getElementById("boot-shell")?.remove();
  document.getElementById("boot-shell-style")?.remove();
  const root = document.documentElement;
  root.style.removeProperty("--boot-sidebar-width");
  delete root.dataset.bootRoute;
  delete root.dataset.bootSidebar;
}

/** {@link dismissBootShell} once this screen is in the DOM, before the browser paints it. */
export function useDismissBootShell(): void {
  useLayoutEffect(dismissBootShell, []);
}
