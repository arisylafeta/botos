import { IconClock, IconPlus } from "@tabler/icons-react";
import { Link, useRouter } from "@tanstack/react-router";
import { PrimaryButton } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * New routine, opening the create screen. `agentId` starts it out for one Bot.
 *
 * The view's one primary action: tinted glass on a page's title row, and in the empty state of a
 * list whose page has no such row. `variant` is kept for callers that passed one; both draw the
 * same button now, since a view never shows two of them.
 */
export function NewRoutineButton({
  agentId,
}: {
  agentId?: string;
  /** @deprecated Drawn the same either way. */
  variant?: "ghost" | "outline";
}) {
  // A list drawn with no router around it, as a skin's own tests draw it, has nowhere to link to.
  if (!useRouter({ warn: false })) return null;
  return (
    <PrimaryButton asChild className="shrink-0 font-medium" size="sm">
      {/* A link that reads as a button, as it did when `Button` drew it. */}
      <Link
        role="button"
        search={agentId ? { agentId } : {}}
        to="/routines/new"
      >
        <IconPlus aria-hidden="true" />
        New routine
      </Link>
    </PrimaryButton>
  );
}

/**
 * The clock beside a conversation's `+`: set up a routine for this Bot, posting here.
 *
 * Opens the same create screen as the Routines page, with the Bot and this conversation already
 * chosen, so the person only says what to do and when. A screen rather than a starter typed into the
 * box, because the box sends to the Bot and the Bot would then have to ask when.
 */
export function RoutineComposerButton({
  agentId,
  channelId,
}: {
  agentId: string;
  channelId: string;
}) {
  /*
   * A link needs a router to follow. The conversation always has one in the app; a conversation
   * drawn on its own, as its tests draw it, has nowhere to go, so it draws no clock.
   */
  if (!useRouter({ warn: false })) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label="Set up a routine"
            data-slot="composer-routine"
            render={(props) => (
              <Link
                {...props}
                search={{ agentId, channelId }}
                to="/routines/new"
              />
            )}
            size="icon"
            variant="ghost"
          >
            <IconClock className="size-5" />
          </Button>
        }
      />
      <TooltipContent>Set up a routine</TooltipContent>
    </Tooltip>
  );
}
