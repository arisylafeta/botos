import { useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import {
  type AnyBackdropScene,
  BACKDROPS,
  useBackdrop,
} from "@/lib/settings/backdrop";
import {
  MOTION_SCALE,
  useActiveThemePack,
  useCalmChatBackdrop,
  useMotionLevel,
} from "@/lib/themes/store";
import "./ambient-backdrop.css";

/** True when `pathname` is a chat conversation where a heavy wallpaper would compete with reading. */
export function isChatRoute(pathname: string): boolean {
  return (
    pathname.startsWith("/channel/") ||
    pathname === "/channel" ||
    pathname === "/bot" ||
    pathname.startsWith("/bot/") ||
    pathname.startsWith("/group/") ||
    pathname === "/group"
  );
}

/**
 * True on every non-Home route (chat conversations, Settings, Capabilities, and admin screens)
 * where bright landscape snow or highlights behind text need a subtle readability scrim to
 * preserve WCAG AA >= 4.5:1 contrast. Only Home (`/board`, `/`) stays 100% unmasked.
 */
export function isProseScrimRoute(pathname: string): boolean {
  const normalized =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.slice(0, -1)
      : pathname;
  return normalized !== "" && normalized !== "/" && normalized !== "/board";
}

/**
 * The ambient backdrop behind the content panel, under the glass. Mount it as the first child of an
 * `isolate` `SidebarInset`; it sits at z-index -1, so every page paints over it without knowing.
 *
 * An active theme pack picks the engine, its intensity and speed; with none active, the legacy
 * backdrop pick still applies. Motion "Off" or an engine of "none" renders nothing: no element, no
 * animation frame, no observer.
 *
 * When `calmChatBackdrop` is enabled (opt-in; defaults to `false`), chat conversation routes
 * (`/channel/`, `/bot`, `/group/`) omit the wallpaper altogether for distraction-free reading while
 * Home `/board` and other pages keep the full scenic backdrop.
 */
export function AmbientBackdrop() {
  const router = useRouter({ warn: false });
  if (!router) {
    return (
      <AmbientBackdropContent
        pathname={typeof window !== "undefined" ? window.location.pathname : ""}
      />
    );
  }
  return <RouterAmbientBackdrop />;
}

function RouterAmbientBackdrop() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  return <AmbientBackdropContent pathname={pathname} />;
}

function AmbientBackdropContent({ pathname }: { pathname: string }) {
  const legacy = useBackdrop();
  const pack = useActiveThemePack();
  const motion = useMotionLevel();
  const calmChatBackdrop = useCalmChatBackdrop();
  if (motion === "off") return null;
  if (calmChatBackdrop && isChatRoute(pathname)) return null;
  const scene: AnyBackdropScene = pack
    ? pack.backdrop.engine
    : BACKDROPS[legacy].backdrop;
  if (scene === "none") return null;
  const config: EngineConfig = {
    strength: (pack?.backdrop.intensity ?? 0.4) * MOTION_SCALE[motion],
    speed: pack?.backdrop.speed ?? 1,
    secondaryDark: pack?.backdrop.accentHex,
    secondaryLight: pack?.backdrop.accentHexLight ?? pack?.backdrop.accentHex,
  };
  // Re-read the palette whenever the pack's colours change, even if the engine stays the same.
  const paletteKey = pack ? JSON.stringify(pack.tokens) : legacy;
  const proseScrim = isProseScrimRoute(pathname);
  return (
    <div
      aria-hidden
      className="ambient-backdrop"
      data-backdrop={scene}
      data-prose-scrim={proseScrim ? "true" : undefined}
    >
      <BackdropCanvas
        config={config}
        key={scene}
        kind={scene}
        paletteKey={paletteKey}
      />
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Canvas engine
 * ---------------------------------------------------------------------------------------------- */

type Rgb = readonly [number, number, number];

type EngineConfig = {
  /** `intensity × motion scale`; the engines are tuned to look right at `BASE_STRENGTH`. */
  strength: number;
  /** Time multiplier; 1 is each scene's nominal pace. */
  speed: number;
  secondaryDark?: string;
  secondaryLight?: string;
};

type Palette = {
  dark: boolean;
  /** The theme's most colourful accent: `--primary`, or `--ring` when primary is neutral. */
  accent: Rgb;
  /** A second hue for dual-hue engines; the pack's `accentHex`, else a muted cousin of accent. */
  secondary: Rgb;
  muted: Rgb;
  /** The canvas colour, for engines that shade a surface up from it (Ferrofluid's steel). */
  bg: Rgb;
  /** Alpha multiplier: 1 at the default strength, clamped so text always wins. */
  gain: number;
};

type Scene = {
  resize(width: number, height: number): void;
  /** `t` in seconds, `dt` in seconds since the previous drawn frame. */
  draw(ctx: CanvasRenderingContext2D, t: number, dt: number, p: Palette): void;
};

const MAX_DPR = 1.5;
const FRAME_MS = 1000 / 30;
/**
 * The strength every engine's alphas were tuned at (a 0.4 pack × the original 0.65 motion scale).
 * A fixed number on purpose: tying it to `MOTION_SCALE.subtle` would cancel out any change to that
 * level, since gain is `strength / BASE_STRENGTH`.
 */
const BASE_STRENGTH = 0.26;
const MAX_GAIN = 3.2;
const MONO =
  'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

function createScene(kind: Exclude<AnyBackdropScene, "none">): Scene {
  switch (kind) {
    case "alpine-dither":
      return alpineDitherScene();
    case "sunset-peak":
      return sunsetPeakScene();
    case "amethyst-ridge":
      return amethystRidgeScene();
    case "koi-ascii":
      return koiAsciiScene();
    case "ocean-dither":
      return oceanDitherScene();
    case "ios-frost":
      return iosFrostScene();
    case "pixel-ridge":
      return pixelRidgeScene();
    case "ascii-wave":
      return waveScene();
    case "ascii-rain":
      return rainScene();
    case "dither":
      return ditherScene();
    case "faulty-terminal":
      return terminalScene();
    case "dark-veil":
      return veilScene();
    case "ferrofluid":
      return ferrofluidScene();
    case "gradient-ascii":
      return gradientAsciiScene();
    case "tokyo-leds":
      return tokyoLedsScene();
  }
}

function BackdropCanvas({
  kind,
  config,
  paletteKey,
}: {
  kind: Exclude<AnyBackdropScene, "none">;
  config: EngineConfig;
  paletteKey: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const configRef = useRef(config);
  configRef.current = config;
  const refreshRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const scene = createScene(kind);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let palette = readPalette(configRef.current);
    let width = 0;
    let height = 0;
    let raf = 0;
    let last = 0;
    let elapsed = 0;

    const frame = (now: number) => {
      raf = 0;
      const dt = last ? Math.min((now - last) / 1000, 0.25) : 0;
      if (last && now - last < FRAME_MS) {
        schedule();
        return;
      }
      last = now;
      const scaled = dt * configRef.current.speed;
      elapsed += scaled;
      paint(scaled);
      schedule();
    };

    const paint = (dt: number) => {
      if (!width || !height) return;
      // Strength can change without a remount (motion level, intensity), so it is read per frame.
      palette.gain = gainOf(configRef.current);
      ctx.clearRect(0, 0, width, height);
      scene.draw(ctx, elapsed, dt, palette);
    };

    const schedule = () => {
      if (raf || document.hidden || reduced.matches) return;
      raf = requestAnimationFrame(frame);
    };

    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
    };

    /** Reduced motion: one settled, pretty frame and nothing after it. */
    const paintStill = () => {
      elapsed = 6;
      paint(0);
    };

    const refresh = () => {
      if (reduced.matches) {
        stop();
        paintStill();
      } else {
        schedule();
      }
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      scene.resize(width, height);
      if (reduced.matches) paintStill();
      else paint(0);
    };

    const rereadPalette = () => {
      palette = readPalette(configRef.current);
      if (reduced.matches) paintStill();
    };
    refreshRef.current = rereadPalette;

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);

    // Skin or light/dark changed: re-read the tokens so the engine follows the theme.
    const themeObserver = new MutationObserver(rereadPalette);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-skin", "style"],
    });

    const onVisibility = () => {
      if (document.hidden) stop();
      else schedule();
    };
    document.addEventListener("visibilitychange", onVisibility);
    reduced.addEventListener("change", refresh);

    resize();
    refresh();

    return () => {
      stop();
      refreshRef.current = null;
      resizeObserver.disconnect();
      themeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      reduced.removeEventListener("change", refresh);
    };
  }, [kind]);

  // A different pack on the same engine (or an edited one) swaps colours without a remount.
  useEffect(() => {
    if (paletteKey) refreshRef.current?.();
  }, [paletteKey]);

  return <canvas ref={ref} />;
}

function gainOf(config: EngineConfig) {
  return Math.min(MAX_GAIN, Math.max(0, config.strength / BASE_STRENGTH));
}

/* ------------------------------------------------------------------------------------------------
 * Theme colours
 * ---------------------------------------------------------------------------------------------- */

let probeCtx: CanvasRenderingContext2D | null | undefined;

/** Resolve any CSS colour (hex, rgb, oklch, color-mix…) to sRGB bytes via a 1×1 canvas. */
function toRgb(color: string, fallback: Rgb): Rgb {
  if (probeCtx === undefined) {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    probeCtx = c.getContext("2d", { willReadFrequently: true });
  }
  if (!probeCtx || !color) return fallback;
  probeCtx.clearRect(0, 0, 1, 1);
  probeCtx.fillStyle = "#000";
  probeCtx.fillStyle = color;
  probeCtx.fillRect(0, 0, 1, 1);
  const [r, g, b] = probeCtx.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

function chroma([r, g, b]: Rgb) {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

function readPalette(config: EngineConfig): Palette {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const dark = root.classList.contains("dark");
  const primary = toRgb(token("--primary"), [50, 145, 255]);
  const ring = toRgb(token("--ring"), [50, 145, 255]);
  const muted = toRgb(token("--muted-foreground"), [120, 120, 130]);
  const bg = toRgb(
    token("--background"),
    dark ? [16, 16, 19] : [255, 255, 255],
  );
  const accent = chroma(primary) >= 48 ? primary : ring;
  const second = dark ? config.secondaryDark : config.secondaryLight;
  return {
    dark,
    accent,
    secondary: second ? toRgb(second, accent) : mix(accent, muted, 0.55),
    muted,
    bg,
    gain: gainOf(config),
  };
}

function rgba([r, g, b]: Rgb, a: number) {
  return `rgba(${r},${g},${b},${a})`;
}

function hex([r, g, b]: Rgb) {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

/** Small integer hash (xorshift-multiply), so neighbouring cells don't fall into a visible cycle. */
function hash(n: number) {
  let x = n | 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return (x ^ (x >>> 16)) >>> 0;
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function smoothstep(e0: number, e1: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/* A sine lookup table: the field engines evaluate tens of thousands of sines per frame. */
const LUT_SIZE = 4096;
const LUT_SCALE = LUT_SIZE / (Math.PI * 2);
const SIN_LUT = new Float32Array(LUT_SIZE);
for (let i = 0; i < LUT_SIZE; i++) SIN_LUT[i] = Math.sin(i / LUT_SCALE);
/** Fast sine: `& (size - 1)` wraps negatives too, since the table size is a power of two. */
function fsin(x: number) {
  return SIN_LUT[(x * LUT_SCALE) & (LUT_SIZE - 1)];
}

/**
 * A low-resolution RGBA field, one pixel per `cell` CSS pixels, scaled up onto the canvas. Crisp
 * blocks with smoothing off (dither, phosphor dots); soft silk with it on (veil, liquid metal).
 */
function createField(cell: number, smooth: boolean) {
  const off = document.createElement("canvas");
  const octx = off.getContext("2d");
  let image: ImageData | null = null;
  const field = {
    cols: 0,
    rows: 0,
    cell,
    resize(w: number, h: number) {
      field.cols = Math.max(1, Math.ceil(w / cell) + 1);
      field.rows = Math.max(1, Math.ceil(h / cell) + 1);
      off.width = field.cols;
      off.height = field.rows;
      image = octx ? octx.createImageData(field.cols, field.rows) : null;
    },
    /** Fill `data` (RGBA, alpha 0–255), then blit it scaled to the canvas. */
    paint(
      ctx: CanvasRenderingContext2D,
      fill: (data: Uint8ClampedArray, cols: number, rows: number) => void,
    ) {
      if (!image || !octx) return;
      image.data.fill(0);
      fill(image.data, field.cols, field.rows);
      octx.putImageData(image, 0, 0);
      ctx.imageSmoothingEnabled = smooth;
      if (smooth) ctx.imageSmoothingQuality = "high";
      ctx.drawImage(off, 0, 0, field.cols * cell, field.rows * cell);
    },
  };
  return field;
}

function put(data: Uint8ClampedArray, i: number, c: Rgb, alpha: number) {
  const o = i * 4;
  data[o] = c[0];
  data[o + 1] = c[1];
  data[o + 2] = c[2];
  data[o + 3] = alpha * 255;
}

/* ------------------------------------------------------------------------------------------------
 * Theme pack engines
 * ---------------------------------------------------------------------------------------------- */

/** The classic 4×4 Bayer threshold matrix, normalised to (0, 1). */
const BAYER_4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(
  (v) => (v + 0.5) / 16,
);

/**
 * A glyph sheet: every glyph in every ink, drawn once per palette at device resolution, so a frame
 * is a run of `drawImage` copies instead of thousands of `fillText` layouts.
 */
function createGlyphAtlas(cellW: number, cellH: number, font: number) {
  const sheet = document.createElement("canvas");
  const sctx = sheet.getContext("2d");
  let key = "";
  let scale = 1;
  let glyphCount = 0;
  return {
    /** Re-draw the sheet only when the glyphs or inks change. */
    prepare(
      glyphs: readonly string[],
      inks: readonly Rgb[],
      /** Optional per-glyph opacity, baked in so a frame never has to change `globalAlpha`. */
      alphas?: readonly number[],
    ) {
      const next = `${glyphs.join("")}|${inks.map(hex).join(",")}|${alphas?.join(",") ?? ""}`;
      if (next === key || !sctx) return;
      key = next;
      scale = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      glyphCount = glyphs.length;
      sheet.width = Math.ceil(glyphs.length * cellW * scale);
      sheet.height = Math.ceil(inks.length * cellH * scale);
      sctx.setTransform(scale, 0, 0, scale, 0, 0);
      sctx.clearRect(0, 0, glyphs.length * cellW, inks.length * cellH);
      sctx.font = `${font}px ${MONO}`;
      sctx.textAlign = "center";
      sctx.textBaseline = "middle";
      for (let row = 0; row < inks.length; row++) {
        sctx.fillStyle = hex(inks[row]);
        for (let g = 0; g < glyphs.length; g++) {
          sctx.globalAlpha = alphas?.[g] ?? 1;
          sctx.fillText(
            glyphs[g],
            g * cellW + cellW / 2,
            row * cellH + cellH / 2,
          );
        }
      }
    },
    draw(
      ctx: CanvasRenderingContext2D,
      glyph: number,
      ink: number,
      x: number,
      y: number,
    ) {
      if (glyph >= glyphCount) return;
      ctx.drawImage(
        sheet,
        glyph * cellW * scale,
        ink * cellH * scale,
        cellW * scale,
        cellH * scale,
        x,
        y,
        cellW,
        cellH,
      );
    },
  };
}

type HalftoneMountainPalette = {
  /** 5 ordered tones for the upper sky & clouds (darkest to brightest). */
  skyTones: readonly Rgb[];
  /** 5 ordered tones for the mountain peak & back ridge (deep shadow to lit crest). */
  peakTones: readonly Rgb[];
  twigColor: Rgb;
  skyAlphaDark?: number;
  skyAlphaLight?: number;
};

type HalftoneMountainConfig = {
  resolvePalette: (p: Palette) => HalftoneMountainPalette;
  /** Subtle warm horizon glow behind the summit (Sunset Peak). */
  sunsetGlow?: boolean;
  /** Subtle drifting aurora mist ribbon in the upper sky (Amethyst Ridge). */
  aurora?: boolean;
};

/**
 * Parameterized 4×4 Bayer-halftone alpine mountain peak engine shared by Alpine Dither,
 * Sunset Peak, and Amethyst Ridge. Upper 60%: atmospheric sky with drifting clouds (plus optional
 * sunset horizon glow or aurora mist). Lower 45%: crisp snow/alpenglow-capped summit with lit left
 * facet, deep shadow right facet, distant misty back ridge, and foreground silhouetted twigs.
 */
function halftoneMountainScene(config: HalftoneMountainConfig): Scene {
  const field = createField(3, false);
  let mainRidge = new Float32Array(0);
  let backRidge = new Float32Array(0);
  let spineX = new Float32Array(0);
  let twigMask = new Uint8Array(0);

  /** Crisp ridged wave in [0, 1] for alpine crags rather than soft sine hills. */
  const crag = (x: number) => 1 - Math.abs(Math.sin(x));

  /** Rasterise a delicate tapered twig segment into `twigMask`. */
  const drawBranch = (
    mask: Uint8Array,
    cols: number,
    rows: number,
    x0: number,
    y0: number,
    angle: number,
    length: number,
    depth: number,
    seed: number,
  ) => {
    const steps = Math.max(2, Math.ceil(length));
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    let x = x0;
    let y = y0;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const ix = Math.round(x);
      const iy = Math.round(y);
      if (ix >= 0 && ix < cols && iy >= 0 && iy < rows) {
        mask[iy * cols + ix] = 255;
        if (depth === 0 && t < 0.45 && ix + 1 < cols) {
          mask[iy * cols + ix + 1] = 220;
        }
      }
      x += dx;
      y += dy;
    }
    if (depth >= 2 || length < 5) return;
    const h1 = hash(seed * 31 + depth * 17);
    const h2 = hash(seed * 73 + depth * 29);
    const splitT = 0.42 + ((h1 & 255) / 255) * 0.28;
    const sx = x0 + dx * length * splitT;
    const sy = y0 + dy * length * splitT;
    const spread = 0.34 + ((h2 & 255) / 255) * 0.26;
    const side = h1 & 1 ? 1 : -1;
    drawBranch(
      mask,
      cols,
      rows,
      sx,
      sy,
      angle + side * spread,
      length * 0.56,
      depth + 1,
      seed + 13,
    );
    if (depth === 0) {
      const sx2 = x0 + dx * length * 0.68;
      const sy2 = y0 + dy * length * 0.68;
      drawBranch(
        mask,
        cols,
        rows,
        sx2,
        sy2,
        angle - side * (spread * 0.85),
        length * 0.46,
        depth + 1,
        seed + 37,
      );
    }
  };

  return {
    resize(w, h) {
      field.resize(w, h);
      const { cols, rows } = field;
      mainRidge = new Float32Array(cols);
      backRidge = new Float32Array(cols);
      spineX = new Float32Array(rows);
      twigMask = new Uint8Array(cols * rows);

      const peakU = 0.5;
      const peakY = rows * 0.36;

      for (let x = 0; x < cols; x++) {
        const u = x / Math.max(1, cols - 1);
        const sym = Math.abs(u - peakU);
        // Symmetric central alpine massif with crisp flanking shoulders.
        const mainH = Math.max(0, 1 - sym * 2.45) ** 1.32;
        const innerShoulder = Math.exp(-(((sym - 0.26) / 0.16) ** 2)) * 0.46;
        const outerShoulder = Math.exp(-(((sym - 0.44) / 0.14) ** 2)) * 0.24;
        const rock =
          (crag(sym * 16 + 0.5) * 0.016 + crag(sym * 34 - 0.9) * 0.008) *
          (0.4 + mainH * 0.6);
        const elevation = Math.min(
          1,
          Math.max(mainH, innerShoulder, outerShoulder) + rock,
        );
        // Base sits around 0.86 of height, summit rises cleanly to ~0.36.
        mainRidge[x] = rows * (0.86 - elevation * 0.5);

        // Symmetric distant atmospheric ridge peeking behind the flanks.
        const backMid = Math.exp(-(((sym - 0.17) / 0.17) ** 2)) * 0.32;
        const backOuter = Math.exp(-(((sym - 0.36) / 0.2) ** 2)) * 0.36;
        const backRock = crag(sym * 14 + 1.8) * 0.014;
        const backElev = Math.max(backMid, backOuter) + backRock;
        backRidge[x] = rows * (0.82 - backElev * 0.35);
      }

      // Main arête spine descending from the summit, separating sunlit face from shadow face.
      for (let y = 0; y < rows; y++) {
        const down = Math.max(0, (y - peakY) / Math.max(1, rows - peakY));
        const meander =
          Math.sin(down * 4.8) * 0.014 + Math.sin(down * 10.5 + 0.7) * 0.005;
        spineX[y] = (peakU + down * 0.045 + meander) * cols;
      }

      // Bottom ~14%: delicate silhouetted alpine twigs rising softly from the lower edge.
      const twigCount = Math.max(10, Math.round(cols / 28));
      for (let i = 0; i < twigCount; i++) {
        const r = hash(i * 4999 + 19);
        const u = (i + 0.15 + ((r & 255) / 255) * 0.7) / twigCount;
        const edgeWeight = 0.52 + Math.abs(u - 0.5) * 0.95;
        const len =
          rows *
          (0.05 + (((r >>> 8) & 255) / 255) * 0.08) *
          Math.min(1.15, edgeWeight);
        const lean = (((r >>> 16) & 255) / 255 - 0.5) * 0.42;
        const angle = -Math.PI / 2 + lean;
        drawBranch(
          twigMask,
          cols,
          rows,
          u * cols,
          rows - 1,
          angle,
          len,
          0,
          i + 1,
        );
      }
    },
    draw(ctx, t, _dt, p) {
      const { cols, rows } = field;
      const gain = Math.max(0.05, p.gain) ** 0.45;
      const pal = config.resolvePalette(p);
      const peakAlpha = Math.min(0.94, (p.dark ? 0.84 : 0.74) * gain);
      const skyAlpha = Math.min(
        0.82,
        (p.dark ? (pal.skyAlphaDark ?? 0.5) : (pal.skyAlphaLight ?? 0.46)) *
          gain,
      );
      const twigAlpha = Math.min(0.92, (p.dark ? 0.88 : 0.56) * gain);

      const invCols = 1 / Math.max(1, cols - 1);
      const invRows = 1 / Math.max(1, rows - 1);

      field.paint(ctx, (data) => {
        for (let y = 0; y < rows; y++) {
          const v = y * invRows;
          const by = (y & 3) * 4;
          const spine = spineX[y];
          const rowOffset = y * cols;
          // Slow, smooth cloud veil in the upper sky (no high-frequency horizontal stripes).
          const cloudBand =
            Math.exp(-(((v - 0.24) / 0.16) ** 2)) * 0.2 +
            Math.exp(-(((v - 0.44) / 0.15) ** 2)) * 0.14;

          for (let x = 0; x < cols; x++) {
            const idx = rowOffset + x;
            // Foreground twigs silhouette over the bottom edge.
            if (twigMask[idx] > 0) {
              const b = BAYER_4[by + (x & 3)];
              if (twigMask[idx] / 255 > b * 0.65) {
                put(data, idx, pal.twigColor, twigAlpha);
                continue;
              }
            }

            const u = x * invCols;
            const mr = mainRidge[x];
            const br = backRidge[x];
            const threshold = BAYER_4[by + (x & 3)];

            let tone: number;
            let alpha: number;
            let activeTones = pal.peakTones;

            if (y < mr && y < br) {
              activeTones = pal.skyTones;
              const horizonMist = smoothstep(0.04, 0.66, v) * 0.46;
              const cloudWave =
                0.5 +
                0.5 *
                  (fsin(u * 3.8 + t * 0.04 + v * 1.2) * 0.65 +
                    fsin(u * 7.4 - t * 0.025 - v * 1.8 + 1.1) * 0.35);
              const clouds = smoothstep(0.34, 0.9, cloudWave) * cloudBand;
              let extra = 0;
              if (config.sunsetGlow) {
                // Warm low-sun glow radiating softly above the central saddle.
                const sunDist = (u - 0.5) ** 2 * 2.2 + (v - 0.52) ** 2 * 5.2;
                extra = Math.exp(-sunDist * 2.6) * 0.34;
              } else if (config.aurora) {
                // Slow diagonal aurora mist curtain drifting through the upper sky.
                const ribbonCenter =
                  0.22 + fsin(u * 4.2 + t * 0.09) * 0.07 + u * 0.08;
                const curtain = Math.exp(-(((v - ribbonCenter) / 0.085) ** 2));
                const shimmer = 0.55 + 0.45 * fsin(u * 11 - t * 0.14 + v * 5.5);
                extra = curtain * shimmer * 0.32;
              }
              tone = Math.min(0.99, 0.16 + horizonMist + clouds + extra);
              alpha = skyAlpha * (0.45 + 0.55 * smoothstep(0, 0.55, v));
            } else if (y < mr) {
              // Distant misty back ridge.
              const depth = (y - br) / Math.max(1, rows * 0.28);
              tone = p.dark
                ? 0.26 + 0.22 * Math.exp(-depth * 2.1)
                : 0.36 + 0.24 * Math.exp(-depth * 1.8);
              alpha = peakAlpha * 0.66;
            } else {
              // Main snow/alpenglow-capped peak — smooth facet shading with zero vertical banding.
              const depth = (y - mr) / Math.max(1, rows * 0.46);
              const dxSpine = (x - spine) * invCols;
              const sunlit = 1 - smoothstep(-0.008, 0.016, dxSpine);
              const snowCap = Math.exp(-depth * 3.1);
              const facet =
                0.5 +
                0.5 *
                  fsin(dxSpine * 11 + depth * 9.5 + Math.abs(dxSpine) * 4.5);
              const litTone =
                0.54 +
                snowCap * 0.42 +
                (facet - 0.5) * 0.1 * (1 - snowCap * 0.6);
              const rimSnow = Math.exp(-depth * 9.0) * 0.3;
              const shadowFacet = smoothstep(0.58, 0.92, facet) * 0.12;
              const shadowTone =
                0.07 + rimSnow + shadowFacet + (1 - depth) * 0.08;
              tone = shadowTone + (litTone - shadowTone) * sunlit;

              const valleyMist = smoothstep(0.76, 1.0, v) * 0.15;
              tone = Math.max(
                0.03,
                Math.min(0.99, tone - valleyMist * (sunlit * 0.9 - 0.45)),
              );
              alpha = peakAlpha;
            }

            // Uniform 5-tone ordered Bayer dithering with zero flat-band quantization artifacts.
            const q = Math.min(3.999, Math.max(0, tone * 4));
            const lo = Math.floor(q);
            const toneIdx = Math.min(4, lo + (q - lo > threshold ? 1 : 0));
            put(data, idx, activeTones[toneIdx], alpha);
          }
        }
      });
    },
  };
}

/** Alpine Dither: signature misty slate-blue Bayer-halftone mountain peak. */
function alpineDitherScene(): Scene {
  return halftoneMountainScene({
    resolvePalette(p) {
      const tones: readonly Rgb[] = p.dark
        ? [
            mix(p.bg, [11, 18, 28], 0.82),
            mix(p.bg, [36, 54, 76], 0.84),
            mix(p.muted, p.accent, 0.25),
            mix(p.muted, p.accent, 0.58),
            mix(p.accent, [240, 248, 255], 0.74),
          ]
        : [
            [70, 90, 114],
            [108, 130, 156],
            [152, 174, 198],
            [198, 214, 230],
            [248, 251, 255],
          ];
      return {
        skyTones: tones,
        peakTones: tones,
        twigColor: p.dark ? [8, 12, 18] : [42, 56, 74],
      };
    },
  });
}

/**
 * Sunset Peak: warm amber/coral-orange sky dithering into a deep twilight cobalt-indigo alpine
 * massif with subtle warm alpenglow along the sunlit ridge.
 */
function sunsetPeakScene(): Scene {
  return halftoneMountainScene({
    sunsetGlow: true,
    resolvePalette(p) {
      return {
        skyTones: p.dark
          ? [
              mix(p.bg, [26, 22, 46], 0.82),
              [64, 42, 76],
              [144, 68, 72],
              mix(p.accent, [238, 118, 66], 0.55),
              mix(p.accent, [255, 210, 148], 0.65),
            ]
          : [
              [136, 126, 172],
              [194, 138, 136],
              [232, 156, 114],
              [248, 194, 146],
              [255, 236, 214],
            ],
        peakTones: p.dark
          ? [
              mix(p.bg, [14, 14, 30], 0.86),
              [34, 36, 72],
              mix(p.secondary, [68, 66, 124], 0.5),
              mix(p.accent, [224, 124, 96], 0.45),
              mix(p.accent, [255, 220, 176], 0.62),
            ]
          : [
              [54, 52, 92],
              [88, 82, 130],
              [136, 116, 152],
              [218, 154, 122],
              [254, 232, 206],
            ],
        twigColor: p.dark ? [10, 9, 18] : [48, 38, 64],
        skyAlphaDark: 0.62,
        skyAlphaLight: 0.56,
      };
    },
  });
}

/**
 * Amethyst Ridge: deep velvet violet & lavender-purple halftone mountain peak beneath a subtle
 * drifting orchid aurora mist.
 */
function amethystRidgeScene(): Scene {
  return halftoneMountainScene({
    aurora: true,
    resolvePalette(p) {
      return {
        skyTones: p.dark
          ? [
              mix(p.bg, [18, 12, 34], 0.84),
              [46, 30, 78],
              mix(p.muted, p.accent, 0.34),
              mix(p.accent, p.secondary, 0.52),
              mix(p.secondary, [246, 232, 255], 0.6),
            ]
          : [
              [106, 86, 150],
              [142, 118, 184],
              [178, 154, 214],
              [216, 198, 240],
              [248, 242, 255],
            ],
        peakTones: p.dark
          ? [
              mix(p.bg, [15, 10, 28], 0.86),
              [42, 28, 70],
              [84, 56, 126],
              mix(p.accent, [186, 138, 246], 0.55),
              mix(p.accent, [244, 234, 255], 0.72),
            ]
          : [
              [66, 48, 106],
              [102, 80, 148],
              [148, 124, 192],
              [196, 178, 228],
              [248, 244, 255],
            ],
        twigColor: p.dark ? [9, 6, 18] : [48, 34, 78],
        skyAlphaDark: 0.58,
        skyAlphaLight: 0.52,
      };
    },
  });
}

/**
 * Koi Pond: serene generative ASCII/halftone koi fish gliding smoothly along curved paths with
 * gentle expanding concentric character ripples over deep slate-teal or pale celadon porcelain.
 */
function koiAsciiScene(): Scene {
  const CELL_W = 12;
  const CELL_H = 16;
  const GLYPHS = [
    "·",
    "∘",
    "○",
    "~",
    "=",
    "o",
    "@",
    ">",
    "<",
    ")",
    "(",
  ] as const;
  const atlas = createGlyphAtlas(CELL_W, CELL_H, 13);
  let cols = 0;
  let rows = 0;

  type KoiSpec = {
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    fx: number;
    fy: number;
    phase: number;
    speed: number;
    headInk: number;
    bodyInk: number;
    tailInk: number;
  };

  const KOIS: readonly KoiSpec[] = [
    {
      cx: 0.34,
      cy: 0.42,
      rx: 0.24,
      ry: 0.22,
      fx: 1,
      fy: 2,
      phase: 0.4,
      speed: 0.22,
      headInk: 2,
      bodyInk: 3,
      tailInk: 2,
    },
    {
      cx: 0.68,
      cy: 0.56,
      rx: 0.23,
      ry: 0.24,
      fx: 2,
      fy: 1,
      phase: 2.3,
      speed: 0.18,
      headInk: 4,
      bodyInk: 4,
      tailInk: 3,
    },
    {
      cx: 0.5,
      cy: 0.3,
      rx: 0.3,
      ry: 0.16,
      fx: 1,
      fy: 1,
      phase: 4.1,
      speed: 0.15,
      headInk: 3,
      bodyInk: 2,
      tailInk: 3,
    },
    {
      cx: 0.26,
      cy: 0.72,
      rx: 0.18,
      ry: 0.14,
      fx: 1,
      fy: 2,
      phase: 5.2,
      speed: 0.2,
      headInk: 1,
      bodyInk: 0,
      tailInk: 1,
    },
  ];

  const RIPPLE_CENTERS: ReadonlyArray<readonly [number, number, number]> = [
    [0.22, 0.28, 0.0],
    [0.74, 0.34, 1.9],
    [0.48, 0.66, 3.7],
    [0.82, 0.74, 5.4],
  ];

  return {
    resize(w, h) {
      cols = Math.max(1, Math.ceil(w / CELL_W));
      rows = Math.max(1, Math.ceil(h / CELL_H));
    },
    draw(ctx, t, _dt, p) {
      const gain = Math.max(0.05, p.gain) ** 0.48;
      // 5 inks: subtle water, bright ripple/jade koi, coral-orange koi, pearl-white koi, gold koi.
      const inks: readonly Rgb[] = p.dark
        ? [
            mix(p.bg, p.accent, 0.34),
            mix(p.accent, [175, 245, 238], 0.35),
            mix(p.secondary, [251, 113, 85], 0.55),
            [242, 248, 248],
            [251, 191, 36],
          ]
        : [
            mix(p.bg, p.accent, 0.38),
            mix(p.accent, [15, 118, 110], 0.6),
            mix(p.secondary, [234, 88, 12], 0.6),
            [42, 74, 78],
            [180, 110, 16],
          ];
      atlas.prepare(GLYPHS, inks);

      const baseAlpha = Math.min(0.9, (p.dark ? 0.68 : 0.58) * gain);
      const waterAlpha = Math.min(0.42, (p.dark ? 0.22 : 0.2) * gain);

      // 1. Subtle drifting water surface dots & gentle currents.
      ctx.globalAlpha = waterAlpha;
      for (let row = 0; row < rows; row += 2) {
        const y = row * CELL_H;
        for (let col = (row & 2) >> 1; col < cols; col += 3) {
          const wave = fsin(col * 0.22 + row * 0.16 + t * 0.45);
          if (wave > 0.42) {
            atlas.draw(ctx, wave > 0.78 ? 3 : 0, 0, col * CELL_W, y);
          }
        }
      }

      // 2. Gentle expanding concentric ASCII water ripples (`·`, `∘`, `○`).
      const maxR = Math.max(6, Math.min(cols, rows) * 0.22);
      for (const [ru, rv, offset] of RIPPLE_CENTERS) {
        const cycle = ((t * 0.22 + offset) % 7.2) / 7.2;
        const radius = cycle * maxR;
        const fade = Math.sin(cycle * Math.PI);
        if (fade < 0.08 || radius < 1.1) continue;
        const cx = ru * cols;
        const cy = rv * rows;
        const steps = Math.max(12, Math.round(radius * 6));
        const glyphIdx = cycle < 0.35 ? 2 : cycle < 0.68 ? 1 : 0;
        ctx.globalAlpha = Math.min(0.62, fade * baseAlpha * 0.62);
        for (let s = 0; s < steps; s++) {
          const ang = (s / steps) * Math.PI * 2;
          const gx = Math.round(cx + Math.cos(ang) * radius * 1.25);
          const gy = Math.round(cy + Math.sin(ang) * radius * 0.85);
          if (gx >= 0 && gx < cols && gy >= 0 && gy < rows) {
            atlas.draw(ctx, glyphIdx, 1, gx * CELL_W, gy * CELL_H);
          }
        }
      }

      // 3. Graceful multi-segment ASCII koi fish gliding along smooth curved paths.
      const samplePos = (k: KoiSpec, time: number) => {
        const a = time * k.speed + k.phase;
        return {
          x: (k.cx + Math.sin(a * k.fx) * k.rx) * cols,
          y: (k.cy + Math.cos(a * k.fy + 0.5) * k.ry) * rows,
        };
      };

      const SEGMENTS = 7;
      for (const koi of KOIS) {
        const head = samplePos(koi, t);
        const ahead = samplePos(koi, t + 0.14);
        const movingRight = ahead.x >= head.x;
        const dx = ahead.x - head.x;
        const dy = ahead.y - head.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;

        for (let s = SEGMENTS - 1; s >= 0; s--) {
          const lag = s * 0.17;
          const pt = samplePos(koi, t - lag);
          // Natural sinusoidal tail swish perpendicular to heading.
          const swish =
            Math.sin(t * 4.2 + koi.phase - s * 0.85) * (s / SEGMENTS) * 0.55;
          const gx = Math.round(pt.x + nx * swish);
          const gy = Math.round(pt.y + ny * swish);
          if (gx < 0 || gx >= cols || gy < 0 || gy >= rows) continue;

          let glyphIdx: number;
          let inkIdx: number;
          let segAlpha: number;
          if (s === 0) {
            // Head: `>` or `<`
            glyphIdx = movingRight ? 7 : 8;
            inkIdx = koi.headInk;
            segAlpha = baseAlpha * 0.96;
          } else if (s === 1) {
            // Eye / crown: `@`
            glyphIdx = 6;
            inkIdx = koi.headInk;
            segAlpha = baseAlpha * 0.94;
          } else if (s <= 3) {
            // Plump midsection: `(` / `)` scales
            glyphIdx = movingRight ? 10 : 9;
            inkIdx = s === 2 ? koi.bodyInk : koi.headInk;
            segAlpha = baseAlpha * 0.88;
          } else if (s === 4) {
            // Tapered body: `o`
            glyphIdx = 5;
            inkIdx = koi.bodyInk;
            segAlpha = baseAlpha * 0.78;
          } else if (s === 5) {
            // Peduncle: `=`
            glyphIdx = 4;
            inkIdx = koi.tailInk;
            segAlpha = baseAlpha * 0.66;
          } else {
            // Flowing tail fin: `~`
            glyphIdx = 3;
            inkIdx = koi.tailInk;
            segAlpha = baseAlpha * 0.54;
          }

          ctx.globalAlpha = Math.min(0.95, segAlpha);
          atlas.draw(ctx, glyphIdx, inkIdx, gx * CELL_W, gy * CELL_H);
        }
      }
      ctx.globalAlpha = 1;
    },
  };
}

/**
 * Ocean Swell: slowly undulating 4×4 Bayer-dithered deep cobalt & cerulean ocean waves with
 * sunlit foam crests beneath a serene coastal horizon.
 */
function oceanDitherScene(): Scene {
  const LAYERS = 5;
  const field = createField(3, false);
  let waveY = new Float32Array(0);
  let foamAmt = new Float32Array(0);

  return {
    resize(w, h) {
      field.resize(w, h);
      waveY = new Float32Array(LAYERS * field.cols);
      foamAmt = new Float32Array(LAYERS * field.cols);
    },
    draw(ctx, t, _dt, p) {
      const { cols, rows } = field;
      const gain = Math.max(0.05, p.gain) ** 0.45;
      const oceanAlpha = Math.min(0.94, (p.dark ? 0.84 : 0.74) * gain);
      const skyAlpha = Math.min(0.76, (p.dark ? 0.48 : 0.44) * gain);

      // 5 ordered ocean/sky tones from deep midnight cobalt up to crisp sunlit foam.
      const tones: readonly Rgb[] = p.dark
        ? [
            mix(p.bg, [7, 16, 30], 0.85),
            [16, 46, 82],
            mix(p.muted, p.accent, 0.35),
            mix(p.accent, [104, 206, 250], 0.55),
            mix(p.secondary, [238, 250, 255], 0.72),
          ]
        : [
            [24, 68, 114],
            [56, 114, 166],
            [108, 164, 210],
            [176, 212, 238],
            [246, 251, 255],
          ];

      const invCols = 1 / Math.max(1, cols - 1);
      const invRows = 1 / Math.max(1, rows - 1);

      // Compute 5 layered parallax ocean swells from horizon (0) to foreground (4).
      for (let k = 0; k < LAYERS; k++) {
        const depthT = k / (LAYERS - 1);
        const baseV = 0.4 + depthT * 0.46;
        const amp = rows * (0.012 + depthT * 0.026);
        const freq = 5.4 - depthT * 1.9;
        const drift = t * (0.28 + depthT * 0.38) * (k & 1 ? -1 : 1);
        const off = k * cols;

        for (let x = 0; x < cols; x++) {
          const u = x * invCols;
          const primary = fsin(u * freq + drift + k * 1.7);
          const harmonic = fsin(u * freq * 2.15 - drift * 0.7 + k * 0.9) * 0.35;
          const crest = (primary + harmonic) / 1.35;
          waveY[off + x] = rows * baseV - crest * amp;
          // Sunlit foam gathers on the upper wave crests.
          foamAmt[off + x] = smoothstep(0.15, 0.92, crest);
        }
      }

      field.paint(ctx, (data) => {
        for (let y = 0; y < rows; y++) {
          const v = y * invRows;
          const by = (y & 3) * 4;
          const rowOffset = y * cols;

          for (let x = 0; x < cols; x++) {
            const idx = rowOffset + x;
            const u = x * invCols;
            const threshold = BAYER_4[by + (x & 3)];

            // Find the frontmost (highest k) ocean swell covering this pixel.
            let hitLayer = -1;
            for (let k = LAYERS - 1; k >= 0; k--) {
              if (y >= waveY[k * cols + x]) {
                hitLayer = k;
                break;
              }
            }

            let tone: number;
            let alpha: number;

            if (hitLayer < 0) {
              // Coastal horizon sky with soft central sunlit shimmer.
              const horizon = smoothstep(0.02, 0.44, v) * 0.56;
              const sunGlow =
                Math.exp(-(((u - 0.52) / 0.24) ** 2)) *
                Math.exp(-(((v - 0.38) / 0.16) ** 2)) *
                0.28;
              tone = Math.min(0.95, 0.14 + horizon + sunGlow);
              alpha = skyAlpha * (0.42 + 0.58 * smoothstep(0, 0.42, v));
            } else {
              const depthT = hitLayer / (LAYERS - 1);
              const crestY = waveY[hitLayer * cols + x];
              const dy = (y - crestY) / Math.max(1, rows * 0.16);
              const foam = foamAmt[hitLayer * cols + x];
              // Crisp foam lip right at the crest, shading down into deep cobalt troughs.
              const crestFoam = Math.exp(-dy * 4.8) * (0.36 + foam * 0.44);
              const sunPath =
                Math.exp(-(((u - 0.52) / (0.14 + depthT * 0.12)) ** 2)) *
                Math.exp(-dy * 2.2) *
                0.2;
              const bodyShade =
                (0.38 - depthT * 0.22) * Math.exp(-dy * 1.45) + 0.06;
              tone = Math.min(
                0.99,
                Math.max(0.03, bodyShade + crestFoam + sunPath),
              );
              alpha = oceanAlpha * (0.76 + depthT * 0.24);
            }

            const q = Math.min(3.999, Math.max(0, tone * 4));
            const lo = Math.floor(q);
            const toneIdx = Math.min(4, lo + (q - lo > threshold ? 1 : 0));
            put(data, idx, tones[toneIdx], alpha);
          }
        }
      });
    },
  };
}

/**
 * iOS Frost: a serene iOS-inspired glacial atmosphere rendered as a silky layered colour mesh.
 * Slowly drifting arctic-blue, ice-cyan, and pearl-mist light pools breathe softly behind
 * tempered glass with zero harsh edges or banding.
 */
function iosFrostScene(): Scene {
  const field = createField(8, true);

  return {
    resize(w, h) {
      field.resize(w, h);
    },
    draw(ctx, t, _dt, p) {
      const { cols, rows } = field;
      const gain = Math.max(0.05, p.gain) ** 0.5;
      const baseAlpha = Math.min(0.92, (p.dark ? 0.78 : 0.72) * gain);

      // Four serene glacial mesh pigments tuned per mode.
      const deepSky: Rgb = p.dark
        ? mix(p.bg, [14, 28, 52], 0.75)
        : [224, 236, 250];
      const glacialBlue: Rgb = p.dark
        ? mix(p.accent, [56, 120, 210], 0.45)
        : mix(p.accent, [140, 194, 248], 0.65);
      const iceCyan: Rgb = p.dark
        ? mix(p.secondary, [100, 198, 245], 0.5)
        : mix(p.secondary, [174, 224, 252], 0.65);
      const pearlMist: Rgb = p.dark
        ? mix(p.muted, [196, 220, 248], 0.45)
        : [246, 250, 255];

      // Slowly orbiting mesh nodes (iOS glacial wallpaper drift).
      const n1x = 0.24 + Math.sin(t * 0.14) * 0.08;
      const n1y = 0.26 + Math.cos(t * 0.11) * 0.06;
      const n2x = 0.78 + Math.cos(t * 0.12 + 1.1) * 0.08;
      const n2y = 0.34 + Math.sin(t * 0.15 + 0.5) * 0.07;
      const n3x = 0.5 + Math.sin(t * 0.1 + 2.2) * 0.11;
      const n3y = 0.72 + Math.cos(t * 0.13 + 1.4) * 0.06;

      const invCols = 1 / Math.max(1, cols - 1);
      const invRows = 1 / Math.max(1, rows - 1);

      field.paint(ctx, (data) => {
        for (let y = 0; y < rows; y++) {
          const v = y * invRows;
          const rowOffset = y * cols;
          // Soft translucent frost horizon band across the lower third.
          const horizonWave =
            Math.exp(
              -(((v - (0.68 + Math.sin(t * 0.18) * 0.02)) / 0.22) ** 2),
            ) * 0.35;

          for (let x = 0; x < cols; x++) {
            const u = x * invCols;
            const d1 = (u - n1x) ** 2 * 1.1 + (v - n1y) ** 2 * 1.5;
            const d2 = (u - n2x) ** 2 * 1.1 + (v - n2y) ** 2 * 1.5;
            const d3 = (u - n3x) ** 2 * 0.9 + (v - n3y) ** 2 * 1.8;

            const w1 = Math.exp(-d1 * 4.2);
            const w2 = Math.exp(-d2 * 4.0);
            const w3 =
              Math.exp(-d3 * 3.8) +
              horizonWave * (0.6 + 0.4 * fsin(u * 3.2 + t * 0.12));

            let color = mix(deepSky, glacialBlue, Math.min(1, w1 * 0.85));
            color = mix(color, iceCyan, Math.min(1, w2 * 0.75));
            color = mix(
              color,
              pearlMist,
              Math.min(1, w3 * (p.dark ? 0.38 : 0.62)),
            );

            const alpha =
              baseAlpha * (0.55 + 0.45 * Math.min(1, w1 + w2 + w3 * 0.7));
            put(data, rowOffset + x, color, alpha);
          }
        }
      });
    },
  };
}

/**
 * Pixel Ridge: a crisp 8-bit dithered mountain skyline under subtle twinkling pixel stars and
 * drifting flat-bottomed pixel clouds. Quantised on a 4px pixel grid with nearest-neighbour
 * scaling so every ridge step and star stays razor-sharp.
 */
function pixelRidgeScene(): Scene {
  const field = createField(4, false);
  let farRidge = new Int16Array(0);
  let midRidge = new Int16Array(0);
  let nearRidge = new Int16Array(0);
  let stars: Array<{ x: number; y: number; phase: number; bright: number }> =
    [];

  /** Stepped triangular 8-bit ridge height in [0, 1]. */
  const triPeak = (u: number, center: number, width: number, height: number) =>
    Math.max(0, 1 - Math.abs(u - center) / width) * height;

  return {
    resize(w, h) {
      field.resize(w, h);
      const { cols, rows } = field;
      farRidge = new Int16Array(cols);
      midRidge = new Int16Array(cols);
      nearRidge = new Int16Array(cols);

      for (let x = 0; x < cols; x++) {
        const u = x / Math.max(1, cols - 1);
        // Far twilight range (gentle stepped peaks).
        const farH = Math.max(
          triPeak(u, 0.14, 0.24, 0.34),
          triPeak(u, 0.42, 0.28, 0.42),
          triPeak(u, 0.74, 0.26, 0.38),
          triPeak(u, 0.96, 0.18, 0.28),
        );
        farRidge[x] = Math.round((rows * (0.74 - farH * 0.36)) / 2) * 2;

        // Mid-ground jagged alpine pixel skyline.
        const midH = Math.max(
          triPeak(u, 0.2, 0.22, 0.38),
          triPeak(u, 0.5, 0.24, 0.52),
          triPeak(u, 0.82, 0.23, 0.42),
        );
        const midStep = ((hash(Math.floor(x / 3) * 197 + 7) & 3) - 1) * 0.008;
        midRidge[x] = Math.round(rows * (0.83 - (midH + midStep) * 0.42));

        // Foreground framing foothills.
        const nearH = Math.max(
          triPeak(u, 0.06, 0.22, 0.32),
          triPeak(u, 0.33, 0.18, 0.2),
          triPeak(u, 0.68, 0.2, 0.22),
          triPeak(u, 0.94, 0.22, 0.34),
        );
        nearRidge[x] = Math.round(rows * (0.94 - nearH * 0.34));
      }

      // Deterministic pixel stars in the upper 46% of the sky.
      stars = [];
      const maxStarY = Math.max(4, Math.floor(rows * 0.46));
      const starCount = Math.max(
        18,
        Math.min(72, Math.round((cols * maxStarY) / 380)),
      );
      for (let i = 0; i < starCount; i++) {
        const h1 = hash(i * 7919 + 31);
        const h2 = hash(i * 4211 + 97);
        const sx = h1 % Math.max(1, cols);
        const sy = (h2 % Math.max(1, maxStarY - 2)) + 1;
        stars.push({
          x: sx,
          y: sy,
          phase: (((h1 >>> 12) & 255) / 255) * Math.PI * 2,
          bright: 0.45 + (((h2 >>> 10) & 255) / 255) * 0.55,
        });
      }
    },
    draw(ctx, t, _dt, p) {
      const { cols, rows } = field;
      const gain = Math.max(0.05, p.gain) ** 0.45;
      const ridgeAlpha = Math.min(0.94, (p.dark ? 0.86 : 0.76) * gain);
      const skyAlpha = Math.min(0.8, (p.dark ? 0.54 : 0.48) * gain);

      // 5 crisp 8-bit twilight / dawn palette tones.
      const skyDark: Rgb = p.dark
        ? mix(p.bg, [14, 18, 36], 0.8)
        : [188, 206, 232];
      const skyHorizon: Rgb = p.dark
        ? mix(p.secondary, p.accent, 0.4)
        : [232, 240, 250];
      const farColor: Rgb = p.dark
        ? mix(p.bg, p.secondary, 0.32)
        : [150, 168, 196];
      const midLit: Rgb = p.dark ? mix(p.bg, p.accent, 0.44) : [120, 142, 176];
      const midShadow: Rgb = p.dark
        ? mix(p.bg, [24, 30, 52], 0.85)
        : [92, 112, 146];
      const snowTrim: Rgb = p.dark
        ? mix(p.accent, [238, 246, 255], 0.65)
        : [246, 250, 255];
      const nearColor: Rgb = p.dark ? [11, 14, 24] : [64, 78, 108];
      const cloudColor: Rgb = p.dark
        ? mix(p.secondary, [210, 224, 250], 0.4)
        : [246, 250, 255];
      const starColor: Rgb = p.dark ? [232, 242, 255] : p.accent;

      const invRows = 1 / Math.max(1, rows - 1);

      // 3 slow-drifting flat-bottomed 8-bit clouds (in pixel grid coords).
      const clouds = [
        {
          cx: ((0.18 * cols + t * 0.65) % (cols + 32)) - 16,
          cy: Math.round(rows * 0.22),
          w: Math.max(10, Math.round(cols * 0.09)),
          h: Math.max(3, Math.round(rows * 0.032)),
        },
        {
          cx: ((0.64 * cols + t * 0.42) % (cols + 36)) - 18,
          cy: Math.round(rows * 0.31),
          w: Math.max(12, Math.round(cols * 0.11)),
          h: Math.max(3, Math.round(rows * 0.036)),
        },
        {
          cx: ((0.88 * cols + t * 0.54) % (cols + 28)) - 14,
          cy: Math.round(rows * 0.16),
          w: Math.max(8, Math.round(cols * 0.075)),
          h: Math.max(2, Math.round(rows * 0.026)),
        },
      ];

      field.paint(ctx, (data) => {
        for (let y = 0; y < rows; y++) {
          const v = y * invRows;
          const by = (y & 3) * 4;
          const rowOffset = y * cols;
          const skyGrad = smoothstep(0.05, 0.72, v);

          for (let x = 0; x < cols; x++) {
            const idx = rowOffset + x;
            const nr = nearRidge[x];
            const mr = midRidge[x];
            const fr = farRidge[x];
            const threshold = BAYER_4[by + (x & 3)];

            if (y >= nr) {
              // Foreground pixel silhouette ridge.
              const rim = y - nr <= 1 && (x & 1) === 0;
              put(
                data,
                idx,
                rim ? midShadow : nearColor,
                ridgeAlpha * (p.dark ? 0.96 : 0.84),
              );
            } else if (y >= mr) {
              // Mid-ground pixel mountain with sunlit left facet & snow crest trim.
              const dy = y - mr;
              const isSnow = dy <= 2 || (dy <= 4 && threshold < 0.45);
              // Compare slope to left/right neighbours for crisp 8-bit facet lighting.
              const leftH = midRidge[Math.max(0, x - 2)];
              const rightH = midRidge[Math.min(cols - 1, x + 2)];
              const lit = rightH <= leftH;
              const color = isSnow ? snowTrim : lit ? midLit : midShadow;
              put(data, idx, color, ridgeAlpha * 0.92);
            } else if (y >= fr) {
              // Distant stepped twilight ridge.
              const dy = y - fr;
              const ditherFade = dy < 3 && threshold > 0.65;
              put(
                data,
                idx,
                ditherFade ? skyHorizon : farColor,
                ridgeAlpha * 0.72,
              );
            } else {
              // Crisp 4×4 Bayer-dithered 8-bit sky bands.
              const band = skyGrad * 3.2;
              const lo = Math.floor(band);
              const step =
                Math.min(3, lo + (band - lo > threshold ? 1 : 0)) / 3;
              const color = mix(skyDark, skyHorizon, step);
              put(
                data,
                idx,
                color,
                skyAlpha * (0.45 + 0.55 * smoothstep(0, 0.55, v)),
              );
            }
          }
        }

        // Paint subtle pixel stars in the sky above the far ridge.
        for (const star of stars) {
          if (star.y >= farRidge[star.x] - 2) continue;
          const twinkle = 0.5 + 0.5 * Math.sin(t * 1.4 + star.phase);
          const a =
            star.bright *
            (0.35 + 0.65 * twinkle) *
            (p.dark ? 0.78 : 0.34) *
            gain;
          put(data, star.y * cols + star.x, starColor, Math.min(0.95, a));
        }

        // Paint crisp flat-bottomed 8-bit pixel clouds above the ridges.
        const cloudAlpha = Math.min(0.75, (p.dark ? 0.28 : 0.52) * gain);
        for (const cl of clouds) {
          const xStart = Math.max(0, Math.floor(cl.cx - cl.w));
          const xEnd = Math.min(cols - 1, Math.ceil(cl.cx + cl.w));
          for (let dy = 0; dy < cl.h; dy++) {
            const py = cl.cy - dy;
            if (py < 0 || py >= rows) continue;
            // Stepped pyramid top, flat base.
            const inset = dy === 0 ? 0 : Math.round((dy / cl.h) * cl.w * 0.55);
            for (let px = xStart + inset; px <= xEnd - inset; px++) {
              if (py >= farRidge[px] - 1) continue;
              put(data, py * cols + px, cloudColor, cloudAlpha);
            }
          }
        }
      });
    },
  };
}

/**
 * Dither: a dune landscape in five parallax ridges under a low sun, quantised through a 4×4 Bayer
 * matrix into four tones, from deep umber ink at the foot of each swell to the bare accent on its
 * crest. Like a dithered editorial poster that breathes: the swells roll, the sun hangs still.
 */
function ditherScene(): Scene {
  const LAYERS = 5;
  const field = createField(3, false);
  let ridge = new Float32Array(0);
  let slope = new Float32Array(0);
  return {
    resize(w, h) {
      field.resize(w, h);
      ridge = new Float32Array(LAYERS * field.cols);
      slope = new Float32Array(LAYERS * field.cols);
    },
    draw(ctx, t, _dt, p) {
      const { cols, rows, cell } = field;
      for (let k = 0; k < LAYERS; k++) {
        const depth = k / (LAYERS - 1);
        const base = rows * (0.4 + depth * 0.46);
        const amp = rows * (0.035 + depth * 0.05);
        const pace = 0.05 + depth * 0.09;
        const o = k * cols;
        for (let x = 0; x < cols; x++) {
          const u = x * cell * 0.001;
          ridge[o + x] =
            base -
            amp *
              (fsin(u * (5.2 + k * 1.3) + t * pace + k * 1.9) * 0.62 +
                fsin(u * (11.5 + k * 2.1) - t * pace * 1.4 + k) * 0.26 +
                fsin(u * (23 + k * 3.7) + t * pace * 0.7) * 0.12);
        }
        for (let x = 0; x < cols; x++) {
          slope[o + x] =
            ridge[o + Math.min(cols - 1, x + 1)] -
            ridge[o + Math.max(0, x - 1)];
        }
      }
      const sunX = cols * 0.7;
      const sunY = rows * 0.26;
      const sunR = Math.min(cols, rows) * 0.11;
      // Four tones: deep ink, warm shoulder, accent, and a lifted crest.
      const tones: Rgb[] = [
        mix(p.muted, p.accent, 0.18),
        mix(p.muted, p.accent, 0.55),
        p.accent,
        p.dark
          ? mix(p.accent, [255, 255, 255], 0.35)
          : mix(p.accent, [0, 0, 0], 0.25),
      ];
      const peak = (p.dark ? 0.4 : 0.3) * p.gain;
      const alphas = [0.32, 0.52, 0.78, 1].map((a) => a * peak);
      field.paint(ctx, (data) => {
        for (let y = 0; y < rows; y++) {
          const by = (y & 3) * 4;
          const dy = y - sunY;
          for (let x = 0; x < cols; x++) {
            let k = LAYERS - 1;
            while (k >= 0 && y < ridge[k * cols + x]) k--;
            let tone: number;
            if (k < 0) {
              // Sky: the sun's disc and a haze that thickens toward the far ridge.
              const dx = x - sunX;
              const d = Math.sqrt(dx * dx + dy * dy) / sunR;
              const disc = d < 1 ? 0.62 : 0.5 * Math.exp(-(d - 1) * 1.6);
              const haze = Math.exp((y - ridge[x]) / (rows * 0.09)) * 0.26;
              tone = disc + haze;
            } else {
              const o = k * cols + x;
              const depth = (y - ridge[o]) / (rows * 0.1);
              // The side of a swell facing the sun is lit, the lee side falls into shade.
              const lit =
                0.78 + Math.max(-0.22, Math.min(0.22, slope[o] * 0.35));
              const far = 0.55 + 0.45 * (k / (LAYERS - 1));
              tone = (0.16 + 0.84 * Math.exp(-depth * 1.5)) * lit * far;
            }
            if (tone <= 0.02) continue;
            const q = Math.min(3.999, tone * 4);
            let level = Math.floor(q);
            if (q - level > BAYER_4[by + (x & 3)]) level++;
            if (level === 0) continue;
            const i = Math.min(3, level - 1);
            put(data, y * cols + x, tones[i], alphas[i]);
          }
        }
      });
    },
  };
}

/**
 * Faulty Terminal: a phosphor matrix of hex glyphs. Organic patches of the field breathe brighter
 * and dimmer, a luminous band sweeps slowly down, single cells flare now and then, and fine CRT
 * scanlines and a soft vignette sit over all of it.
 */
function terminalScene(): Scene {
  const GLYPHS = "0123456789ABCDEF".split("");
  const CELL_W = 10;
  const CELL_H = 14;
  const atlas = createGlyphAtlas(CELL_W, CELL_H, 11);
  let cols = 0;
  let rows = 0;
  let width = 0;
  let height = 0;
  let scan: CanvasPattern | null = null;
  return {
    resize(w, h) {
      width = w;
      height = h;
      cols = Math.ceil(w / CELL_W) + 1;
      rows = Math.ceil(h / CELL_H) + 1;
      const tile = document.createElement("canvas");
      tile.width = 1;
      tile.height = 3;
      const tctx = tile.getContext("2d");
      if (tctx) {
        tctx.fillStyle = "rgba(0,0,0,0.42)";
        tctx.fillRect(0, 2, 1, 1);
        scan = tctx.createPattern(tile, "repeat");
      }
    },
    draw(ctx, t, _dt, p) {
      const ink = mix(p.muted, p.accent, 0.82);
      const hot = p.dark
        ? mix(p.accent, [255, 255, 255], 0.4)
        : mix(p.accent, [0, 0, 0], 0.2);
      atlas.prepare(GLYPHS, [ink, p.accent, hot]);
      const peak = (p.dark ? 0.62 : 0.6) * p.gain;
      // The sweep takes ~24s at nominal speed and rests below the panel between passes.
      const bandY = ((t * 0.042) % 1.3) * rows - rows * 0.15;
      const bandW = Math.max(2, rows * 0.035);
      const flickerStep = Math.floor(t * 5);
      for (let y = 0; y < rows; y++) {
        const d = (y - bandY) / bandW;
        const band = d > -4 && d < 2 ? Math.exp(-d * d) * (d < 0 ? 1 : 0.5) : 0;
        const py = y * CELL_H;
        for (let x = 0; x < cols; x++) {
          const warp = fsin(y * 0.07 + t * 0.13) * 1.6;
          const n =
            0.5 +
            0.5 *
              (fsin(x * 0.14 + warp + t * 0.09) * 0.5 +
                fsin(y * 0.17 - t * 0.11 + x * 0.05) * 0.3 +
                fsin((x - y) * 0.06 + t * 0.07) * 0.2);
          // Phosphor patches: most of the field is dark, the patches glow.
          const patch = smoothstep(0.52, 0.95, n);
          const seed = hash(x * 92821 + y * 68917);
          // Each phosphor cell has its own strength, so a patch twinkles instead of reading as a slab.
          const cellGain = 0.45 + ((seed >>> 8) & 255) / 463;
          let b = patch * 0.95 * cellGain + band * 0.7;
          let ink = b > 0.7 ? 1 : 0;
          if (hash(seed ^ flickerStep) % 211 === 0) {
            b += 0.7;
            ink = 2;
          } else if (band > 0.45) {
            ink = 2;
          }
          if (b < 0.08) continue;
          // Glyphs turn over slowly, faster under the sweep.
          const turn = Math.floor(t * (0.35 + band * 6) + (seed & 15) * 0.37);
          const glyph = hash(seed + turn * 7919) & 15;
          ctx.globalAlpha = Math.min(1, peak * Math.min(1.2, b));
          atlas.draw(ctx, glyph, ink, x * CELL_W, py);
        }
      }
      ctx.globalAlpha = 1;
      // The sweep's own glow, a soft luminous wash trailing the band.
      const gy = bandY * CELL_H;
      const glow = ctx.createLinearGradient(
        0,
        gy - bandW * CELL_H * 3,
        0,
        gy + bandW * CELL_H,
      );
      glow.addColorStop(0, rgba(p.accent, 0));
      glow.addColorStop(0.75, rgba(p.accent, (p.dark ? 0.06 : 0.05) * p.gain));
      glow.addColorStop(1, rgba(p.accent, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(0, gy - bandW * CELL_H * 3, width, bandW * CELL_H * 4);
      // CRT scanlines and a vignette, cut out of what was drawn.
      ctx.globalCompositeOperation = "destination-out";
      if (scan) {
        ctx.fillStyle = scan;
        ctx.fillRect(0, 0, width, height);
      }
      const vignette = ctx.createRadialGradient(
        width / 2,
        height / 2,
        Math.min(width, height) * 0.45,
        width / 2,
        height / 2,
        Math.hypot(width, height) * 0.55,
      );
      vignette.addColorStop(0, "rgba(0,0,0,0)");
      vignette.addColorStop(1, "rgba(0,0,0,0.7)");
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, width, height);
      ctx.globalCompositeOperation = "source-over";
    },
  };
}

/**
 * Dark Veil: broad luminous sheets folding through a slowly warping space, with fine silk strands
 * running inside the folds. Colour drifts across the panel from the accent to the second hue, and
 * the brightest strands lift toward a pale, moonlit tint of it.
 */
function veilScene(): Scene {
  const field = createField(5, true);
  let aspect = 1;
  return {
    resize(w, h) {
      field.resize(w, h);
      aspect = w / Math.max(1, h);
    },
    draw(ctx, t, _dt, p) {
      const { cols, rows } = field;
      const peak = (p.dark ? 0.62 : 0.4) * p.gain;
      const [ar, ag, ab] = p.accent;
      const [sr, sg, sb] = p.secondary;
      const pale = p.dark
        ? mix(mix(p.accent, p.secondary, 0.5), [255, 255, 255], 0.6)
        : mix(mix(p.accent, p.secondary, 0.5), [0, 0, 0], 0.25);
      field.paint(ctx, (data) => {
        for (let y = 0; y < rows; y++) {
          const v = y / Math.max(1, rows - 1);
          const sway = 0.42 * fsin(v * 1.6 + t * 0.11);
          for (let x = 0; x < cols; x++) {
            const u = (x / Math.max(1, cols - 1)) * aspect;
            const wx = u + sway + 0.16 * fsin(v * 3.4 - t * 0.08 + u * 1.3);
            const wy =
              v + 0.3 * fsin(u * 1.2 - t * 0.09) + 0.08 * fsin(u * 3.3);
            // Broad sheets: the light in the folds.
            const f1 = 0.5 + 0.5 * fsin(wx * 1.25 + wy * 2.1 - t * 0.12);
            const f2 = 0.5 + 0.5 * fsin(wx * 0.75 - wy * 1.7 + t * 0.09 + 2);
            const sheet = f1 * f1 * f1 * 0.42 + f2 * f2 * f2 * f2 * 0.34;
            // Silk: thin strands that live inside the sheets.
            const s1 =
              (1 - Math.abs(fsin(wx * 3.3 + wy * 2.3 - t * 0.2))) ** 14;
            const s2 =
              (1 - Math.abs(fsin(wx * 2.5 - wy * 3.5 + t * 0.16 + 1))) ** 16;
            const silk = (s1 * 0.55 + s2 * 0.45) * (0.35 + sheet * 1.6);
            const total = sheet + silk;
            if (total < 0.03) continue;
            const blend = smoothstep(
              0.15,
              0.85,
              0.5 + 0.5 * fsin(wx * 1.1 + wy * 0.5 + t * 0.06 - 1),
            );
            const lift = Math.min(0.85, silk * 0.9);
            let r = ar + (sr - ar) * blend;
            let g = ag + (sg - ag) * blend;
            let b = ab + (sb - ab) * blend;
            r += (pale[0] - r) * lift;
            g += (pale[1] - g) * lift;
            b += (pale[2] - b) * lift;
            const o = (y * cols + x) * 4;
            data[o] = r;
            data[o + 1] = g;
            data[o + 2] = b;
            data[o + 3] = peak * Math.min(1, total) * 255;
          }
        }
      });
    },
  };
}

/**
 * Ferrofluid: six lobes of liquid metal orbit on slow Lissajous paths and merge. Inside the surface
 * each lobe is shaded as chrome (a diffuse body, environment bands that slide with the normal, a
 * hard specular and a bright rim); outside, the magnetic field is drawn as topographic contours
 * whose width is constant in pixels, so they never crowd into moiré near a lobe.
 */
function ferrofluidScene(): Scene {
  const field = createField(3, true);
  const BLOBS = [
    { r: 0.16, ax: 0.36, ay: 0.3, wx: 0.07, wy: 0.09, px: 0, py: 1.1 },
    { r: 0.12, ax: 0.3, ay: 0.36, wx: 0.09, wy: 0.06, px: 2.1, py: 0.4 },
    { r: 0.14, ax: 0.4, ay: 0.24, wx: 0.05, wy: 0.08, px: 4.2, py: 2.7 },
    { r: 0.09, ax: 0.24, ay: 0.38, wx: 0.11, wy: 0.07, px: 1.3, py: 5.1 },
    { r: 0.11, ax: 0.34, ay: 0.32, wx: 0.08, wy: 0.1, px: 3.6, py: 3.3 },
    { r: 0.07, ax: 0.42, ay: 0.4, wx: 0.12, wy: 0.05, px: 5.3, py: 0.9 },
  ];
  const n = BLOBS.length;
  const bx = new Float32Array(n);
  const by = new Float32Array(n);
  const br2 = new Float32Array(n);
  let unit = 1;
  // Light from the upper left, toward the viewer; the half vector for the specular.
  const L = [-0.48, -0.58, 0.66];
  const H = (() => {
    const hx = L[0];
    const hy = L[1];
    const hz = L[2] + 1;
    const m = Math.hypot(hx, hy, hz);
    return [hx / m, hy / m, hz / m];
  })();
  return {
    resize(w, h) {
      field.resize(w, h);
      unit = Math.max(1, Math.min(w, h));
    },
    draw(ctx, t, _dt, p) {
      const { cols, rows, cell } = field;
      const w = cols * cell;
      const h = rows * cell;
      for (let k = 0; k < n; k++) {
        const b = BLOBS[k];
        bx[k] = (w * 0.5 + Math.sin(t * b.wx + b.px) * b.ax * w) / unit;
        by[k] = (h * 0.5 + Math.cos(t * b.wy + b.py) * b.ay * h) / unit;
        br2[k] = b.r * b.r;
      }
      const sample = cell / unit;
      const peak = (p.dark ? 0.62 : 0.55) * p.gain;
      // Steel: the canvas lifted toward the ink; chrome bands pull toward the accent.
      const steelDeep = mix(p.bg, p.muted, p.dark ? 0.35 : 0.5);
      const steel = mix(p.bg, p.muted, p.dark ? 0.75 : 0.85);
      const shine = p.dark
        ? mix(p.accent, [255, 255, 255], 0.55)
        : mix(p.accent, [255, 255, 255], 0.15);
      const lineInk = mix(p.muted, p.accent, 0.55);
      field.paint(ctx, (data) => {
        for (let y = 0; y < rows; y++) {
          const fy = y * sample;
          for (let x = 0; x < cols; x++) {
            const fx = x * sample;
            let f = 0;
            let gx = 0;
            let gy = 0;
            for (let k = 0; k < n; k++) {
              const dx = fx - bx[k];
              const dy = fy - by[k];
              const d2 = dx * dx + dy * dy + 1e-4;
              const c = br2[k] / d2;
              f += c;
              const g = (2 * c) / d2;
              gx -= g * dx;
              gy -= g * dy;
            }
            const o = (y * cols + x) * 4;
            if (f >= 1) {
              // Shade the height h = 1 - 1/f: zero on the surface, rising to a smooth dome over
              // each core. Its slope, grad(f) / f², vanishes at a core where grad(f) itself blows up.
              const inv = 0.16 / (f * f);
              let nx = -gx * inv;
              let ny = -gy * inv;
              let nz = 1;
              const nm = Math.sqrt(nx * nx + ny * ny + 1);
              nx /= nm;
              ny /= nm;
              nz /= nm;
              const diffuse = Math.max(0, nx * L[0] + ny * L[1] + nz * L[2]);
              const nh = Math.max(0, nx * H[0] + ny * H[1] + nz * H[2]);
              const spec = nh ** 40;
              // Environment bands: a horizon reflected in curved chrome.
              const env = smoothstep(
                0.1,
                0.9,
                0.5 + 0.5 * fsin(ny * 5.5 + nx * 2.2 + 0.6),
              );
              const rim = 1 - smoothstep(1, 1.09, f);
              let r = steelDeep[0] + (steel[0] - steelDeep[0]) * diffuse;
              let g = steelDeep[1] + (steel[1] - steelDeep[1]) * diffuse;
              let b = steelDeep[2] + (steel[2] - steelDeep[2]) * diffuse;
              const e = env * 0.45;
              r += (p.accent[0] - r) * e;
              g += (p.accent[1] - g) * e;
              b += (p.accent[2] - b) * e;
              const s = Math.min(1, spec * 1.4 + rim);
              r += (shine[0] - r) * s;
              g += (shine[1] - g) * s;
              b += (shine[2] - b) * s;
              data[o] = r;
              data[o + 1] = g;
              data[o + 2] = b;
              data[o + 3] = peak * (0.7 + 0.3 * Math.max(s, diffuse)) * 255;
              continue;
            }
            if (f < 0.08) continue;
            // Contours of log(f), so rings space evenly from the surface outward.
            const level = Math.log(f) * 3.2;
            const frac = level - Math.floor(level);
            const dl = Math.min(frac, 1 - frac);
            const step = (Math.sqrt(gx * gx + gy * gy) / f) * 3.2 * sample;
            const px = dl / Math.max(1e-4, step);
            const line =
              (1 - smoothstep(0.35, 1.1, px)) *
              (1 - smoothstep(0.22, 0.45, step));
            const halo = smoothstep(0.35, 1, f) * 0.22;
            const fade = smoothstep(0.08, 0.5, f);
            const total = (line * 0.75 + halo) * fade;
            if (total < 0.02) continue;
            data[o] = lineInk[0];
            data[o + 1] = lineInk[1];
            data[o + 2] = lineInk[2];
            data[o + 3] = peak * 0.8 * total * 255;
          }
        }
      });
    },
  };
}

/**
 * Gradient ASCII: a domain-warped harmonic density field rendered through ` .,:;+*?%S#@`, its ink
 * sliding across the accent and the second hue in broad, slowly turning bands.
 */
function gradientAsciiScene(): Scene {
  const RAMP = ".,:;+*?%S#@".split("");
  const CELL_W = 11;
  const CELL_H = 15;
  const STEPS = 14;
  const atlas = createGlyphAtlas(CELL_W, CELL_H, 12);
  // Denser glyphs are also brighter: the density k a glyph stands for, mapped to its opacity.
  const GLYPH_ALPHA = RAMP.map(
    (_, g) => 0.3 + 0.7 * ((g + 0.5) / RAMP.length) ** (1 / 1.5),
  );
  let cols = 0;
  let rows = 0;
  return {
    resize(w, h) {
      cols = Math.ceil(w / CELL_W) + 1;
      rows = Math.ceil(h / CELL_H) + 1;
    },
    draw(ctx, t, _dt, p) {
      const inks: Rgb[] = [];
      for (let i = 0; i < STEPS; i++) {
        inks.push(mix(p.accent, p.secondary, i / (STEPS - 1)));
      }
      atlas.prepare(RAMP, inks, GLYPH_ALPHA);
      ctx.globalAlpha = Math.min(1, (p.dark ? 0.5 : 0.46) * p.gain);
      const spanX = 3.4 / Math.max(1, cols);
      const spanY = 1.3 / Math.max(1, rows);
      for (let y = 0; y < rows; y++) {
        const qy = fsin(y * 0.16 - t * 0.23);
        for (let x = 0; x < cols; x++) {
          const q = fsin(x * 0.1 + t * 0.3) + qy;
          const v =
            fsin(x * 0.075 + q * 1.1 + t * 0.17) * 0.42 +
            fsin(y * 0.12 - q * 0.85 - t * 0.21) * 0.33 +
            fsin((x + y * 1.4) * 0.045 + t * 0.11) * 0.25;
          const k = smoothstep(0.46, 1, 0.5 + 0.5 * v);
          if (k <= 0.1) continue;
          const glyph = Math.min(
            RAMP.length - 1,
            Math.floor(k ** 1.5 * RAMP.length),
          );
          // The hue sweeps the whole panel, accent at one side, second hue at the other.
          const g =
            0.5 + 0.5 * fsin(x * spanX - y * spanY + q * 0.22 + t * 0.07 - 1.6);
          atlas.draw(
            ctx,
            glyph,
            Math.min(STEPS - 1, Math.floor(g * STEPS)),
            x * CELL_W,
            y * CELL_H,
          );
        }
      }
      ctx.globalAlpha = 1;
    },
  };
}

/** Tokyo Night's fixed side hues, tuned per mode: a cyan and a rare warm coral. */
const TOKYO_CYAN = { dark: [125, 207, 255], light: [14, 116, 168] } as const;
const TOKYO_CORAL = { dark: [247, 118, 142], light: [196, 64, 92] } as const;

/**
 * Tokyo LEDs: a night skyline seen from a high window. Quiet vertical building bands rise from the
 * foot of the panel, their faces dotted with crisp 2px micro-LED windows that breathe slowly in
 * blue, violet and cyan; a few rooftop beacons and the odd window glow a warm coral, with a whisper
 * of bloom. Everything snaps to a 2px grid, so at 1.5× DPR each LED is an exact 3px square.
 *
 * The city is built once per size from a hash, so a resize keeps the same skyline; a frame is one
 * pass that sorts the lit LEDs into a few (hue × brightness) buckets, then one `fill` per bucket.
 */
function tokyoLedsScene(): Scene {
  const PITCH_X = 8;
  const PITCH_Y = 10;
  const LED = 2;
  const LEVELS = 8;
  const HUES = 4; // accent blue, violet, cyan, coral
  const CORAL = 3;
  type Building = { x: number; w: number; top: number };
  let buildings: Building[] = [];
  let count = 0;
  let lx = new Int16Array(0);
  let ly = new Int16Array(0);
  let hue = new Uint8Array(0);
  let phase = new Float32Array(0);
  let rate = new Float32Array(0);
  let base = new Float32Array(0);
  /** Indices of the coral LEDs, the only ones that bloom. */
  let corals: number[] = [];
  const buckets: Int32Array[] = [];
  const fill = new Int32Array(HUES * LEVELS);
  let width = 0;
  let height = 0;
  let styles: string[] = [];
  let styleKey = "";
  const bloom = document.createElement("canvas");
  bloom.width = bloom.height = 48;

  const snap = (v: number) => Math.round(v / 2) * 2;

  return {
    resize(w, h) {
      width = w;
      height = h;
      buildings = [];
      let x = -snap(10 + (hash(7) % 30));
      for (let i = 0; x < w; i++) {
        const r = hash(i * 7349 + 11);
        const bw = snap(36 + (r % 104));
        const gap = snap(6 + ((r >>> 8) % 16));
        // Taller toward the edges, lower behind the reading column.
        const edge = Math.abs((x + bw / 2) / Math.max(1, w) - 0.5) * 2;
        const tall = 0.2 + 0.36 * edge + (((r >>> 16) % 1000) / 1000) * 0.3;
        buildings.push({ x, w: bw, top: snap(h * (1 - Math.min(0.86, tall))) });
        x += bw + gap;
      }
      const xs: number[] = [];
      const ys: number[] = [];
      const hs: number[] = [];
      const ps: number[] = [];
      const rs: number[] = [];
      const bs: number[] = [];
      corals = [];
      buildings.forEach((b, bi) => {
        const r0 = hash(bi * 9157 + 3);
        // Each tower has its own window rhythm and its own lean toward one hue.
        const lean = r0 % 3;
        const litRate = 0.12 + ((r0 >>> 4) % 100) / 600;
        for (let y = b.top + 8; y < h - 4; y += PITCH_Y) {
          for (let wx = b.x + 6; wx < b.x + b.w - 6; wx += PITCH_X) {
            const r = hash(wx * 73856093 + y * 19349663);
            if ((r % 1000) / 1000 > litRate) continue;
            const pick = (r >>> 10) % 100;
            const hIndex =
              pick < 1
                ? CORAL
                : pick < 56
                  ? lean
                  : pick < 78
                    ? (lean + 1) % 3
                    : (lean + 2) % 3;
            if (hIndex === CORAL) corals.push(xs.length);
            xs.push(wx);
            ys.push(y);
            hs.push(hIndex);
            ps.push(((r >>> 17) % 628) / 100);
            rs.push(0.18 + ((r >>> 5) % 100) / 220);
            bs.push(0.4 + ((r >>> 12) % 100) / 166);
          }
        }
        // A rooftop beacon on the taller towers.
        if (b.top < h * 0.55 && r0 % 3 === 0) {
          corals.push(xs.length);
          xs.push(snap(b.x + b.w / 2) - LED / 2);
          ys.push(b.top - 4);
          hs.push(CORAL);
          ps.push((r0 % 628) / 100);
          rs.push(0.35);
          bs.push(1);
        }
      });
      count = xs.length;
      lx = Int16Array.from(xs);
      ly = Int16Array.from(ys);
      hue = Uint8Array.from(hs);
      phase = Float32Array.from(ps);
      rate = Float32Array.from(rs);
      base = Float32Array.from(bs);
      for (let b = 0; b < HUES * LEVELS; b++)
        buckets[b] = new Int32Array(count);
    },
    draw(ctx, t, _dt, p) {
      const mode = p.dark ? "dark" : "light";
      const inks: Rgb[] = [
        p.accent,
        p.secondary,
        TOKYO_CYAN[mode],
        TOKYO_CORAL[mode],
      ];
      const peak = Math.min(1, (p.dark ? 0.78 : 0.6) * p.gain);
      const key = `${inks.map(hex).join(",")}|${peak.toFixed(3)}`;
      if (key !== styleKey) {
        styleKey = key;
        styles = [];
        for (let hI = 0; hI < HUES; hI++) {
          for (let l = 0; l < LEVELS; l++) {
            styles.push(rgba(inks[hI], (peak * (l + 1)) / LEVELS));
          }
        }
        const bctx = bloom.getContext("2d");
        if (bctx) {
          bctx.clearRect(0, 0, 48, 48);
          const g = bctx.createRadialGradient(24, 24, 0, 24, 24, 24);
          g.addColorStop(0, rgba(inks[CORAL], p.dark ? 0.5 : 0.3));
          g.addColorStop(0.35, rgba(inks[CORAL], p.dark ? 0.14 : 0.08));
          g.addColorStop(1, rgba(inks[CORAL], 0));
          bctx.fillStyle = g;
          bctx.fillRect(0, 0, 48, 48);
        }
      }
      // The towers: faint vertical bands, a shade off the canvas, fading up into the sky.
      const body = mix(p.muted, p.accent, 0.3);
      const bodyAlpha = (p.dark ? 0.05 : 0.06) * Math.min(1.6, p.gain);
      for (const b of buildings) {
        const g = ctx.createLinearGradient(0, b.top, 0, height);
        g.addColorStop(0, rgba(body, bodyAlpha * 0.35));
        g.addColorStop(1, rgba(body, bodyAlpha));
        ctx.fillStyle = g;
        ctx.fillRect(b.x, b.top, b.w, height - b.top);
      }
      // A low haze along the street, a breath of the accent.
      const haze = ctx.createLinearGradient(0, height * 0.7, 0, height);
      haze.addColorStop(0, rgba(p.accent, 0));
      haze.addColorStop(
        1,
        rgba(p.accent, (p.dark ? 0.05 : 0.035) * Math.min(1.6, p.gain)),
      );
      ctx.fillStyle = haze;
      ctx.fillRect(0, height * 0.7, width, height * 0.3);

      fill.fill(0);
      for (let i = 0; i < count; i++) {
        const s = 0.5 + 0.5 * fsin(t * rate[i] + phase[i]);
        const v = base[i] * (0.3 + 0.7 * s * s);
        const l = Math.min(LEVELS - 1, Math.floor(v * LEVELS));
        if (l <= 0) continue;
        const bucket = hue[i] * LEVELS + l;
        buckets[bucket][fill[bucket]++] = i;
      }
      for (let bucket = 0; bucket < HUES * LEVELS; bucket++) {
        const n = fill[bucket];
        if (!n) continue;
        const list = buckets[bucket];
        ctx.fillStyle = styles[bucket];
        ctx.beginPath();
        for (let k = 0; k < n; k++) {
          const i = list[k];
          ctx.rect(lx[i], ly[i], LED, LED);
        }
        ctx.fill();
      }
      // The coral pinpoints' bloom, drawn from one cached sprite.
      for (const i of corals) {
        const s = 0.5 + 0.5 * fsin(t * rate[i] + phase[i]);
        ctx.globalAlpha = Math.min(1, peak * s * s * base[i]);
        ctx.drawImage(
          bloom,
          lx[i] + LED / 2 - 12,
          ly[i] + LED / 2 - 12,
          24,
          24,
        );
      }
      ctx.globalAlpha = 1;
    },
  };
}

/* ------------------------------------------------------------------------------------------------
 * Legacy glyph scenes
 * ---------------------------------------------------------------------------------------------- */

/** A slow interference field in muted ink: crests a shade firmer, troughs gone. */
function waveScene(): Scene {
  const RAMP = ["·", ":", "-", "=", "+", "*"];
  const CELL_W = 14;
  const CELL_H = 18;
  let cols = 0;
  let rows = 0;
  return {
    resize(w, h) {
      cols = Math.ceil(w / CELL_W) + 1;
      rows = Math.ceil(h / CELL_H) + 1;
    },
    draw(ctx, t, _dt, p) {
      ctx.font = `12px ${MONO}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const peak = (p.dark ? 0.09 : 0.07) * p.gain;
      // Muted ink with only a breath of the accent, so the field reads as grain, not colour.
      ctx.fillStyle = hex(mix(p.muted, p.accent, 0.12));
      const cx = cols / 2;
      const cy = rows / 2;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const v =
            Math.sin(x * 0.11 + t * 0.4) +
            Math.sin(y * 0.16 - t * 0.3) +
            Math.sin((x + y) * 0.06 + t * 0.22) +
            Math.sin(Math.hypot(x - cx, y - cy) * 0.12 - t * 0.36);
          const n = (v + 4) / 8; // 0..1
          if (n < 0.45) continue;
          const k = (n - 0.45) / 0.55;
          const glyph =
            RAMP[Math.min(RAMP.length - 1, Math.floor(k * RAMP.length))];
          ctx.globalAlpha = (0.012 + k * k * peak) * 1;
          ctx.fillText(glyph, x * CELL_W, y * CELL_H);
        }
      }
      ctx.globalAlpha = 1;
    },
  };
}

/** Sparse falling glyph columns at two depths, in muted ink: a quiet drift, no glow. */
function rainScene(): Scene {
  const GLYPHS = ["0", "1", "·", ":", "+", "∘"];
  type Layer = {
    cell: number;
    font: number;
    density: number;
    speed: [number, number];
    alpha: number;
  };
  const LAYERS: Layer[] = [
    {
      cell: 13,
      font: 11,
      density: 0.16,
      speed: [0.7, 1.5],
      alpha: 0.55,
    },
    {
      cell: 20,
      font: 15,
      density: 0.1,
      speed: [1.1, 2.4],
      alpha: 1,
    },
  ];
  type Drop = {
    layer: number;
    col: number;
    active: boolean;
    y: number;
    speed: number;
    length: number;
    wait: number;
    seed: number;
  };
  let drops: Drop[] = [];
  const rowsOf = [0, 0];
  const spawn = (d: Drop, initial: boolean) => {
    const L = LAYERS[d.layer];
    d.speed = L.speed[0] + Math.random() * (L.speed[1] - L.speed[0]); // cells per second
    d.length = 7 + Math.floor(Math.random() * 12);
    d.wait = initial ? Math.random() * 5 : 0.5 + Math.random() * 6;
    d.y = initial ? Math.random() * rowsOf[d.layer] : -1;
    d.seed = Math.floor(Math.random() * 1e6);
  };
  return {
    resize(w, h) {
      const next: Drop[] = [];
      LAYERS.forEach((L, layer) => {
        rowsOf[layer] = Math.ceil(h / L.cell) + 1;
        const cols = Math.ceil(w / L.cell);
        for (let col = 0; col < cols; col++) {
          const old = drops.find((d) => d.layer === layer && d.col === col);
          if (old) {
            next.push(old);
            continue;
          }
          const d: Drop = {
            layer,
            col,
            active: Math.random() < L.density,
            y: 0,
            speed: 0,
            length: 0,
            wait: 0,
            seed: 0,
          };
          spawn(d, true);
          next.push(d);
        }
      });
      drops = next;
    },
    draw(ctx, t, dt, p) {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const peak = (p.dark ? 0.08 : 0.06) * p.gain;
      const ink = mix(p.muted, p.accent, 0.12);
      // The leading glyph is only a step firmer than its tail.
      const head = p.dark
        ? mix(ink, [255, 255, 255], 0.25)
        : mix(ink, [0, 0, 0], 0.15);
      for (let layer = 0; layer < LAYERS.length; layer++) {
        const L = LAYERS[layer];
        const rows = rowsOf[layer];
        ctx.font = `${L.font}px ${MONO}`;
        for (const d of drops) {
          if (d.layer !== layer || !d.active) continue;
          if (d.wait > 0) {
            d.wait -= dt;
            continue;
          }
          d.y += d.speed * dt;
          if (d.y - d.length > rows) {
            spawn(d, false);
            continue;
          }
          const top = Math.floor(d.y);
          const x = d.col * L.cell + L.cell / 2;
          for (let j = d.length - 1; j >= 0; j--) {
            const row = top - j;
            if (row < 0 || row >= rows) continue;
            // Glyphs flicker slowly: each cell re-rolls about twice a second.
            const pick =
              hash(d.seed + row * 7919 + Math.floor(t * 2 + row * 0.37)) %
              GLYPHS.length;
            const y = row * L.cell + L.cell / 2;
            const fade = j === 0 ? 1.25 : Math.exp((-3.4 * j) / d.length);
            ctx.fillStyle = rgba(j === 0 ? head : ink, peak * L.alpha * fade);
            ctx.fillText(GLYPHS[pick], x, y);
          }
        }
      }
    },
  };
}
