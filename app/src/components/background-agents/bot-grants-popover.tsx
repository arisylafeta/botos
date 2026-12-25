import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { GlassSwitch } from "@/components/liquid";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";
import { cn } from "@/lib/utils";

export interface GrantableBot {
  id: string;
  name: string;
  avatarSeed: string;
  avatarDesign?: BotAvatarDesign | null;
}

export interface BotGrantsPopoverProps {
  agentId: string;
  agentName: string;
  bots: readonly GrantableBot[];
  grantedBotIds: readonly string[];
  busyBotId?: string | null;
  onToggleGrant: (botId: string, granted: boolean) => void;
}

/**
 * 1-click frosted `.liquid-float` `[avatars] N Bots` assignment popover on a connected worker row.
 * Uses Base UI Popover (portalled so it never clips inside grouped PageRows).
 */
export function BotGrantsPopover({
  agentName,
  bots,
  grantedBotIds,
  busyBotId = null,
  onToggleGrant,
}: BotGrantsPopoverProps) {
  const grantedSet = new Set(grantedBotIds);
  const grantedBots = bots.filter((bot) => grantedSet.has(bot.id));
  const grantedCount =
    grantedBots.length > 0 ? grantedBots.length : grantedSet.size;

  const pillLabel =
    grantedCount === 0
      ? "+ Assign Bot"
      : grantedCount === 1
        ? (grantedBots[0]?.name ?? "1 Bot")
        : `${grantedCount} Bots`;

  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Assign Bots to ${agentName} (${pillLabel})`}
        className={cn(
          "inline-flex h-7 shrink-0 cursor-pointer select-none items-center gap-1.5 whitespace-nowrap rounded-full border border-hairline bg-secondary pr-2.5 pl-1.5 font-medium text-[11.5px] text-foreground outline-none transition-[background-color,border-color] duration-fast ease-out hover:border-foreground/15 hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
          grantedBots.length === 0 && "pl-2.5 text-muted-foreground",
        )}
        data-slot="bot-grant-pill"
        type="button"
      >
        {grantedBots.length > 0 ? (
          <span
            aria-hidden="true"
            className="inline-flex items-center [&>span+span]:-ml-1.5"
          >
            {grantedBots.slice(0, 3).map((bot) => (
              <span className="inline-flex" key={bot.id}>
                <AbstractAvatar
                  avatarDesign={bot.avatarDesign}
                  botId={bot.id}
                  name={bot.name}
                  seed={bot.avatarSeed}
                  size={18}
                />
              </span>
            ))}
          </span>
        ) : null}
        <span className="tabular-nums">{pillLabel}</span>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        className="w-60 gap-1.5 rounded-[16px] p-2"
        side="bottom"
        sideOffset={6}
      >
        <PopoverTitle className="px-2 pt-1 pb-1 font-semibold text-[11px] text-muted-foreground">
          Bots allowed to message {agentName}
        </PopoverTitle>
        {bots.length === 0 ? (
          <p className="px-2 py-2 text-[12px] text-muted-foreground">
            Create a Bot first to grant it Background Agent access.
          </p>
        ) : (
          <div className="flex flex-col gap-0.5">
            {bots.map((bot) => {
              const checked = grantedSet.has(bot.id);
              const pending = busyBotId === bot.id;
              return (
                <div
                  className="flex items-center justify-between gap-2.5 rounded-[10px] px-2 py-1.5 text-[12.5px] transition-colors hover:bg-surface-hover"
                  key={bot.id}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <AbstractAvatar
                      avatarDesign={bot.avatarDesign}
                      botId={bot.id}
                      name={bot.name}
                      seed={bot.avatarSeed}
                      size={20}
                    />
                    <span className="truncate font-medium text-foreground">
                      {bot.name}
                    </span>
                  </span>
                  <GlassSwitch
                    aria-label={`Allow ${bot.name} to message ${agentName}`}
                    checked={checked}
                    disabled={pending}
                    onCheckedChange={(next) => onToggleGrant(bot.id, next)}
                    size="sm"
                  />
                </div>
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
