import {
  type AgentStatus,
  avatarFromSeed,
  BotAvatar,
  COLOR_BY_ID,
} from "botos-avatars";
import { type CSSProperties, useMemo, useState } from "react";
import { useThemeKey } from "@/components/states/use-theme-key";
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

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        className,
      )}
      onPointerEnter={isSmallIdle ? () => setHovered(true) : undefined}
      onPointerLeave={isSmallIdle ? () => setHovered(false) : undefined}
      style={{ height: size, width: size, ...style }}
    >
      <BotAvatar
        agentStatus={resolvedStatus}
        aria-label={name}
        className="size-full"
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
        topper={savedStyle?.topper ?? derived.topper}
      />
    </span>
  );
}
