/**
 * The light that follows the pointer over glass (`.liquid-sheen` in liquid.css).
 *
 * One passive listener on the document for the whole app, instead of one per card: it finds the
 * sheen surface under the pointer and writes where the pointer is on it into two custom
 * properties, at most once a frame. A touch has no hover, so touches are ignored.
 */
let installed = false;

export function installSheen() {
  if (installed || typeof document === "undefined") return;
  installed = true;

  let frame = 0;
  let target: HTMLElement | null = null;
  let x = 0;
  let y = 0;

  const write = () => {
    frame = 0;
    if (!target) return;
    const box = target.getBoundingClientRect();
    target.style.setProperty("--sheen-x", `${Math.round(x - box.left)}px`);
    target.style.setProperty("--sheen-y", `${Math.round(y - box.top)}px`);
  };

  document.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType === "touch") return;
      const under = event.target;
      if (!(under instanceof Element)) return;
      const surface = under.closest<HTMLElement>(
        ".liquid-sheen, a.liquid-card, button.liquid-card",
      );
      if (!surface) {
        target = null;
        return;
      }
      target = surface;
      x = event.clientX;
      y = event.clientY;
      if (!frame) frame = requestAnimationFrame(write);
    },
    { passive: true },
  );
}
