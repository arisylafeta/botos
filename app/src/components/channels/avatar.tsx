import { useQuery } from "@tanstack/react-query";
import { memo, type ReactNode } from "react";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { useBotLook } from "@/components/agents/bot-look";
import { BotOrb } from "@/components/agents/bot-orb";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { cn } from "@/lib/utils";

/**
 * Memoized roster avatar. Row updates usually change preview/timestamp only, and
 * `use-channel-events` preserves participant id arrays for unchanged rows.
 *
 * `size-full` opts the generated SVG out of ancestor icon selectors such as
 * `[&_svg:not([class*='size-'])]:size-4`.
 *
 * `typing` overlays a working indicator at the bottom-right — three bouncing dots, and puts the
 * BotOS avatar into its live `working` animation so a channel whose agent is mid-turn reads as
 * busy from the roster without moving the row's layout.
 *
 * Each Bot is drawn from its `avatarSeed`, as `AbstractAvatar` draws it, so a Bot keeps the same
 * identity everywhere. The faces are hidden from screen readers: the row beside the avatar names
 * the conversation, and an id read aloud would name nothing.
 */
export const ChannelAvatar = memo(function ChannelAvatar({
  participantIds,
  size = 32,
  typing = false,
}: {
  participantIds: string[];
  size?: number;
  typing?: boolean;
}) {
  const orbs = useBotLook() === "orb";
  const working = Boolean(typing);
  const face = (id: string, faceSize: number) => (
    <BotFace id={id} orb={orbs} size={faceSize} working={working} />
  );
  const avatar =
    participantIds.length === 1 ? (
      face(participantIds[0], size)
    ) : (
      <GroupFaces
        face={face}
        layout={orbs ? ORB_PAIR : participantIds.length === 2 ? 2 : 3}
        participantIds={participantIds}
        size={size}
      />
    );

  return (
    <div className="relative" style={{ height: size, width: size }}>
      {avatar}
      {typing ? <TypingBadge /> : null}
    </div>
  );
});

/** Where each face sits in a group's avatar, as fractions of its size, back to front. */
const LAYOUTS = {
  2: {
    diameter: 0.72,
    at: [
      [0, 0],
      [0.28, 0.28],
    ],
  },
  3: {
    diameter: 0.62,
    at: [
      [0.19, 0],
      [0, 0.38],
      [0.38, 0.38],
    ],
  },
} as const;

type Layout = {
  diameter: number;
  at: readonly (readonly [number, number])[];
};

/** The orbs' group: the first two Bots side by side, overlapping cleanly. */
const ORB_PAIR: Layout = {
  diameter: 0.68,
  at: [
    [0, 0.16],
    [0.32, 0.16],
  ],
};

/**
 * A participant that is not a listed Bot, such as a computer, is seeded by its id. Its label is the
 * Bot's name and never the id, hidden or not: whatever reads the avatar's label should hear a Bot.
 */
function BotFace({
  id,
  orb,
  size,
  working,
}: {
  id: string;
  orb: boolean;
  size: number;
  working: boolean;
}) {
  const { data: bot } = useQuery({
    ...agentListQueryOptions(),
    select: (agents) => agents.find((agent) => agent.id === id),
  });
  const name = bot?.name ?? "";
  const seed = bot?.avatarSeed ?? id;

  return (
    <span aria-hidden="true" className="contents">
      {orb ? (
        <BotOrb
          name={name}
          seed={seed}
          size={size}
          state={working ? "working" : "idle"}
        />
      ) : (
        <BotOSAvatar name={name} seed={seed} size={size} working={working} />
      )}
    </span>
  );
}

/**
 * A group's first Bots, floating freely and overlapping directly inside the avatar's own square
 * without circular frames or radial cutouts, so the organic BotOS shapes read as a crew.
 */
function GroupFaces({
  face,
  layout: chosen,
  participantIds,
  size,
}: {
  face: (id: string, size: number) => ReactNode;
  layout: keyof typeof LAYOUTS | Layout;
  participantIds: string[];
  size: number;
}) {
  const layout: Layout = typeof chosen === "number" ? LAYOUTS[chosen] : chosen;
  const shown = participantIds.slice(0, layout.at.length);
  const diameter = Math.round(size * layout.diameter);
  const at = layout.at.map(([x, y]) => [x * size, y * size]);
  return (
    <div className="relative size-full">
      {shown.map((id, i) => (
        <div
          className="absolute"
          key={id}
          style={{
            left: at[i][0],
            top: at[i][1],
            height: diameter,
            width: diameter,
            zIndex: i + 1,
          }}
        >
          {face(id, diameter)}
        </div>
      ))}
    </div>
  );
}

/**
 * Three free-floating glass bouncing dots with no background pill. The staggered negative delays
 * start each dot at a different point in the same bounce so the three read as one wave.
 */
function TypingBadge() {
  return (
    <div className="pointer-events-none absolute -bottom-0.5 -right-0.5 z-10 flex items-center gap-[2.5px]">
      <span className="sr-only">Working…</span>
      <Dot className="[animation-delay:-0.3s]" />
      <Dot className="[animation-delay:-0.15s]" />
      <Dot />
    </div>
  );
}

function Dot({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "size-[5px] rounded-full bg-white/70 ring-[0.75px] ring-white/85 backdrop-blur-[3px] shadow-[inset_0_1px_1.5px_rgba(255,255,255,0.95),0_1px_2.5px_rgba(0,0,0,0.28)] dark:bg-white/45 dark:ring-white/55 motion-safe:animate-bounce",
        className,
      )}
    />
  );
}
