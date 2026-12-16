import { IconPlayerPause } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { LIQUID_INSET } from "@/components/bots/liquid";
import { Button } from "@/components/ui/button";
import { setBotPausedMutationOptions } from "@/lib/bot-lifecycle/mutations";
import { botLifecycleQueryOptions } from "@/lib/bot-lifecycle/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * "Paused, tap to resume", wherever a paused Bot is shown.
 *
 * Renders nothing while the Bot runs, or while its state is loading, so a surface can drop it in
 * above a conversation or a profile without deciding anything itself.
 */
export function BotPausedBanner({ agentId }: { agentId: string }) {
  const lifecycle = useQuery(botLifecycleQueryOptions(agentId));
  const resume = useMutation(setBotPausedMutationOptions(queryClient));
  if (!lifecycle.data?.paused) return null;
  return (
    <div
      className={cn(
        LIQUID_INSET,
        "mt-3 flex min-h-12 items-center gap-3 rounded-[12px] py-2 pr-2 pl-4",
      )}
    >
      <IconPlayerPause
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground"
        stroke={1.75}
      />
      <p className="min-w-0 flex-1 text-sm">
        <span className="font-medium">Paused.</span>{" "}
        <span className="text-muted-foreground">Nothing runs for you.</span>
      </p>
      <Button
        aria-busy={resume.isPending}
        className="shrink-0 rounded-full"
        disabled={resume.isPending}
        onClick={() => resume.mutate({ agentId, paused: false })}
        size="sm"
        variant="secondary"
      >
        {resume.isPending ? "Resuming…" : "Resume"}
      </Button>
    </div>
  );
}
