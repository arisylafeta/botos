/*
 * Pins the order of the cascade layers before anything is drawn.
 *
 * The liquid glass kit hoists its stylesheet to the top of <head> the first time one of its
 * components mounts (`<style href precedence>`), and that sheet opens with `@layer components`.
 * A layer's rank is where its name first appears in the document, so from then on `components`
 * ranked below Tailwind's `base`: Preflight's `border: 0 solid` and its transparent background on
 * inputs beat `.liquid-field`, `.liquid-card` and `.glass-pane`, and a field on a page with glass
 * on it lost its fill and hairline (onboarding's name field was invisible).
 *
 * A statement that names the layers in Tailwind's own order, as the first node in <head>, settles
 * it. It carries `data-precedence` so React counts it among the hoisted sheets and puts the kit's
 * after it rather than before.
 *
 * This belongs in `app/index.html` (asked of area A in docs/liquid-ui/STATUS.md). Until it is
 * there it runs from here: `components/states` is loaded with the router, before the first render.
 */
const MARK = "openbot-layer-order";

if (
  typeof document !== "undefined" &&
  !document.head.querySelector(`style[data-href="${MARK}"]`)
) {
  const style = document.createElement("style");
  style.setAttribute("data-href", MARK);
  style.setAttribute("data-precedence", MARK);
  style.textContent =
    "@layer properties, theme, base, components, utilities;";
  document.head.insertBefore(style, document.head.firstChild);
}

export {};
