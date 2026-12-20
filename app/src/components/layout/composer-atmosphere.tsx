import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type ComposerChrome, useAtmosphere } from "@/lib/settings/backdrop";
import "./atmosphere.css";

/** The composer's corner radius (`COMPOSER_SURFACE`'s `rounded-[26px]`): the cap follows it. */
const RADIUS = 26;
/** How far above the rim the SVG reaches, for the tallest mound and the glints. */
const HEADROOM = 15;

/**
 * The atmosphere's play on the composer: a drift of snow on the rim with a light fall just above
 * it, or a quiet terminal lip. This is the only place winter snow falls; the chat stays clean.
 *
 * Mount it as the LAST child of a `relative` wrapper around the composer `<form>`, not inside it:
 * the hero form clips with `overflow-hidden`, and the snow has to sit above its top edge. It never
 * takes a click (`pointer-events: none`) and renders nothing at all when the slot is `"none"`.
 */
export function ComposerAtmosphere() {
  const { composerChrome } = useAtmosphere();
  if (composerChrome === "none") return null;
  return <ChromeLayer chrome={composerChrome} />;
}

function ChromeLayer({ chrome }: { chrome: Exclude<ComposerChrome, "none"> }) {
  return (
    <div aria-hidden className="composer-atmosphere" data-chrome={chrome}>
      {chrome === "snow-cap" ? (
        <>
          <SnowBand />
          <SnowCap />
        </>
      ) : null}
      {chrome === "ascii-lip" ? (
        <>
          <div className="atmo-lip-line">
            <div className="atmo-lip-head" />
          </div>
          <span className="atmo-lip-tick" data-side="l" />
          <span className="atmo-lip-tick" data-side="r" />
        </>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Snow band: a few flakes drifting down onto the cap, in a short masked strip above the composer
 * ---------------------------------------------------------------------------------------------- */

const SNOW_FRAME_MS = 1000 / 30;
const SNOW_MAX_DPR = 2;

type Flake = {
  x: number;
  y: number;
  r: number;
  alpha: number;
  speed: number;
  sway: number;
  freq: number;
  phase: number;
};

function SnowBand() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let dark = document.documentElement.classList.contains("dark");
    let flakes: Flake[] = [];
    let w = 0;
    let h = 0;
    let raf = 0;
    let last = 0;
    let t = 0;

    const make = (initial: boolean): Flake => ({
      x: Math.random() * w,
      y: initial ? Math.random() * h : -4,
      r: 0.7 + Math.random() * 1.1,
      alpha: 0.35 + Math.random() * 0.45,
      speed: 7 + Math.random() * 9,
      sway: 3 + Math.random() * 6,
      freq: 0.3 + Math.random() * 0.5,
      phase: Math.random() * Math.PI * 2,
    });

    const paint = () => {
      if (!w || !h) return;
      ctx.clearRect(0, 0, w, h);
      // White on dark; on a light canvas white vanishes, so the flakes take a cool slate blue.
      ctx.fillStyle = dark ? "#ffffff" : "#8aa4c8";
      for (const f of flakes) {
        const x = f.x + Math.sin(t * f.freq + f.phase) * f.sway;
        ctx.globalAlpha = f.alpha * (dark ? 0.85 : 0.7);
        ctx.beginPath();
        ctx.arc(x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    const step = (dt: number) => {
      for (const f of flakes) {
        f.y += f.speed * dt;
        if (f.y > h + 4) Object.assign(f, make(false));
      }
    };

    const frame = (now: number) => {
      raf = 0;
      if (last && now - last < SNOW_FRAME_MS) {
        schedule();
        return;
      }
      const dt = last ? Math.min((now - last) / 1000, 0.25) : 0;
      last = now;
      t += dt;
      step(dt);
      paint();
      schedule();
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

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, SNOW_MAX_DPR);
      w = Math.max(1, Math.round(rect.width));
      h = Math.max(1, Math.round(rect.height));
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // About one flake per 26px of composer: a light fall, never a flurry.
      const count = Math.min(48, Math.round(w / 26));
      flakes = flakes.slice(0, count);
      while (flakes.length < count) flakes.push(make(true));
      paint();
    };

    const refresh = () => {
      if (reduced.matches) {
        stop();
        paint();
      } else {
        schedule();
      }
    };

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);
    const themeObserver = new MutationObserver(() => {
      dark = document.documentElement.classList.contains("dark");
      paint();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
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
      resizeObserver.disconnect();
      themeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      reduced.removeEventListener("change", refresh);
    };
  }, []);

  return <canvas aria-hidden className="atmo-snowfall" ref={ref} />;
}

/* ------------------------------------------------------------------------------------------------
 * Snow cap
 * ---------------------------------------------------------------------------------------------- */

function SnowCap() {
  const ref = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(0);
  const uid = useId().replace(/:/g, "");

  useLayoutEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const measure = () =>
      setWidth(Math.round(el.getBoundingClientRect().width));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cap = useMemo(() => (width > 80 ? snowCap(width) : null), [width]);
  const height = HEADROOM + RADIUS;

  return (
    <svg
      aria-hidden
      className="atmo-snow"
      height={height}
      ref={ref}
      style={{ top: -HEADROOM, ["--atmo-w" as string]: `${width}px` }}
      viewBox={`0 ${-HEADROOM} ${Math.max(width, 1)} ${height}`}
      width={Math.max(width, 1)}
    >
      {cap ? (
        <>
          <defs>
            <linearGradient
              id={`${uid}-fill`}
              x1="0"
              x2="0"
              y1="-8"
              y2="6"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0" stopColor="var(--snow-top)" />
              <stop offset="1" stopColor="var(--snow-body)" />
            </linearGradient>
            <linearGradient id={`${uid}-sheen`} x1="0" x2="1" y1="0" y2="0">
              <stop offset="0" stopColor="var(--snow-sheen)" stopOpacity="0" />
              <stop
                offset="0.5"
                stopColor="var(--snow-sheen)"
                stopOpacity="0.95"
              />
              <stop offset="1" stopColor="var(--snow-sheen)" stopOpacity="0" />
            </linearGradient>
            <clipPath id={`${uid}-clip`}>
              <path d={cap.body} />
            </clipPath>
          </defs>
          {/* The cool underside: the same drift, dropped a little and tinted ice blue. */}
          <path
            className="atmo-snow-shade"
            d={cap.body}
            transform="translate(0 1.6)"
          />
          <path d={cap.body} fill={`url(#${uid}-fill)`} />
          {/* Inner hollows, so the drift reads as heaped, not as a flat strip. */}
          <path className="atmo-snow-hollow" d={cap.hollows} />
          <path className="atmo-snow-crest" d={cap.crest} />
          <g clipPath={`url(#${uid}-clip)`}>
            <rect
              className="atmo-snow-sheen"
              fill={`url(#${uid}-sheen)`}
              height={HEADROOM + 12}
              width={90}
              x={-90}
              y={-HEADROOM}
            />
          </g>
          {cap.glints.map(([x, y], i) => (
            <path
              className="atmo-snow-glint"
              d={`M${x} ${y - 2.6}Q${x + 0.45} ${y - 0.45} ${x + 2.6} ${y}Q${x + 0.45} ${y + 0.45} ${x} ${y + 2.6}Q${x - 0.45} ${y + 0.45} ${x - 2.6} ${y}Q${x - 0.45} ${y - 0.45} ${x} ${y - 2.6}Z`}
              key={`${x}-${y}`}
              style={{ animationDelay: `${i * 1.7}s` }}
            />
          ))}
        </>
      ) : null}
    </svg>
  );
}

/** Seeded so the drift keeps its shape across renders and only reflows when the width changes. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothstep(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

type Pt = readonly [number, number];

/** Catmull-Rom through the points, as cubic Béziers: a smooth line with no visible joints. */
function smooth(points: Pt[], move = true): string {
  let d = move
    ? `M${points[0][0]} ${points[0][1]}`
    : `L${points[0][0]} ${points[0][1]}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += `C${c1x.toFixed(2)} ${c1y.toFixed(2)} ${c2x.toFixed(2)} ${c2y.toFixed(2)} ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`;
  }
  return d;
}

/**
 * A drift lying along the composer's top edge. The underside follows the rim (including the curve
 * of both corners); the top heaps into uneven mounds; the drift thins to nothing down each corner,
 * and a few soft drips hang just over the edge.
 */
function snowCap(width: number) {
  const rand = rng(0x5eed + Math.round(width / 40));
  const R = RADIUS;
  const edge = (x: number) => {
    if (x < R) return R - Math.sqrt(R * R - (R - x) ** 2);
    if (x > width - R) return R - Math.sqrt(R * R - (x - (width - R)) ** 2);
    return 0;
  };
  const x0 = 4;
  const x1 = width - 4;
  const taper = (x: number) =>
    smoothstep(x0, R + 10, x) * smoothstep(x0, R + 10, width - x);

  // Rolling mounds: three octaves of sines plus a few broad heaps.
  const waves = [
    { len: 140 + rand() * 60, amp: 1.6, ph: rand() * 6.28 },
    { len: 52 + rand() * 20, amp: 0.9, ph: rand() * 6.28 },
    { len: 19 + rand() * 7, amp: 0.45, ph: rand() * 6.28 },
  ];
  const heaps = Array.from(
    { length: Math.max(2, Math.round(width / 220)) },
    () => ({
      at: R + rand() * (width - 2 * R),
      w: 26 + rand() * 40,
      amp: 1.8 + rand() * 2.2,
    }),
  );
  const drips = Array.from(
    { length: Math.max(2, Math.round(width / 160)) },
    () => ({
      at: R + 14 + rand() * (width - 2 * R - 28),
      w: 2.4 + rand() * 2.4,
      amp: 1.6 + rand() * 2.4,
    }),
  );

  const thickness = (x: number) => {
    let n = 5;
    for (const w of waves)
      n += Math.sin((x / w.len) * Math.PI * 2 + w.ph) * w.amp;
    for (const h of heaps) n += h.amp * Math.exp(-(((x - h.at) / h.w) ** 2));
    return Math.max(0.6, n) * taper(x);
  };
  const hang = (x: number) => {
    let n = 1.4;
    for (const d of drips) n += d.amp * Math.exp(-(((x - d.at) / d.w) ** 2));
    return n * taper(x);
  };

  const step = 3;
  const top: Pt[] = [];
  const bottom: Pt[] = [];
  for (let x = x0; x <= x1 + 0.01; x += step) {
    const e = edge(x);
    top.push([x, e - thickness(x)]);
    bottom.push([x, e + hang(x)]);
  }
  if (top[top.length - 1][0] < x1) {
    top.push([x1, edge(x1) - thickness(x1)]);
    bottom.push([x1, edge(x1) + hang(x1)]);
  }

  const body = `${smooth(top)}${smooth([...bottom].reverse(), false)}Z`;
  const crest = smooth(top.filter((p) => taper(p[0]) > 0.35));

  // Hollows: short soft strokes just under the crest where the mounds dip.
  let hollows = "";
  for (let i = 2; i < top.length - 2; i++) {
    const [x, y] = top[i];
    if (taper(x) < 0.9) continue;
    const dip = top[i - 2][1] < y && top[i + 2][1] < y;
    if (dip && rand() < 0.3) {
      hollows += `M${(x - 7).toFixed(1)} ${(y + 2.2).toFixed(1)}Q${x} ${(y + 3.4).toFixed(1)} ${(x + 7).toFixed(1)} ${(y + 2.2).toFixed(1)}`;
    }
  }

  // A few glints resting on the highest points.
  const peaks = top
    .filter((p, i) => i > 0 && i < top.length - 1 && taper(p[0]) > 0.95)
    .filter(
      (p, i, arr) =>
        (arr[i - 1]?.[1] ?? 99) > p[1] && (arr[i + 1]?.[1] ?? 99) > p[1],
    )
    .sort((a, b) => a[1] - b[1])
    .slice(0, 4)
    .map(([x, y]) => [Math.round(x), +(y - 1.2).toFixed(1)] as const);

  return { body, crest, hollows, glints: peaks };
}
