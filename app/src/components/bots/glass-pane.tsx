import type * as React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  GlassDialogContent,
  type GlassDialogContentProps,
} from "@/components/liquid-glass/glass-dialog";
import { cn } from "@/lib/utils";

/*
 * Where the last press or keyboard activation happened, so a pane opened from code (a row, a
 * menu item) can still grow out of the thing that opened it. One passive listener for the app.
 */
let lastPress: { x: number; y: number; at: number } | null = null;
if (typeof document !== "undefined") {
  document.addEventListener(
    "pointerdown",
    (event) => {
      lastPress = { x: event.clientX, y: event.clientY, at: Date.now() };
    },
    { capture: true, passive: true },
  );
}

/**
 * For the pane's confirming answer (`<GlassDialogClose variant="solid" className={PANE_SOLID}>`):
 * the app's own primary instead of the kit's blue, as the foundation's `useConfirm` does. White on
 * the kit's blue measures 3.2:1 to 3.5:1 at 15px; `--primary` clears AA in both themes.
 */
export const PANE_SOLID =
  "bg-primary! text-primary-foreground! hover:bg-primary/85!";

/** How recent a press must be to count as what opened the pane. */
const PRESS_WINDOW_MS = 1200;

/** The centre of whatever opened a pane mounting now: the last press, else the focused control. */
function openerPoint(): { x: number; y: number } | null {
  if (lastPress && Date.now() - lastPress.at < PRESS_WINDOW_MS) {
    return { x: lastPress.x, y: lastPress.y };
  }
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) {
    const box = active.getBoundingClientRect();
    if (box.width > 0) {
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    }
  }
  return null;
}

/**
 * The area's glass pane: the kit's dialog pane, tuned for a page of rows and small text.
 *
 * - The page behind goes properly dark and soft (a 44% dim over a blurred layer), and the pane
 *   itself frosts hard, so nothing behind it can be read through it.
 * - It grows out of what opened it: the pane's scale starts smaller, about the point of the press
 *   (or the focused control, from the keyboard), on the kit's own spring.
 *
 * Everything else is the kit's: layout, buttons, motion, reduced motion (no scale at all).
 * Use it wherever the area draws `GlassDialogContent`.
 */
export function GlassPane({
  children,
  className,
  style,
  ...props
}: GlassDialogContentProps & { style?: React.CSSProperties }) {
  return (
    <GlassDialogContent
      blur={22}
      className={cn(
        // From further back than the kit's 0.92, so the direction it comes from can be seen.
        "motion-safe:data-[starting-style]:scale-[0.72]!",
        className,
      )}
      dim={0.44}
      tint={0.84}
      {...props}
      style={style}
    >
      <PaneOpening />
      {children}
    </GlassDialogContent>
  );
}

/**
 * Lives inside the pane, so it exists exactly while the pane does. Sets the pane's transform
 * origin to its opener and lays a blurred layer over the page (under the kit's dim), which fades
 * with the pane.
 */
function PaneOpening() {
  const marker = useRef<HTMLSpanElement>(null);
  const [leaving, setLeaving] = useState(false);
  const [shown, setShown] = useState(false);

  useLayoutEffect(() => {
    const pane = marker.current?.closest<HTMLElement>("[data-glass-host]");
    if (!pane) return;
    const from = openerPoint();
    if (from) {
      // The pane is centred in the window, so its middle is the window's.
      const dx = Math.round(from.x - window.innerWidth / 2);
      const dy = Math.round(from.y - window.innerHeight / 2);
      pane.style.transformOrigin = `calc(50% + ${dx}px) calc(50% + ${dy}px)`;
    }
    // The pane carries `data-ending-style` while it leaves: the blur leaves with it.
    const observer = new MutationObserver(() =>
      setLeaving(pane.hasAttribute("data-ending-style")),
    );
    observer.observe(pane, {
      attributes: true,
      attributeFilter: ["data-ending-style"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <>
      <span aria-hidden className="hidden" ref={marker} />
      {createPortal(
        <div
          aria-hidden
          className={cn(
            "pointer-events-none fixed inset-0 z-40 backdrop-blur-[6px] transition-opacity ease-out",
            shown && !leaving
              ? "opacity-100 duration-base"
              : "opacity-0 duration-exit",
          )}
          // The glass pictures the page as it is, not this layer.
          data-glass-skip=""
        />,
        document.body,
      )}
    </>
  );
}
