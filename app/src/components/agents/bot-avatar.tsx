import {
  type AgentStatus,
  avatarFromSeed,
  BotAvatar,
  COLOR_BY_ID,
} from "botos-avatars";
import { type CSSProperties, useId, useMemo, useState } from "react";
import "@/components/layout/atmosphere.css";
import { useThemeKey } from "@/components/states/use-theme-key";
import { type AgentAccessory, useAtmosphere } from "@/lib/settings/backdrop";
import {
  getBotAvatarStyle,
  useBotAvatarStyle,
} from "@/lib/settings/bot-avatars";
import { cn } from "@/lib/utils";

/** Size threshold at or above which idle avatars animate continuously. */
export const LIVE_MIN_SIZE = 40;

export type BotOSAvatarProps = {
  seed: string;
  name?: string;
  size?: number;
  working?: boolean;
  typing?: boolean;
  active?: boolean;
  agentStatus?: AgentStatus;
  className?: string;
  style?: CSSProperties;
  frozenAt?: number;
};

function colorHex(color: string): string {
  return COLOR_BY_ID.get(color)?.hex ?? color;
}

/** Resolve the primary hex color for a seeded BotOS avatar. */
export function botAvatarColor(seed: string): string {
  return colorHex(getBotAvatarStyle(seed)?.color ?? avatarFromSeed(seed).color);
}

/**
 * `botAvatarColor`, kept current: re-renders when the person restyles the Bot's avatar, so
 * anything tinted in the Bot's colour follows the avatar it sits beside.
 */
export function useBotAvatarColor(seed: string): string {
  const saved = useBotAvatarStyle(seed);
  const derived = useMemo(() => avatarFromSeed(seed).color, [seed]);
  return colorHex(saved?.color ?? derived);
}

/**
 * Shared BotOS animated SVG avatar wrapper around `botos-avatars`.
 *
 * - Reads light/dark theme safely via `useThemeKey()` so isolated tests never throw outside
 *   `ThemeProvider`.
 * - Equips dark-mode shades/glasses automatically via `darkModeGlasses`.
 * - Animates live whenever the bot is working/typing/active or rendered at `size >= 40`.
 * - For small idle avatars (`size < 40`), freezes at `t = 0` to keep dense sidebars zero-CPU and
 *   wakes up smoothly on hover.
 */
export function BotOSAvatar({
  seed,
  name,
  size = 32,
  working,
  typing,
  active,
  agentStatus,
  className,
  style,
  frozenAt,
}: BotOSAvatarProps) {
  const theme = useThemeKey();
  const [hovered, setHovered] = useState(false);

  // A non-idle `agentStatus` is live too, so a small working/thinking avatar is never frozen.
  const isWorking = Boolean(
    working ||
      typing ||
      active ||
      (agentStatus !== undefined && agentStatus !== "idle"),
  );
  const resolvedStatus: AgentStatus =
    agentStatus ?? (isWorking ? "working" : "idle");
  const isSmallIdle = !isWorking && size < LIVE_MIN_SIZE;
  const effectiveFrozenAt =
    frozenAt !== undefined ? frozenAt : isSmallIdle && !hovered ? 0 : undefined;

  const derived = useMemo(() => avatarFromSeed(seed), [seed]);
  const savedStyle = useBotAvatarStyle(seed);
  const accessory = visibleAccessory(useAtmosphere().agentAccessory, size);

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        // Room for an accessory to reach past the avatar's box without being cut off.
        accessory !== "none" && "relative isolate overflow-visible",
        className,
      )}
      onPointerEnter={isSmallIdle ? () => setHovered(true) : undefined}
      onPointerLeave={isSmallIdle ? () => setHovered(false) : undefined}
      style={{ height: size, width: size, ...style }}
    >
      {accessory === "aurora-halo" ? (
        <span aria-hidden className="bot-aura" />
      ) : null}
      <BotAvatar
        agentStatus={resolvedStatus}
        aria-label={name}
        className={cn("size-full", accessory !== "none" && "relative")}
        color={savedStyle?.color ?? derived.color}
        darkModeGlasses={!savedStyle}
        expression={derived.expression}
        eyewear={savedStyle?.eyewear ?? derived.eyewear}
        faceStyle={derived.faceStyle}
        finish={savedStyle?.finish ?? derived.finish}
        frozenAt={effectiveFrozenAt}
        shape={savedStyle?.shape ?? derived.shape}
        size={size}
        theme={theme}
        // The hat sits where a topper would; wearing both looks like a mistake.
        topper={
          accessory === "santa-hat"
            ? "none"
            : (savedStyle?.topper ?? derived.topper)
        }
      />
      {accessory === "santa-hat" ? <SantaHat size={size} /> : null}
    </span>
  );
}

/** Accessories are for avatars big enough to read them: a hat from 20px, a halo from 28px. */
function visibleAccessory(
  accessory: AgentAccessory,
  size: number,
): AgentAccessory {
  if (accessory === "santa-hat" && size >= 20) return accessory;
  if (accessory === "aurora-halo" && size >= 28) return accessory;
  return "none";
}

/*
 * The hat's own drawing box (64 × 56). The middle of the fur cuff is at (31, 46): that point is
 * pinned to the top of the Bot's head, a little right of centre, and the hat tilts around it.
 */
const HAT_W = 64;
const HAT_H = 56;
const CUFF_X = 31 / HAT_W;
const CUFF_Y = 46 / HAT_H;
/** The body is a ball of radius 100 in a 316-unit viewBox, so its crown is ~18% down the box. */
const HEAD_X = 0.53;
const HEAD_Y = 0.215;

function SantaHat({ size }: { size: number }) {
  const uid = useId().replace(/:/g, "");
  const width = size * 0.66;
  const height = (width * HAT_H) / HAT_W;
  return (
    <svg
      aria-hidden
      className="bot-hat"
      height={height}
      style={{
        left: size * HEAD_X - width * CUFF_X,
        top: size * HEAD_Y - height * CUFF_Y,
      }}
      viewBox={`0 0 ${HAT_W} ${HAT_H}`}
      width={width}
    >
      <defs>
        <linearGradient
          id={`${uid}-felt`}
          x1="0.15"
          x2="0.85"
          y1="0.2"
          y2="0.9"
        >
          <stop offset="0" stopColor="#f0444a" />
          <stop offset="0.55" stopColor="#d4252c" />
          <stop offset="1" stopColor="#9c1219" />
        </linearGradient>
        <linearGradient id={`${uid}-fur`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#e3ebf5" />
        </linearGradient>
        <radialGradient id={`${uid}-pom`} cx="0.38" cy="0.35" r="0.7">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.7" stopColor="#f3f6fa" />
          <stop offset="1" stopColor="#d9e3ee" />
        </radialGradient>
      </defs>
      {/* Felt cone, flopping over to the right with the tip hanging down. */}
      <path
        d="M9 45C10.5 31 17 16 32 9.5C42 5.2 52.5 7.5 57.5 16.5C59.2 19.6 59.6 22.6 59 25C56.6 20.6 52.6 18 48.2 18.6C50.6 27 52.6 36 53.6 45Z"
        fill={`url(#${uid}-felt)`}
      />
      {/* Soft sheen down the lit side of the felt. */}
      <path
        d="M16 40C17.5 29 23 19 32.5 13.6"
        fill="none"
        stroke="#ffffff"
        strokeLinecap="round"
        strokeOpacity="0.32"
        strokeWidth="2.6"
      />
      {/* The fold where the tip flops over. */}
      <path
        d="M48.2 18.6C46 15.6 42.4 14.4 39 15.2"
        fill="none"
        stroke="#7a0d13"
        strokeLinecap="round"
        strokeOpacity="0.45"
        strokeWidth="1.4"
      />
      {/* Fur cuff: a band curved to the head, with a scalloped, fluffy top. */}
      <path
        d="M5.5 44.5C5 41.6 7.6 39.6 10.4 40.6C11.6 38.2 15 37.8 16.8 39.6C18.6 37.4 22.2 37.4 24 39.4C25.8 37.2 29.6 37.2 31.4 39.2C33.2 37.2 37 37.2 38.8 39.4C40.6 37.4 44.2 37.6 45.8 39.8C47.6 38 51 38.6 52 41C54.8 40.2 57.4 42.4 56.6 45.4C58.6 47.6 57.4 51.4 54.2 51.6C46 49 16 49 8 51.8C4.6 51.8 3.2 47.6 5.5 44.5Z"
        fill={`url(#${uid}-fur)`}
      />
      <path
        d="M9 49.6C18 47.4 44 47.2 53.6 49.4"
        fill="none"
        stroke="#b9c9dc"
        strokeLinecap="round"
        strokeOpacity="0.7"
        strokeWidth="1.1"
      />
      {/* Pom-pom on the hanging tip. */}
      <circle cx="58.4" cy="27" fill={`url(#${uid}-pom)`} r="5.4" />
    </svg>
  );
}
