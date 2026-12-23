import { useQuery } from "@tanstack/react-query";
import { memo, type ReactNode } from "react";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { useBotLook } from "@/components/agents/bot-look";
import { BotOrb } from "@/components/agents/bot-orb";
import { agentListQueryOptions } from "@/lib/agents/queries";

/**
 * Memoized roster avatar. Row updates usually change preview/timestamp only, and
 * `use-channel-events` preserves participant id arrays for unchanged rows.
 *
 * `size-full` opts the generated SVG out of ancestor icon selectors such as
 * `[&_svg:not([class*='size-'])]:size-4`.
 *
 * `typing` puts the BotOS avatar into its live `dancing` animation so the Bot itself dances and
 * bounces playfully in the roster while keeping its face/shape recognizable (never morphing into
 * 3 dots) and without dot overlays or layout shift.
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
    <div
      className="relative overflow-visible"
      data-working={working ? "true" : undefined}
      style={{ height: size, width: size }}
    >
      {avatar}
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
          avatarDesign={bot?.avatarDesign}
          botId={id}
          name={name}
          seed={seed}
          size={size}
          state={working ? "working" : "idle"}
        />
      ) : (
        <BotOSAvatar
          agentStatus={working ? "dancing" : "idle"}
          avatarDesign={bot?.avatarDesign}
          botId={id}
          danceOnly
          name={name}
          seed={seed}
          size={size}
          working={working}
        />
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
    <div className="relative size-full overflow-visible">
      {shown.map((id, i) => (
        <div
          className="absolute overflow-visible"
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
