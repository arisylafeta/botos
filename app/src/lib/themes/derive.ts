import { contrastRatio, luminance, mixHex, parseHex } from "./color";
import type { ThemeTokenSet } from "./schema";

/*
 * The visual builder asks for three colours per mode (canvas, sidebar, accent) and derives the
 * rest here, nudging text and button colours until each clears WCAG AA (4.5:1) on its surface.
 */

export type BuilderBase = { canvas: string; sidebar: string; accent: string };

const AA = 4.5;
const WHITE = "#ffffff";
const BLACK = "#000000";

/** Push `ink` towards `toward` in small steps until it reads at 4.5:1 on every surface. */
function ensureContrast(ink: string, surfaces: string[], toward: string) {
  let out = ink;
  for (let i = 0; i < 24; i++) {
    if (surfaces.every((s) => contrastRatio(out, s) >= AA)) return out;
    out = mixHex(out, toward, 0.12);
  }
  return toward;
}

/**
 * Move a surface away from its ink until the pure ink reads at 7:1 on it, which leaves room for a
 * softened foreground and a muted tone to still clear 4.5:1. Mid-greys are the case this catches.
 */
function settleSurface(surface: string, ink: string) {
  const away = ink === WHITE ? BLACK : WHITE;
  let out = surface;
  for (let i = 0; i < 24 && contrastRatio(ink, out) < 7; i++) {
    out = mixHex(out, away, 0.1);
  }
  return out;
}

export function deriveTokenSet(
  base: BuilderBase,
  mode: "light" | "dark",
): ThemeTokenSet {
  const pickedCanvas = parseHex(base.canvas) ? base.canvas : "#101013";
  const accent = parseHex(base.accent) ? base.accent : "#3291ff";
  // Ink follows the canvas a person picked, not the slot's name: a pale "dark" canvas still
  // needs dark text. The mode only picks the fallback when the canvas sits right in the middle.
  const lum = luminance(parseHex(pickedCanvas) ?? [16, 16, 19]);
  const dark = Math.abs(lum - 0.18) < 0.02 ? mode === "dark" : lum < 0.18;
  const ink = dark ? WHITE : BLACK;
  const canvas = settleSurface(pickedCanvas, ink);
  const sidebar = settleSurface(
    parseHex(base.sidebar) ? base.sidebar : pickedCanvas,
    ink,
  );

  const card = mixHex(canvas, ink, dark ? 0.05 : 0.035);
  const sidebarAccent = mixHex(sidebar, ink, dark ? 0.08 : 0.06);
  const surfaces = [canvas, sidebar, card];
  const foreground = ensureContrast(
    mixHex(canvas, ink, dark ? 0.92 : 0.9),
    surfaces,
    ink,
  );
  const mutedForeground = ensureContrast(
    mixHex(canvas, ink, dark ? 0.58 : 0.55),
    surfaces,
    ink,
  );

  // The button label is whichever of near-white or near-black reads best on the accent; if
  // neither clears AA, the accent itself moves away from the label until it does.
  const onLight = mixHex(accent, BLACK, 0.88);
  const label =
    contrastRatio(WHITE, accent) >= contrastRatio(onLight, accent)
      ? WHITE
      : onLight;
  const primary = ensureContrast(
    accent,
    [label],
    label === WHITE ? BLACK : WHITE,
  );

  return {
    background: canvas,
    sidebar,
    card,
    foreground,
    mutedForeground,
    primary,
    primaryForeground: label,
    ring: accent,
    border: dark ? "rgb(255 255 255 / 8%)" : "rgb(0 0 0 / 8%)",
    sidebarAccent,
  };
}

/** Read a builder's three colours back out of a token set (for editing an existing pack). */
export function baseFromTokens(tokens: ThemeTokenSet): BuilderBase {
  const pick = (value: string, fallback: string) =>
    parseHex(value) ? value : fallback;
  return {
    canvas: pick(tokens.background, "#101013"),
    sidebar: pick(tokens.sidebar, pick(tokens.background, "#101013")),
    accent: pick(tokens.ring, pick(tokens.primary, "#3291ff")),
  };
}
