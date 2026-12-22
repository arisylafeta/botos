import {
  type MotionValue,
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from "motion/react";
import {
  type CSSProperties,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type AgentStatus,
  type Block,
  BotAvatar,
  COLOR_BY_ID,
  type ExpressionId,
  type EyewearId,
  type FaceStyleId,
  type FinishId,
  makeBlock,
  type ShapeId,
  type TopperId,
} from "supabots-avatars";
import { useThemeKey } from "@/components/states/use-theme-key";

/**
 * The crew standing on the sign-in horizon: a handful of Bots, each a different shape and colour,
 * each quietly busy with something. Their eyes follow the pointer, they drift a little with it
 * (nearer ones more), and one under the pointer or a finger perks up, smiles and winks.
 *
 * Decoration, so it is hidden from assistive technology and takes no focus: the screen's one job
 * is the card beside it.
 */

type CrewMember = {
  role: string;
  shape: ShapeId;
  color: string;
  finish: FinishId;
  faceStyle?: FaceStyleId;
  expression: ExpressionId;
  eyewear: EyewearId;
  topper: TopperId;
  /** Avatar box, in px. The body itself is about 63% of it. */
  size: number;
  /** Horizontal position, px from the top of the horizon's arc. */
  dx: number;
  /** How far back the Bot stands: 0 is the front row. Further back is higher up and drifts less. */
  back: number;
  status: AgentStatus;
  /** Levitation period, seconds. */
  float: number;
};

const DESKTOP_CREW: CrewMember[] = [
  {
    role: "Facilitator",
    shape: "squircle",
    color: "mint",
    finish: "matte-3d",
    expression: "attentif",
    eyewear: "none",
    topper: "headphones",
    size: 136,
    dx: -380,
    back: 0,
    status: "speaking",
    float: 6.2,
  },
  {
    role: "Researcher",
    shape: "cloud",
    color: "lilac",
    finish: "matte-3d",
    expression: "curieux",
    eyewear: "round-glasses",
    topper: "none",
    size: 172,
    dx: -255,
    back: 1,
    status: "thinking",
    float: 7.4,
  },
  {
    role: "Builder",
    shape: "dome",
    color: "apricot",
    finish: "matte-3d",
    expression: "fier",
    eyewear: "none",
    topper: "antenna",
    size: 192,
    dx: -118,
    back: 0,
    status: "working",
    float: 5.6,
  },
  {
    role: "Writer",
    shape: "circle",
    color: "sky",
    finish: "matte-3d",
    expression: "heureux",
    eyewear: "shades",
    topper: "tuft",
    size: 250,
    dx: 36,
    back: 1,
    status: "idle",
    float: 8,
  },
  {
    role: "Designer",
    shape: "hexagon",
    color: "coral",
    finish: "matte-3d",
    expression: "excite",
    eyewear: "none",
    topper: "none",
    size: 172,
    dx: 196,
    back: 0,
    status: "working",
    float: 6.8,
  },
  {
    role: "Analyst",
    shape: "capsule",
    color: "cream",
    finish: "matte-3d",
    expression: "attentif",
    eyewear: "none",
    topper: "none",
    size: 144,
    dx: 326,
    back: 1,
    status: "thinking",
    float: 7,
  },
  {
    role: "Scheduler",
    shape: "diamond",
    color: "butter",
    finish: "matte-3d",
    expression: "timide",
    eyewear: "none",
    topper: "tuft",
    size: 110,
    dx: 430,
    back: 0,
    status: "idle",
    float: 5.2,
  },
];

const MOBILE_CREW: CrewMember[] = [
  { ...(DESKTOP_CREW[0] as CrewMember), size: 76, dx: -138 },
  { ...(DESKTOP_CREW[1] as CrewMember), size: 96, dx: -76 },
  { ...(DESKTOP_CREW[3] as CrewMember), size: 140, dx: 8 },
  { ...(DESKTOP_CREW[4] as CrewMember), size: 96, dx: 92 },
  { ...(DESKTOP_CREW[6] as CrewMember), size: 68, dx: 150 },
];

const STATUSES: AgentStatus[] = ["idle", "working", "thinking", "speaking"];

const STATUS_WORD: Record<AgentStatus, string> = {
  idle: "Ready",
  working: "Working",
  thinking: "Thinking",
  speaking: "Speaking",
  error: "Stuck",
  sleeping: "Resting",
};

const PERKED_CYCLE: Block[] = [makeBlock("wink"), makeBlock("idle")];

/*
 * The crew's own montages. `statusToCycle` keeps a busy Bot's shape but loops it (`busy`, `ponder`)
 * and morphs a speaking one into a play button (`play`): right for a chat row, wrong for a character
 * standing on a stage, which should change pose now and then and keep its silhouette. What each one is doing is said by its tag instead.
 */
const CREW_CYCLES: Record<AgentStatus, Block[]> = {
  idle: [makeBlock("idle"), makeBlock("wink"), makeBlock("idle")],
  working: [makeBlock("wide"), makeBlock("notify"), makeBlock("wink")],
  thinking: [makeBlock("wide"), makeBlock("idle")],
  speaking: [makeBlock("wink"), makeBlock("wide"), makeBlock("idle")],
  error: [makeBlock("alert")],
  sleeping: [makeBlock("sleep")],
};

/** One settled frame for reduced motion: a resting Bot, its shape fully formed. */
const STILL_CYCLE: Block[] = [makeBlock("idle")];

/** How far each row drifts with the pointer, in px at the edge of the window. */
const DRIFT = [
  { x: 18, y: 10 },
  { x: 9, y: 5 },
] as const;

/** Space between the bottom of the avatar box and its body, as a share of the box. */
const BODY_FOOT = 0.17;

/** Pixels the horizon's arc has dropped `dx` px from its top, for a circle of radius `r`. */
function sag(dx: number, r: number): number {
  return r - Math.sqrt(Math.max(0, r * r - dx * dx));
}

function subscribeResize(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function useViewportWidth(): number {
  return useSyncExternalStore(
    subscribeResize,
    () => window.innerWidth,
    () => 1440,
  );
}

/** Each Bot changes what it is doing now and then, one at a time, so the crew never moves in step. */
function useCrewStatuses(crew: CrewMember[], live: boolean): AgentStatus[] {
  const [statuses, setStatuses] = useState(() => crew.map((m) => m.status));

  useEffect(() => {
    setStatuses(crew.map((m) => m.status));
    if (!live) return;
    const timer = window.setInterval(() => {
      setStatuses((current) => {
        const index = Math.floor(Math.random() * current.length);
        const options = STATUSES.filter((s) => s !== current[index]);
        const next = options[Math.floor(Math.random() * options.length)];
        if (!next) return current;
        return current.map((s, i) => (i === index ? next : s));
      });
    }, 2400);
    return () => window.clearInterval(timer);
  }, [crew, live]);

  return statuses;
}

export function BotCrew() {
  const width = useViewportWidth();
  const wide = width >= 1024;
  const crew = wide ? DESKTOP_CREW : MOBILE_CREW;
  // Matches `--signin-horizon-size` in sign-in-stage.css.
  const radius = (wide ? 2.3 : 2.2) * width * 0.5;
  const reduceMotion = useReducedMotion() ?? false;
  const statuses = useCrewStatuses(crew, !reduceMotion);
  const theme = useThemeKey();

  const pointerX = useMotionValue(0);
  const pointerY = useMotionValue(0);
  const springX = useSpring(pointerX, { stiffness: 60, damping: 18 });
  const springY = useSpring(pointerY, { stiffness: 60, damping: 18 });

  useEffect(() => {
    if (reduceMotion || !window.matchMedia("(pointer: fine)").matches) return;
    function onMove(event: PointerEvent) {
      pointerX.set((event.clientX / window.innerWidth) * 2 - 1);
      pointerY.set((event.clientY / window.innerHeight) * 2 - 1);
    }
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, [pointerX, pointerY, reduceMotion]);

  // Back row first, so the front row stands in front of it.
  const order = crew
    .map((member, index) => ({ member, index }))
    .sort((a, b) => b.member.back - a.member.back);

  return (
    <div aria-hidden="true" className="signin-crew absolute inset-0 z-0">
      {order.map(({ member, index }) => (
        <CrewBot
          follow={!reduceMotion}
          ground={sag(member.dx, radius) - member.back * 14}
          index={index}
          key={`${wide ? "w" : "n"}-${member.role}`}
          member={member}
          reduceMotion={reduceMotion}
          springX={springX}
          springY={springY}
          status={statuses[index] ?? "idle"}
          theme={theme}
        />
      ))}
    </div>
  );
}

function CrewBot({
  follow,
  ground,
  index,
  member,
  reduceMotion,
  springX,
  springY,
  status,
  theme,
}: {
  follow: boolean;
  ground: number;
  index: number;
  member: CrewMember;
  reduceMotion: boolean;
  springX: MotionValue<number>;
  springY: MotionValue<number>;
  status: AgentStatus;
  theme: "light" | "dark";
}) {
  const [perked, setPerked] = useState(false);
  const drift = DRIFT[member.back > 0 ? 1 : 0];
  const x = useTransform(springX, (v) => v * drift.x);
  const y = useTransform(springY, (v) => v * drift.y);

  // A tap on a phone has no pointer-leave to end it, so it lets go on its own.
  useEffect(() => {
    if (!perked) return;
    const timer = window.setTimeout(() => setPerked(false), 2600);
    return () => window.clearTimeout(timer);
  }, [perked]);

  const hex = COLOR_BY_ID.get(member.color)?.hex ?? member.color;
  const scale = 1 - member.back * 0.06;

  return (
    <div
      className="signin-bot"
      data-perked={perked ? "" : undefined}
      onPointerDown={() => setPerked(true)}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setPerked(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setPerked(false);
      }}
      style={
        {
          "--bot": hex,
          "--float": `${member.float}s`,
          "--float-delay": `${-index * 1.3}s`,
          "--lift": `${Math.round(member.size * 0.06)}px`,
          left: `calc(var(--signin-horizon-x) + ${member.dx}px)`,
          top: `calc(var(--signin-horizon-y) + ${ground + member.size * BODY_FOOT * scale}px)`,
          zIndex: 10 - member.back,
        } as CSSProperties
      }
    >
      <motion.div style={reduceMotion ? undefined : { x, y }}>
        <motion.div
          animate={
            perked
              ? { opacity: 1, scale: scale * 1.1, y: -10 }
              : { opacity: 1, scale, y: 0 }
          }
          initial={
            reduceMotion
              ? false
              : { opacity: 0, scale: scale * 0.6, y: member.size * 0.4 }
          }
          style={{ transformOrigin: "50% 100%" }}
          transition={{
            type: "spring",
            stiffness: perked ? 420 : 220,
            damping: perked ? 14 : 20,
            delay: perked ? 0 : 0.15 + index * 0.07,
          }}
        >
          <span className="signin-bot-float">
            <span className="signin-bot-pool" />
            <span
              className="signin-bot-shadow"
              style={{ bottom: member.size * BODY_FOOT - 8 }}
            />
            <BotAvatar
              aria-label={member.role}
              className="relative block"
              color={member.color}
              cycle={
                reduceMotion
                  ? STILL_CYCLE
                  : perked
                    ? PERKED_CYCLE
                    : CREW_CYCLES[status]
              }
              expression={perked ? "heureux" : member.expression}
              eyewear={member.eyewear}
              faceStyle={member.faceStyle}
              finish={member.finish}
              follow={follow}
              // Seconds into the still cycle: the very first instant can be mid-morph.
              frozenAt={reduceMotion ? 3 : undefined}
              playing
              shape={member.shape}
              size={member.size}
              theme={theme}
              topper={member.topper}
            />
          </span>
        </motion.div>
      </motion.div>
      <span
        className="signin-bot-tag liquid-float flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium text-[11px] text-foreground leading-none transition-[opacity,translate] duration-200 ease-out"
        style={{
          opacity: perked ? 1 : 0,
          translate: perked ? "-50% -4px" : "-50% 4px",
          bottom: `calc(100% - ${member.size * 0.12}px)`,
        }}
      >
        <span
          className="size-1.5 rounded-full"
          style={{
            background: status === "idle" ? hex : "var(--ring)",
          }}
        />
        {member.role}
        <span className="text-muted-foreground">{STATUS_WORD[status]}</span>
      </span>
    </div>
  );
}
