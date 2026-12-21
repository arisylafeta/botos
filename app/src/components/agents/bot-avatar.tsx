import { BotAvatar, type BotAvatarState } from "bot-avatars";
import { type CSSProperties, useMemo, useState } from "react";
import { useThemeKey } from "@/components/states/use-theme-key";
import { useAtmosphere } from "@/lib/settings/backdrop";
import {
  type BotAvatarDesign,
  botAvatarSeedNumber,
  FESTIVE_HAT_COLOR,
  resolveBotAvatarDesign,
  useBotAvatarDesign,
} from "@/lib/settings/bot-avatars";
import { cn } from "@/lib/utils";

/** Size at or above which avatars animate while idle and answer the pointer. */
export const LIVE_MIN_SIZE = 40;

/** What a Bot is up to, in the words callers already use. */
export type BotAgentStatus =
  | "idle"
  | "working"
  | "thinking"
  | "running"
  | "speaking"
  | "error"
  | "sleeping"
  | "paused";

export type BotOSAvatarProps = {
  seed: string;
  name?: string;
  size?: number;
  working?: boolean;
  typing?: boolean;
  active?: boolean;
  agentStatus?: BotAgentStatus;
  className?: string;
  style?: CSSProperties;
  /** Holds the avatar still. Any value freezes it; kept numeric for existing callers. */
  frozenAt?: number;
};

/** Resolve the primary hex color for a seeded BotOS avatar. */
export function botAvatarColor(seed: string): string {
  return resolveBotAvatarDesign(seed).color;
}

/**
 * `botAvatarColor`, kept current: re-renders when the person restyles the Bot's avatar, so
 * anything tinted in the Bot's colour follows the avatar it sits beside.
 */
export function useBotAvatarColor(seed: string): string {
  return useBotAvatarDesign(seed).color;
}

function avatarState(
  status: BotAgentStatus | undefined,
  busy: boolean,
): BotAvatarState {
  switch (status) {
    case "working":
    case "thinking":
    case "running":
      return "working";
    case "sleeping":
    case "paused":
      return "sleeping";
    default:
      return busy ? "working" : "default";
  }
}

type BotDesignAvatarProps = {
  design: BotAvatarDesign;
  size: number;
  state?: BotAvatarState;
  paused?: boolean;
  interactive?: boolean;
  seed?: number;
  /** Overrides the design's hat, e.g. the festive beanie. */
  hat?: BotAvatarDesign["hat"];
  accessoryColor?: string;
  name?: string;
  className?: string;
  theme?: "light" | "dark";
};

/**
 * A design drawn as a `bot-avatars` canvas. The canvas reaches past its box (the library overscans
 * for hops and turns) while its layout footprint stays exactly `size` square.
 */
export function BotDesignAvatar({
  design,
  size,
  state = "default",
  paused,
  interactive = false,
  seed,
  hat,
  accessoryColor,
  name,
  className,
  theme,
}: BotDesignAvatarProps) {
  return (
    <BotAvatar
      accessoryColor={accessoryColor}
      aria-hidden={name ? undefined : true}
      aria-label={name}
      bowTie={design.bowTie}
      className={className}
      color={design.color}
      glasses={design.glasses}
      hat={hat ?? design.hat}
      headphones={design.headphones}
      interactive={interactive}
      paused={paused}
      seed={seed}
      shading={design.shading}
      size={size}
      state={state}
      theme={theme ?? "auto"}
      type={design.shape}
    />
  );
}

/**
 * The shared BotOS avatar: a Bot's saved (or seeded) design drawn by `bot-avatars`.
 *
 * - Working / thinking / running hop and spin; sleeping / paused doze; everything else idles.
 * - Avatars from `LIVE_MIN_SIZE` up follow the pointer and hop when clicked; smaller ones in dense
 *   lists hold still while idle (zero CPU) and wake while hovered.
 * - The Christmas backdrop puts a red beanie on every Bot, drawn on the head so it turns and hops
 *   with it.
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
  const design = useBotAvatarDesign(seed);
  const festive = useAtmosphere().agentAccessory === "santa-hat";
  const motionSeed = useMemo(() => botAvatarSeedNumber(seed), [seed]);

  const busy = Boolean(working || typing || active);
  const state = avatarState(agentStatus, busy);
  // Any status beyond idle (speaking, error) keeps a small avatar live too.
  const isSmallIdle =
    state === "default" &&
    (agentStatus === undefined || agentStatus === "idle") &&
    size < LIVE_MIN_SIZE;
  const paused = frozenAt !== undefined || (isSmallIdle && !hovered);

  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-visible",
        className,
      )}
      onPointerEnter={isSmallIdle ? () => setHovered(true) : undefined}
      onPointerLeave={isSmallIdle ? () => setHovered(false) : undefined}
      style={{ height: size, width: size, ...style }}
    >
      <BotDesignAvatar
        accessoryColor={festive ? FESTIVE_HAT_COLOR : undefined}
        design={design}
        hat={festive ? "beanie" : undefined}
        interactive={size >= LIVE_MIN_SIZE}
        name={name}
        paused={paused}
        seed={motionSeed}
        size={size}
        state={state}
        theme={theme}
      />
    </span>
  );
}
