import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { InfoTip } from "@/components/liquid";
import { cn } from "@/lib/utils";
import type { GrantableBot } from "./bot-grants-popover";

export interface BotGrantsPickerProps {
  agentLabel: string;
  bots: readonly GrantableBot[];
  selectedBotIds: readonly string[];
  onToggleBot: (botId: string) => void;
}

/**
 * Flat Surface B multi-select chip picker for granting Bots access to a Background Agent.
 * Active chips use theme `--primary` fill (`bg-primary text-primary-foreground`).
 */
export function BotGrantsPicker({
  agentLabel,
  bots,
  selectedBotIds,
  onToggleBot,
}: BotGrantsPickerProps) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <span className="font-medium text-[12px] text-foreground">
          Allow these Bots to message {agentLabel}
        </span>
        <InfoTip label="About Bot access">
          Consumer OAuth sign-ins stay strictly private to your account.
        </InfoTip>
      </div>

      {bots.length === 0 ? (
        <p className="text-[12px] text-muted-foreground">
          You can assign Bots anytime from Connected workers.
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {bots.map((bot) => {
            const checked = selectedBotIds.includes(bot.id);
            return (
              <button
                aria-pressed={checked}
                className={cn(
                  "inline-flex h-7 max-md:min-h-11 cursor-pointer items-center gap-1.5 rounded-full border pr-3 pl-1.5 font-medium text-[12px] outline-none transition-colors duration-fast focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
                  checked
                    ? "border-transparent bg-primary text-primary-foreground"
                    : "border-hairline bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                )}
                key={bot.id}
                onClick={() => onToggleBot(bot.id)}
                type="button"
              >
                <span aria-hidden="true" className="inline-flex">
                  <AbstractAvatar
                    avatarDesign={bot.avatarDesign}
                    botId={bot.id}
                    name={bot.name}
                    seed={bot.avatarSeed}
                    size={18}
                  />
                </span>
                <span>{bot.name}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
