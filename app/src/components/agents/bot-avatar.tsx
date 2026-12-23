import { type CSSProperties, useMemo, useState } from "react";
import {
  type AgentStatus,
  avatarFromSeed,
  BotAvatar,
  COLOR_BY_ID,
} from "supabots-avatars";
import { useThemeKey } from "@/components/states/use-theme-key";
import { useAtmosphere } from "@/lib/settings/backdrop";
import {
  type BotAvatarDesign,
  getBotAvatarStyle,
  useBotAvatarStyle,
} from "@/lib/settings/bot-avatars";
import { cn } from "@/lib/utils";

/** Size threshold at or above which idle avatars animate continuously. */
export const LIVE_MIN_SIZE = 40;

export type BotOSAvatarProps = {
  seed: string;
  /** Optional Bot ID for direct avatar style lookup, preventing cross-Bot bleed on shared seeds. */
  botId?: string;
  /** Optional canonical server `avatarDesign` from the Bot record (`null` = seeded default). */
  avatarDesign?: BotAvatarDesign | null;
  name?: string;
  size?: number;
  working?: boolean;
  typing?: boolean;
  active?: boolean;
  /** Play the pure dancing loop (`dancing`) when working, never morphing into 3 dots (used in sidebar). */
  danceOnly?: boolean;
  agentStatus?: AgentStatus;
  className?: string;
  style?: CSSProperties;
  frozenAt?: number;
};

function colorHex(color: string): string {
  return COLOR_BY_ID.get(color)?.hex ?? color;
}

/** Resolve the primary hex color for a seeded BotOS avatar. */
export function botAvatarColor(
  seed: string,
  botId?: string,
  avatarDesign?: BotAvatarDesign | null,
): string {
  return colorHex(
    getBotAvatarStyle(botId ?? seed, seed, avatarDesign)?.color ??
      avatarFromSeed(seed).color,
  );
}

/**
 * `botAvatarColor`, kept current: re-renders when the person restyles the Bot's avatar, so
 * anything tinted in the Bot's colour follows the avatar it sits beside.
 */
export function useBotAvatarColor(
  seed: string,
  botId?: string,
  avatarDesign?: BotAvatarDesign | null,
): string {
  const saved = useBotAvatarStyle(botId ?? seed, seed, avatarDesign);
  const derived = useMemo(() => avatarFromSeed(seed).color, [seed]);
  return colorHex(saved?.color ?? derived);
}

/**
 * Shared Supabots animated SVG avatar wrapper around `supabots-avatars`.
 *
 * - Reads light/dark theme safely via `useThemeKey()` so isolated tests never throw outside
 *   `ThemeProvider`.
 * - Never forces sunglasses in dark mode: eyewear is only what the person chose in the designer,
 *   so the bot's animated eyes stay visible.
 * - Animates live whenever the bot is working/typing/active or rendered at `size >= 40`; from
 *   `40px` up (profiles, carousels, sheets) its eyes also follow the cursor, the body leaning
 *   after them a beat later.
 * - In the Christmas atmosphere it wears a Santa hat drawn by the avatar itself, anchored to the
 *   crown of whatever shape it has, so the hat tilts, bobs and squashes with it.
 * - For small idle avatars (`size < 40`), freezes at `t = 0` to keep dense sidebars zero-CPU and
 *   wakes up smoothly on hover.
 */
export function BotOSAvatar({
  seed,
  botId,
  avatarDesign,
  name,
  size = 32,
  working,
  typing,
  active,
  danceOnly = false,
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
    danceOnly &&
    isWorking &&
    (agentStatus === undefined || agentStatus === "working")
      ? "dancing"
      : (agentStatus ?? (isWorking ? "working" : "idle"));
  const isSmallIdle = !isWorking && size < LIVE_MIN_SIZE;
  const effectiveFrozenAt =
    frozenAt !== undefined ? frozenAt : isSmallIdle && !hovered ? 0 : undefined;

  const derived = useMemo(() => avatarFromSeed(seed), [seed]);
  const savedStyle = useBotAvatarStyle(botId ?? seed, seed, avatarDesign);
  const christmas = useAtmosphere().agentAccessory === "santa-hat";

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-visible",
        className,
      )}
      data-agent-status={resolvedStatus}
      onPointerEnter={isSmallIdle ? () => setHovered(true) : undefined}
      onPointerLeave={isSmallIdle ? () => setHovered(false) : undefined}
      style={{ height: size, width: size, ...style }}
    >
      <BotAvatar
        agentStatus={resolvedStatus}
        aria-label={name}
        className="size-full overflow-visible"
        color={savedStyle?.color ?? derived.color}
        expression={derived.expression}
        eyewear={savedStyle?.eyewear ?? derived.eyewear}
        faceStyle={derived.faceStyle}
        finish={savedStyle?.finish ?? "flat"}
        follow={size >= LIVE_MIN_SIZE}
        frozenAt={effectiveFrozenAt}
        shape={savedStyle?.shape ?? derived.shape}
        size={size}
        theme={theme}
        // The hat sits where a topper would, so during Christmas it takes the topper's place.
        topper={
          christmas ? "santa-hat" : (savedStyle?.topper ?? derived.topper)
        }
      />
    </span>
  );
}
