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
const CSS_READY_FALLBACK_MS = 2000;

let dismissing = false;

/** Runs `then` once the app's non-blocking stylesheets have loaded (or after a 2s fallback). */
export function waitForAppCss(then: () => void): void {
  const pending = Array.from(
    document.querySelectorAll<HTMLLinkElement>("link[data-app-css]"),
  ).filter((link) => link.media !== "all" && link.dataset.loaded !== "1");
  if (pending.length === 0) {
    then();
    return;
  }
  let finished = false;
  let remaining = pending.length;
  const finish = () => {
    if (finished) return;
    finished = true;
    window.clearTimeout(fallback);
    then();
  };
  const fallback = window.setTimeout(finish, CSS_READY_FALLBACK_MS);
  const onDone = () => {
    remaining -= 1;
    if (remaining <= 0) finish();
  };
  for (const link of pending) {
    link.addEventListener("load", onDone, { once: true });
    link.addEventListener("error", onDone, { once: true });
  }
}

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
  waitForAppCss(() => {
    shell.style.opacity = "0";
    window.setTimeout(() => {
      root.dataset.bootShell = "done";
      removeBootShell();
    }, FADE_MS);
  });
}

function removeBootShell(): void {
  document.getElementById("boot-shell")?.remove();
  document.getElementById("boot-shell-style")?.remove();
  const root = document.documentElement;
  root.style.removeProperty("--boot-sidebar-width");
  root.style.removeProperty("--boot-canvas");
  root.style.removeProperty("--boot-rail");
  delete root.dataset.bootRoute;
  delete root.dataset.bootPage;
  delete root.dataset.bootSidebar;
  delete root.dataset.bootRail;
  delete root.dataset.bootWidth;
}

/** {@link dismissBootShell} once this screen is in the DOM, before the browser paints it. */
export function useDismissBootShell(): void {
  useLayoutEffect(dismissBootShell, []);
}
