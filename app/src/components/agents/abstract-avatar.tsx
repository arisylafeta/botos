import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { useBotLook } from "@/components/agents/bot-look";
import { BotOrb } from "@/components/agents/bot-orb";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";

/** A Bot's avatar rendered via `BotOSAvatar` across all skins. */
export function AbstractAvatar({
  avatarDesign,
  botId,
  name,
  seed,
  size = 40,
  working = false,
}: {
  avatarDesign?: BotAvatarDesign | null;
  botId?: string;
  name: string;
  seed: string;
  size?: number;
  working?: boolean;
}) {
  if (useBotLook() === "orb") {
    return (
      <BotOrb
        avatarDesign={avatarDesign}
        botId={botId}
        name={name}
        seed={seed}
        size={size}
        state={working ? "working" : "idle"}
      />
    );
  }

  return (
    <span
      aria-label={name}
      className="inline-flex shrink-0 items-center justify-center"
      role="img"
      style={{ height: size, width: size }}
    >
      {/* The drawing carries its own role; hidden so the coworker is announced once, by name. */}
      <span aria-hidden="true" className="contents">
        <BotOSAvatar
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
