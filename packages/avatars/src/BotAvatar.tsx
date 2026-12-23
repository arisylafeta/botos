"use client";

import {
  type CSSProperties,
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AvatarTheme,
  DEFAULT_EYEWEAR,
  DEFAULT_TOPPER,
  type EyewearId,
  renderEyewear,
  renderTopper,
  type TopperId,
} from "./bot/accessories";
import { type Block, blockAt, defaultCycle, offsetOf } from "./bot/cycles";
import { NOTIF_BLUE } from "./bot/decor";
import { BotEngine, type BotFrame } from "./bot/engine";
import {
  type BotExpression,
  DEFAULT_EXPRESSION,
  EXPRESSION_BY_ID,
} from "./bot/expressions";
import {
  DEFAULT_FACE_STYLE,
  type FaceStyleId,
  REST_GAZE,
  renderFaceLayer,
} from "./bot/face";
import {
  DEFAULT_FINISH,
  type FinishId,
  normalizeFinish,
  renderBodySurface,
  renderFinishDefs,
} from "./bot/finishes";
import { followTarget, type GazeScript, TURN_TIME } from "./bot/gaze";
import { clamp, easings } from "./bot/math";
import { DEMI_VIEWBOX, RAYON } from "./bot/repere";
import { type AgentStatus, statusToCycle } from "./bot/seed";
import {
  COLOR_BY_ID,
  DEFAULT_COLOR,
  DEFAULT_SHAPE,
  mixHex,
  SHAPE_BY_ID,
} from "./bot/skins";
import { STATE_BY_ID, type StateId } from "./bot/states";

/**
 * Props for the animated BotOS SVG avatar (`BotAvatar` / `BloubBot`).
 *
 * Two common modes:
 * - **Live** — omit `frozenAt`; the bot advances with `requestAnimationFrame`
 *   unless `prefers-reduced-motion: reduce` is active.
 * - **Still** — set `frozenAt` to a time in seconds; no RAF loop. Used for
 *   thumbnails, SSR, and deterministic exports (`sample(t)` is pure).
 */
export type BotAvatarProps = {
  /**
   * Side length of the square SVG, in CSS pixels.
   * Below 24px, fine details auto-simplify for crisp thumbnails.
   * @default 320
   */
  size?: number;

  /**
   * Body shape id from the skin catalog (`SHAPES` / `ShapeId`).
   * Unknown ids fall back to the circular silhouette.
   * @default DEFAULT_SHAPE (`"cercle"`)
   */
  shape?: string;

  /**
   * Fill color id from the skin catalog (`COLORS` / `ColorId`) or a raw hex color.
   * Unknown ids fall back to near-black ink.
   * @default DEFAULT_COLOR (`"encre"`)
   */
  color?: string;

  /**
   * Pure-vector surface finish (`"matte-3d" | "flat"`).
   * Rendered with zero SVG `<filter>` elements for 60fps Safari performance.
   * A legacy `"liquid-glass"` value renders as `"matte-3d"`.
   * @default DEFAULT_FINISH (`"matte-3d"`)
   */
  finish?: FinishId;

  /**
   * Face rendering style (`"oval" | "kaomoji" | "terminal" | "glossy"`).
   * @default DEFAULT_FACE_STYLE (`"oval"`)
   */
  faceStyle?: FaceStyleId;

  /**
   * Resting face expression id (`EXPRESSIONS` / `ExpressionId`).
   * Applied on idle / `baseFace` states; animated states keep their own faces.
   * @default DEFAULT_EXPRESSION (`"neutre"`)
   */
  expression?: string;

  /**
   * Optional override for face ink color (CSS hex).
   * Defaults to automatic high-contrast ink derived from the body color luminance.
   */
  inkColor?: string;

  /**
   * Gaze-tracked eyewear accessory (`"none" | "shades" | "round-glasses" | "square-glasses" | "visor" | "dollar-glasses"`).
   * @default DEFAULT_EYEWEAR (`"none"`)
   */
  eyewear?: EyewearId;

  /**
   * Top-contour accessory (`"none" | "beanie" | "crown" | "halo" | "sprout" | "headphones" | "tuft" | "antenna" | "santa-hat"`).
   * Anchored to the live crown of the body, so it tilts, bobs and squashes with the bot.
   * @default DEFAULT_TOPPER (`"none"`)
   */
  topper?: TopperId;

  /**
   * Active UI theme (`"light" | "dark"`), used by dark-mode accessories.
   * @default "light"
   */
  theme?: AvatarTheme;

  /**
   * When `true` and `theme === "dark"`, auto-equips eyewear.
   * @default false
   */
  darkModeGlasses?: boolean;

  /**
   * High-level BotOS agent lifecycle status (`"idle" | "thinking" | "working" | "dancing" | "speaking" | "error" | "sleeping"`).
   * Automatically maps to a live animation cycle when `cycle` is not explicitly passed.
   */
  agentStatus?: AgentStatus;

  /**
   * Background color behind the bot (CSS color).
   * Tints depth fog on decorative particles via `mixHex`.
   * @default `"#f9f9f9"`
   */
  paper?: string;

  /**
   * Accessible name for the root SVG (`role="img"`).
   * @default `"Animated bot avatar"`
   */
  "aria-label"?: string;

  /**
   * Freeze rendering at this time (seconds since the current state started).
   * Disables the animation loop; the frame is reproducible pixel-for-pixel.
   * Omit for live playback.
   */
  frozenAt?: number;

  /**
   * Override `prefers-reduced-motion` detection.
   * When `true` (and `frozenAt` is unset), pauses the RAF loop on a calm frame.
   */
  reducedMotion?: boolean;

  /**
   * Playback montage: ordered blocks (`state` + `duration`).
   * When omitted, uses `statusToCycle(agentStatus)` or `defaultCycle().blocks`.
   */
  cycle?: Block[];

  /**
   * When `true`, eyes smoothly track the pointer; the body leans after them a beat later.
   * Ignored while `frozenAt` is set or reduced motion is active.
   * @default false
   */
  follow?: boolean;

  /**
   * Scripted look evaluated each frame as `(tSeconds) => Look`.
   * `null` leaves pose / follow in charge.
   * @default null
   */
  gaze?: GazeScript | null;

  /**
   * Controlled index of the current block in `cycle`.
   * @default 0
   */
  block?: number;

  /** Called when playback advances (or seeks) to another block index. */
  onBlockChange?: (block: number) => void;

  /**
   * Controlled animation state id (`StateId`).
   * In the player this mirrors the active block; tiles pass a fixed state.
   * @default `"idle"`
   */
  state?: StateId;

  /** Called when the engine switches state (block change or external seek). */
  onStateChange?: (state: StateId) => void;

  /**
   * When `true`, the cycle advances through blocks on the clock.
   * When `false`, the current block holds (eyes / idle motion may still run).
   * Defaults to `true` when `agentStatus` is supplied, otherwise `false`.
   */
  playing?: boolean;

  /** Reserved for controlled `playing` updates. */
  onPlayingChange?: (playing: boolean) => void;

  /**
   * Controlled elapsed time within the current block, in seconds.
   * @default 0
   */
  elapsed?: number;

  /** Called as time progresses inside the current block while playing. */
  onElapsedChange?: (elapsed: number) => void;

  /** Extra class names on the root `<svg>`. */
  className?: string;

  /** Inline styles on the root `<svg>`. */
  style?: CSSProperties;
};

/** Backwards-compatible alias for `BotAvatarProps`. */
export type BloubBotProps = BotAvatarProps;

/** Imperative API via `ref` (seek / off-screen export). */
export type BotAvatarHandle = {
  /** Jump to a cycle block; optional offset in seconds inside that block. */
  seek: (index: number, offset?: number) => void;
  /**
   * Render absolute cycle time `t` (seconds from montage start).
   * Used by off-screen capture; applies block transitions like live playback.
   */
  rendAt: (t: number) => void;
};

/** Backwards-compatible alias for `BotAvatarHandle`. */
export type BloubBotHandle = BotAvatarHandle;

const R = RAYON;
const VB = DEMI_VIEWBOX;
const SCRIPT_MORPH = 1 / 60;
/**
 * Catch-up time handed to the engine on every pointer frame. Because the target is
 * re-set each frame, this acts as a smoothing time constant (~170ms at 60fps): the eyes
 * glide after the cursor instead of snapping to it.
 */
const FOLLOW_MORPH = 0.8;

const DARK_INK = "#14151D";
const LIGHT_INK = "#fafafa";

/**
 * Compute contrasting face ink color from a 6-digit hex body color.
 * Returns dark ink on light bodies and crisp light ink on dark bodies.
 */
export function contrastInkForColor(hex: string): string {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (clean.length !== 6) return LIGHT_INK;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return LIGHT_INK;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.45 ? DARK_INK : LIGHT_INK;
}

function usePrefersReducedMotion(override?: boolean): boolean {
  const [prefers, setPrefers] = useState<boolean>(() => {
    if (override !== undefined) return override;
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return false;
    }
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (override !== undefined) {
      setPrefers(override);
      return;
    }
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setPrefers(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setPrefers(event.matches);
    mq.addEventListener?.("change", onChange);
    return () => {
      mq.removeEventListener?.("change", onChange);
    };
  }, [override]);

  return override ?? prefers;
}

type Dot = BotFrame["dots"][number];

function dotAttrs(dot: Dot, ink: string, paper: string) {
  const fill =
    dot.color ??
    (dot.depth === undefined ? ink : mixHex(paper, ink, dot.depth));
  const common = { fill, opacity: dot.opacity };
  return dot.d
    ? {
        ...common,
        d: dot.d,
        transform: `translate(${dot.x} ${dot.y}) rotate(${dot.rot ?? 0}) scale(${R})`,
      }
    : { ...common, cx: dot.x, cy: dot.y, r: dot.r };
}

function DotEl({ dot, ink, paper }: { dot: Dot; ink: string; paper: string }) {
  const attrs = dotAttrs(dot, ink, paper);
  if (dot.d) {
    return <path {...attrs} />;
  }
  return <circle {...attrs} />;
}

export const BotAvatar = forwardRef<BotAvatarHandle, BotAvatarProps>(
  function BotAvatar(props, ref) {
    const {
      size = 320,
      shape = DEFAULT_SHAPE,
      color = DEFAULT_COLOR,
      finish: finishProp = DEFAULT_FINISH,
      faceStyle = DEFAULT_FACE_STYLE,
      expression: expressionId = DEFAULT_EXPRESSION,
      inkColor: inkColorProp,
      eyewear = DEFAULT_EYEWEAR,
      topper = DEFAULT_TOPPER,
      theme = "light",
      darkModeGlasses = false,
      agentStatus,
      paper = "#f9f9f9",
      "aria-label": ariaLabel = "Animated bot avatar",
      frozenAt,
      reducedMotion: reducedMotionProp,
      cycle: cycleProp,
      follow = false,
      gaze = null,
      block: blockProp,
      onBlockChange,
      state: stateProp,
      onStateChange,
      playing: playingProp,
      onPlayingChange: _onPlayingChange,
      elapsed: elapsedProp,
      onElapsedChange,
      className,
      style,
    } = props;

    const finish = normalizeFinish(finishProp);
    const cycle = useMemo(
      () =>
        cycleProp ??
        (agentStatus ? statusToCycle(agentStatus) : defaultCycle().blocks),
      [cycleProp, agentStatus],
    );
    const effectiveState: StateId = stateProp ?? cycle[0]?.state ?? "idle";
    const effectivePlaying = playingProp ?? Boolean(agentStatus);
    const reducedMotion = usePrefersReducedMotion(reducedMotionProp);
    const isStatic = frozenAt !== undefined || reducedMotion;

    const shapeRadii = SHAPE_BY_ID.get(shape)?.radii ?? null;
    const bodyHex =
      COLOR_BY_ID.get(color)?.hex ??
      (color.startsWith("#") ? color : "#0a0a0c");
    const resolvedInkColor = inkColorProp ?? contrastInkForColor(bodyHex);
    const expression =
      EXPRESSION_BY_ID.get(expressionId) ?? (null as BotExpression | null);

    const svgRef = useRef<SVGSVGElement | null>(null);
    // useId is stable across SSR/hydration and scopes all SVG <defs> uniquely.
    const uid = useId().replace(/:/g, "");

    const engineRef = useRef<BotEngine | null>(null);
    if (!engineRef.current) {
      engineRef.current = new BotEngine(
        R,
        effectiveState,
        shapeRadii,
        expression,
      );
    }

    const [frame, setFrame] = useState<BotFrame>(() => {
      const engine = engineRef.current;
      if (!engine) {
        throw new Error("BotEngine failed to initialize");
      }
      return engine.sample(frozenAt ?? 0);
    });

    const clockRef = useRef({
      raf: 0,
      nextAt: Infinity,
      last: 0,
      clock: 0,
      blockStart: 0,
      pendingOffset: 0,
      dernierBloc: -1,
      pointer: null as { x: number; y: number } | null,
      aiming: false,
      hadPointer: false,
      turnSince: 0,
      gazeSince: 0,
      scripted: false,
      block: blockProp ?? 0,
      blockProp,
      state: effectiveState,
      stateProp,
      playing: effectivePlaying,
      elapsed: elapsedProp ?? 0,
      cycle,
      follow,
      gaze,
      frozenAt,
      isStatic,
      shapeRadii,
      expression,
      paper,
      onBlockChange,
      onStateChange,
      onElapsedChange,
    });

    clockRef.current.blockProp = blockProp;
    if (blockProp !== undefined) {
      clockRef.current.block = blockProp;
    }
    clockRef.current.stateProp = stateProp;
    clockRef.current.playing = effectivePlaying;
    if (elapsedProp !== undefined) {
      clockRef.current.elapsed = elapsedProp;
    }
    clockRef.current.cycle = cycle;
    clockRef.current.follow = follow;
    clockRef.current.gaze = gaze;
    clockRef.current.frozenAt = frozenAt;
    clockRef.current.isStatic = isStatic;
    clockRef.current.paper = paper;
    clockRef.current.onBlockChange = onBlockChange;
    clockRef.current.onStateChange = onStateChange;
    clockRef.current.onElapsedChange = onElapsedChange;

    const ctrl = useMemo(() => {
      const setBlock = (i: number) => {
        clockRef.current.block = i;
        clockRef.current.onBlockChange?.(i);
      };
      const setState = (id: StateId) => {
        clockRef.current.state = id;
        clockRef.current.onStateChange?.(id);
      };
      const setElapsed = (v: number) => {
        clockRef.current.elapsed = v;
        clockRef.current.onElapsedChange?.(v);
      };

      const apply = (i: number, from = 0) => {
        const c = clockRef.current;
        const engine = engineRef.current;
        const b = c.cycle[i];
        if (!b || !engine) {
          c.nextAt = Infinity;
          return;
        }
        c.blockStart = c.clock - from;
        setElapsed(from);
        setState(b.state);
        engine.setState(b.state, c.clock);
        c.nextAt = c.playing ? c.blockStart + b.duration : Infinity;
      };

      const goToBlock = (i: number) => {
        setBlock(i);
        apply(i);
      };

      const seek = (index: number, offset = 0) => {
        const c = clockRef.current;
        if (c.block === index) {
          apply(index, offset);
          return;
        }
        c.pendingOffset = offset;
        setBlock(index);
      };

      const rendAt = (t: number) => {
        const c = clockRef.current;
        const engine = engineRef.current;
        const blocs = c.cycle;
        if (!blocs.length || !engine) return;
        const { index } = blockAt(blocs, t);
        if (index !== c.dernierBloc) {
          const b = blocs[index];
          if (b) {
            setState(b.state);
            if (index < c.dernierBloc)
              engine.reset(b.state, offsetOf(blocs, index));
            else engine.setState(b.state, offsetOf(blocs, index));
            c.dernierBloc = index;
          }
        }
        setFrame(engine.sample(t));
      };

      const onPointerMove = (event: PointerEvent) => {
        if (event.pointerType === "touch") return;
        clockRef.current.pointer = { x: event.clientX, y: event.clientY };
      };

      const onPointerLeave = () => {
        clockRef.current.pointer = null;
      };

      const release = () => {
        const c = clockRef.current;
        const engine = engineRef.current;
        if (!c.aiming || !engine) return;
        engine.setLook(null, c.clock, TURN_TIME);
        c.aiming = false;
      };

      const aim = () => {
        const c = clockRef.current;
        const engine = engineRef.current;
        if (!engine) return;
        if (!STATE_BY_ID.get(c.state)?.baseFace) {
          release();
          return;
        }
        const box = svgRef.current?.getBoundingClientRect();
        if (!box || box.width === 0 || box.height === 0) return;
        const pointer = c.pointer;
        // Ease in afresh whenever a pointer (re)appears, so the first glance is a turn, not a snap.
        if (!c.aiming || (pointer && !c.hadPointer)) c.turnSince = c.clock;
        c.hadPointer = pointer !== null;
        const demiLargeur = Math.max(1, window.innerWidth / 2);
        const demiHauteur = Math.max(1, window.innerHeight / 2);
        const rest = c.expression?.gaze ?? REST_GAZE;
        engine.setLook(
          followTarget(
            {
              nx: pointer
                ? clamp(
                    (pointer.x - (box.left + box.width / 2)) / demiLargeur,
                    -1,
                    1,
                  )
                : 0,
              ny: pointer
                ? clamp(
                    (pointer.y - (box.top + box.height / 2)) / demiHauteur,
                    -1,
                    1,
                  )
                : 0,
              tour: easings.easeInOutCubic(
                clamp((c.clock - c.turnSince) / TURN_TIME),
              ),
              pointer: pointer !== null,
            },
            rest.yaw,
            rest.pitch,
          ),
          c.clock,
          FOLLOW_MORPH,
        );
        c.aiming = true;
      };

      const scriptedGaze = (run: GazeScript) => {
        const c = clockRef.current;
        const engine = engineRef.current;
        if (!engine) return;
        engine.setLook(run(c.clock - c.gazeSince), c.clock, SCRIPT_MORPH);
      };

      const redrawStatic = () => {
        const c = clockRef.current;
        const engine = engineRef.current;
        if (!c.isStatic || !engine) return;
        setFrame(engine.sample(c.frozenAt ?? 0));
      };

      const detach = () => {
        if (typeof window !== "undefined") {
          window.removeEventListener("pointermove", onPointerMove);
        }
        if (typeof document !== "undefined") {
          document.removeEventListener("pointerleave", onPointerLeave);
        }
      };

      return {
        setElapsed,
        apply,
        goToBlock,
        seek,
        rendAt,
        onPointerMove,
        onPointerLeave,
        release,
        aim,
        scriptedGaze,
        redrawStatic,
        detach,
      };
    }, []);

    useImperativeHandle(ref, () => ({ seek: ctrl.seek, rendAt: ctrl.rendAt }), [
      ctrl,
    ]);

    // Gaze script attach / release
    useLayoutEffect(() => {
      const c = clockRef.current;
      const engine = engineRef.current;
      if (!engine) return;
      if (gaze) {
        c.gazeSince = c.clock;
        c.scripted = true;
        engine.setLook(gaze(0), c.clock - SCRIPT_MORPH, SCRIPT_MORPH);
        return;
      }
      if (!c.scripted) return;
      engine.setLook(null, c.clock);
      c.scripted = false;
    }, [gaze]);

    // External block cursor (controlled mode only)
    useLayoutEffect(() => {
      if (blockProp === undefined) return;
      const c = clockRef.current;
      const from = c.pendingOffset;
      c.pendingOffset = 0;
      ctrl.apply(blockProp, from);
      ctrl.redrawStatic();
    }, [blockProp, ctrl]);

    // External state (frozen tiles / controlled state)
    useLayoutEffect(() => {
      const c = clockRef.current;
      const engine = engineRef.current;
      if (!engine || engine.state === effectiveState) return;
      engine.setState(effectiveState, c.clock);
      c.state = effectiveState;
      ctrl.redrawStatic();
    }, [effectiveState, ctrl]);

    // Playing toggle
    useLayoutEffect(() => {
      const c = clockRef.current;
      if (effectivePlaying) ctrl.apply(c.block, c.elapsed);
      else c.nextAt = Infinity;
    }, [effectivePlaying, ctrl]);

    // Cycle changed
    const prevCycleRef = useRef(cycle);
    useLayoutEffect(() => {
      const c = clockRef.current;
      const engine = engineRef.current;
      const blocks = cycle;
      const cycleChanged = prevCycleRef.current !== cycle;
      prevCycleRef.current = cycle;
      if (!blocks.length || !engine) {
        c.nextAt = Infinity;
        return;
      }
      if (cycleChanged && c.blockProp === undefined) {
        ctrl.goToBlock(0);
        ctrl.redrawStatic();
        return;
      }
      const i = Math.min(c.block, blocks.length - 1);
      if (i !== c.block) {
        ctrl.goToBlock(i);
        ctrl.redrawStatic();
        return;
      }
      const block = blocks[i];
      if (!block) {
        c.nextAt = Infinity;
        return;
      }
      if (block.state !== engine.state && !c.stateProp) {
        ctrl.apply(i, 0);
        ctrl.redrawStatic();
        return;
      }
      c.nextAt = c.playing ? c.blockStart + block.duration : Infinity;
    }, [cycle, ctrl]);

    // Shape morph
    useLayoutEffect(() => {
      const c = clockRef.current;
      const engine = engineRef.current;
      if (!engine || c.shapeRadii === shapeRadii) return;
      c.shapeRadii = shapeRadii;
      engine.setShape(shapeRadii, c.clock);
      ctrl.redrawStatic();
    }, [shapeRadii, ctrl]);

    // Expression morph
    useLayoutEffect(() => {
      const c = clockRef.current;
      const engine = engineRef.current;
      if (!engine || c.expression === expression) return;
      c.expression = expression;
      engine.setExpression(expression, c.clock);
      ctrl.redrawStatic();
    }, [expression, ctrl]);

    // frozenAt / reducedMotion scrubbing
    useLayoutEffect(() => {
      const engine = engineRef.current;
      if (!isStatic || !engine) return;
      setFrame(engine.sample(frozenAt ?? 0));
    }, [isStatic, frozenAt]);

    // Pointer follow listeners
    useEffect(() => {
      const on = follow && !isStatic;
      if (
        on &&
        typeof window !== "undefined" &&
        typeof document !== "undefined"
      ) {
        window.addEventListener("pointermove", ctrl.onPointerMove);
        document.addEventListener("pointerleave", ctrl.onPointerLeave);
        return () => {
          ctrl.detach();
          ctrl.release();
        };
      }
      ctrl.detach();
      ctrl.release();
      return undefined;
    }, [follow, isStatic, ctrl]);

    // Animation loop (disabled in frozenAt still mode or prefers-reduced-motion)
    useEffect(() => {
      const c = clockRef.current;
      const engine = engineRef.current;
      if (!engine) return;
      if (isStatic) {
        c.last = 0;
        const target = c.frozenAt ?? 0;
        if (c.frozenAt !== undefined && c.clock > target) {
          c.clock = target;
          engine.reset(c.state, target);
        }
        setFrame(engine.sample(target));
        return;
      }
      ctrl.apply(c.block, c.elapsed);

      const tick = (ms: number) => {
        c.raf = requestAnimationFrame(tick);
        const dt = c.last ? Math.min((ms - c.last) / 1000, 0.064) : 0;
        c.last = ms;
        c.clock += dt;

        if (c.playing) {
          if (c.clock >= c.nextAt && c.cycle.length) {
            ctrl.goToBlock((c.block + 1) % c.cycle.length);
          } else {
            ctrl.setElapsed(c.clock - c.blockStart);
          }
        }

        if (c.follow) ctrl.aim();
        else if (c.gaze) ctrl.scriptedGaze(c.gaze);

        setFrame(engine.sample(c.clock));
      };
      c.raf = requestAnimationFrame(tick);
      return () => {
        cancelAnimationFrame(c.raf);
        c.last = 0;
        ctrl.detach();
      };
    }, [isStatic, ctrl]);

    const simplify = size < 24;

    const dots = frame.dots.map((dot) => (
      <DotEl
        key={`${dot.d ? "p" : "c"}-${dot.x}-${dot.y}-${dot.r}-${dot.color ?? ""}`}
        dot={dot}
        ink={bodyHex}
        paper={paper}
      />
    ));

    return (
      <svg
        ref={svgRef}
        width={size}
        height={size}
        viewBox={`${-VB} ${-VB} ${VB * 2} ${VB * 2}`}
        role="img"
        aria-label={ariaLabel}
        className={className}
        style={style}
      >
        {/* Layer 1: Pure-vector <defs> (ZERO <filter> / <mask> elements) */}
        <defs>
          {renderFinishDefs(finish, bodyHex, uid, frame.gaze)}

          {frame.arcs.map((arc) => (
            <linearGradient
              key={arc.id}
              id={`${uid}-${arc.id}`}
              gradientUnits="userSpaceOnUse"
              x1={arc.grad.x1}
              y1={arc.grad.y1}
              x2={arc.grad.x2}
              y2={arc.grad.y2}
            >
              {arc.grad.stops.map((stopColor, i) => {
                const offset = i / (arc.grad.stops.length - 1);
                return (
                  <stop
                    key={`${arc.id}-stop-${offset}-${stopColor}`}
                    offset={offset}
                    stopColor={stopColor}
                  />
                );
              })}
            </linearGradient>
          ))}
        </defs>

        {/* Layer 2: Back decor arcs & behind-body particles */}
        <g fill="none" strokeLinecap="round" data-layer="arcs-back">
          {frame.arcs.map((arc) => (
            <path
              key={`b${arc.id}`}
              d={arc.back}
              stroke={`url(#${uid}-${arc.id})`}
              strokeWidth={arc.width}
              opacity={arc.opacity}
            />
          ))}
        </g>

        {frame.dotsBehind ? <g data-layer="dots-back">{dots}</g> : null}

        {/* Layers 3–6: Direct layered Body → Face → Eyewear → Topper */}
        <g opacity={frame.bodyAlpha}>
          {renderBodySurface(
            finish,
            bodyHex,
            frame.bodyPath,
            uid,
            frame.silhouette,
          )}

          {renderFaceLayer({
            frame,
            faceStyle,
            expression: expressionId,
            inkColor: resolvedInkColor,
            size,
            simplify,
          })}

          {renderEyewear({
            frame,
            eyewear,
            theme,
            darkModeGlasses,
            size,
          })}

          {renderTopper({
            frame,
            topper,
            bodyColor: bodyHex,
            size,
          })}
        </g>

        {/* Layer 7: Front decor particles, notification badge & front arcs */}
        {!frame.dotsBehind ? <g data-layer="dots-front">{dots}</g> : null}

        {frame.notif ? (
          <g data-layer="notif">
            {frame.notch ? (
              <circle
                cx={frame.notch.x}
                cy={frame.notch.y}
                r={frame.notch.r}
                fill={paper}
              />
            ) : null}
            <circle
              cx={frame.notif.x}
              cy={frame.notif.y}
              r={frame.notif.r}
              fill={NOTIF_BLUE}
            />
          </g>
        ) : null}

        <g fill="none" strokeLinecap="round" data-layer="arcs-front">
          {frame.arcs.map((arc) => (
            <path
              key={`f${arc.id}`}
              d={arc.front}
              stroke={`url(#${uid}-${arc.id})`}
              strokeWidth={arc.width}
              opacity={arc.opacity}
            />
          ))}
        </g>
      </svg>
    );
  },
);

/** Backwards-compatible alias for `BotAvatar`. */
export const BloubBot = BotAvatar;

export default BotAvatar;
