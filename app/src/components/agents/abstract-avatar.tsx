import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { useBotLook } from "@/components/agents/bot-look";
import { BotOrb } from "@/components/agents/bot-orb";

/** A Bot's avatar rendered via `BotOSAvatar` across all skins. */
export function AbstractAvatar({
  botId,
  name,
  seed,
  size = 40,
  working = false,
}: {
  botId?: string;
  name: string;
  seed: string;
  size?: number;
  working?: boolean;
}) {
  if (useBotLook() === "orb") {
    return (
      <BotOrb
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
