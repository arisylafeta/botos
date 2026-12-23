import type { CSSProperties } from "react";
import {
  BotOSAvatar,
  LIVE_MIN_SIZE,
  useBotAvatarColor,
} from "@/components/agents/bot-avatar";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";

/**
 * A Bot drawn as its animated BotOS avatar, deterministically styled from its seed so renaming a
 * Bot keeps its appearance everywhere (sidebar, profile header, conversation intro, approvals).
 *
 * Small idle avatars (`size < 40`) default to a frozen frame (`data-variant="static"`) and wake on
 * hover, keeping dense sidebars zero-CPU. Larger avatars (`size >= 40`) and working bots animate
 * continuously (`data-variant="live"`).
 */
export function BotOrb({
  seed,
  botId,
  avatarDesign,
  name,
  size = 32,
  state = "idle",
}: {
  seed: string;
  botId?: string;
  avatarDesign?: BotAvatarDesign | null;
  name: string;
  size?: number;
  state?: "idle" | "working" | "waiting";
}) {
  const working = state === "working";
  const isLive = working || size >= LIVE_MIN_SIZE;
  const color = useBotAvatarColor(seed, botId, avatarDesign);

  return (
    <span
      aria-label={name}
      className="inline-flex shrink-0 items-center justify-center overflow-visible"
      data-variant={isLive ? "live" : "static"}
      role="img"
      style={
        {
          "--botos-color": color,
          "--c1": color,
          height: size,
          width: size,
        } as CSSProperties
      }
    >
      {/* Hidden so the Bot is announced once, by name. A waiting Bot idles: the next move is the
          person's, not the Bot's. */}
      <span aria-hidden="true" className="contents">
        <BotOSAvatar
          agentStatus={working ? "working" : "idle"}
          avatarDesign={avatarDesign}
          botId={botId}
          name={name}
          seed={seed}
          size={size}
          working={working}
        />
      </span>
    </span>
  );
}
