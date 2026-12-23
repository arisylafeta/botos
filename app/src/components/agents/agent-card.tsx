import { IconArrowRight } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { LIQUID_CARD, LIQUID_FOCUS } from "@/components/bots/liquid";
import { Button } from "@/components/ui/button";
import type { AgentProfile } from "@/lib/agents/queries";
import { cn } from "@/lib/utils";

/**
 * A Bot in a grid: an L3 card. Hover and press change its fill and nothing else moves but a slight
 * give on press; never blurred, since a grid draws many of them.
 */
const CARD = cn(
  LIQUID_CARD,
  "transition-[background-color,transform] duration-150 ease-out motion-reduce:transition-none",
  "hover:bg-[color-mix(in_oklch,var(--foreground)_4%,var(--card))] active:scale-[0.98] active:bg-[color-mix(in_oklch,var(--foreground)_7%,var(--card))] motion-reduce:active:scale-100",
  "dark:hover:bg-[color-mix(in_oklch,var(--foreground)_6%,var(--card))] dark:active:bg-[color-mix(in_oklch,var(--foreground)_9%,var(--card))]",
);

export function AgentCard({
  agent,
  appearance = "compact",
}: {
  agent: AgentProfile;
  appearance?: "compact" | "row";
}) {
  if (appearance === "row") {
    return (
      /*
       * The avatar beside the name rather than above it: a tall card left most of its height empty
       * between the two, and a row reads the name and what the Bot is for in one glance.
       */
      <div className={cn(CARD, "flex h-16 min-w-0 items-center gap-3 px-3")}>
        <div aria-hidden="true" className="flex shrink-0">
          <AbstractAvatar
            avatarDesign={agent.avatarDesign}
            botId={agent.id}
            name={agent.name}
            seed={agent.avatarSeed}
            size={32}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-sm font-medium" title={agent.name}>
            {agent.name}
          </span>
          <span
            className="truncate text-muted-foreground text-sm sm:text-xs"
            title={agent.roleDescription}
          >
            {agent.roleDescription}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        CARD,
        "relative flex h-40 w-full min-w-0 flex-col gap-2 overflow-hidden p-4",
      )}
    >
      <div aria-hidden="true" className="mb-1 flex shrink-0">
        <AbstractAvatar
          avatarDesign={agent.avatarDesign}
          botId={agent.id}
          name={agent.name}
          seed={agent.avatarSeed}
          size={32}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <span
          className="line-clamp-1 break-words text-sm font-medium leading-5"
          title={agent.name}
        >
          {agent.name}
        </span>
        <span
          className="line-clamp-2 break-words text-muted-foreground text-xs leading-4"
          title={agent.roleDescription}
        >
          {agent.roleDescription}
        </span>
      </div>
      <div className="mt-auto flex shrink-0 items-center justify-between pt-2">
        {/* Extend the details link across the card without nesting interactive elements. */}
        <Button
          variant="ghost"
          size="xs"
          aria-label={`View details for ${agent.name}`}
          className={cn(
            LIQUID_FOCUS,
            "-ml-2 rounded-full text-muted-foreground after:absolute after:inset-0 hover:bg-transparent",
          )}
          render={<Link params={{ agentId: agent.id }} to="/bots/$agentId" />}
        >
          Details
        </Button>
        <IconArrowRight
          aria-hidden="true"
          className="size-4 text-muted-foreground"
          stroke={1.75}
        />
      </div>
    </div>
  );
}
