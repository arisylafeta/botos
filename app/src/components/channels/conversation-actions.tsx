import { IconPin, IconPinnedOff, IconTrash } from "@tabler/icons-react";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useState } from "react";
import { SecondaryGlassButton } from "@/components/liquid";
import { conversationTitle } from "@/lib/channels/label";
import { setChannelPinnedMutationOptions } from "@/lib/channels/mutations";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { DeleteBotDialog } from "./delete-bot-dialog";
import { DeleteConversationDialog } from "./delete-conversation-dialog";

/**
 * Pin and Delete for the conversation that is open, in the Bot panel beside it.
 *
 * The same two actions as the sidebar row's right-click menu, which nobody finds without being told
 * it is there. Navigation is the caller's: `leave` takes the person off the conversation before it
 * is deleted from under them.
 *
 * Whether it is pinned comes from the sidebar's list, which is already loaded, because the
 * conversation's own read does not carry the member's pin. The list's first page always holds every
 * pinned conversation, so a conversation missing from the pages loaded so far is not pinned.
 *
 * Its name for the Delete question comes from the same list, for the same reason: the conversation's
 * own read carries only the channel `name`, which is its Bot's.
 */
export function ConversationActions({
  channelId,
  bot,
  leave,
}: {
  channelId: string;
  /** The Bot this single-threaded conversation belongs to, when deleting here should delete the Bot. */
  bot?: { id: string; name: string; canManage: boolean };
  leave: () => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const row = useInfiniteQuery({
    ...channelListQueryOptions(),
    select: (data) => {
      const channel = data.pages
        .flatMap((page) => page.channels)
        .find((candidate) => candidate.id === channelId);
      return {
        pinned: channel?.pinned ?? false,
        title: channel ? conversationTitle(channel) : "",
      };
    },
  }).data;
  const pinned = row?.pinned;
  const setPinned = useMutation(setChannelPinnedMutationOptions(queryClient));
  const [confirming, setConfirming] = useState(false);
  const deletesBot = Boolean(bot?.canManage);

  return (
    <section className="grid gap-2">
      {/* Headed like the profile's own sections, so it reads as about the conversation, not the Bot. */}
      <h2 className="font-medium text-muted-foreground text-xs">
        {deletesBot ? "Manage" : "This conversation"}
      </h2>
      <div className="flex flex-col gap-2">
        {/* The heading names the conversation, so the labels drop it; screen readers still hear it. */}
        <SecondaryGlassButton
          aria-label={pinned ? "Unpin conversation" : "Pin conversation"}
          className="w-full"
          disabled={pinned === undefined || setPinned.isPending}
          icon={pinned ? <IconPinnedOff /> : <IconPin />}
          iconPosition="start"
          onClick={() => setPinned.mutate({ channelId, pinned: !pinned })}
          size="sm"
        >
          {pinned ? "Unpin" : "Pin"}
        </SecondaryGlassButton>
        <SecondaryGlassButton
          aria-label={deletesBot ? "Delete Bot…" : "Delete conversation…"}
          className="w-full"
          icon={<IconTrash />}
          iconPosition="start"
          onClick={() => setConfirming(true)}
          size="sm"
          tone="danger"
        >
          {deletesBot ? "Delete Bot…" : "Delete…"}
        </SecondaryGlassButton>
      </div>
      {/* No toast in this app: why a pin did not take is said where it was asked for. */}
      {setPinned.error ? (
        <p className="text-destructive text-xs" role="alert">
          {setPinned.error.message}
        </p>
      ) : null}
      {deletesBot && bot ? (
        <DeleteBotDialog
          agentId={bot.id}
          leave={leave}
          name={bot.name}
          onOpenChange={setConfirming}
          open={confirming}
        />
      ) : (
        <DeleteConversationDialog
          channelId={channelId}
          leave={leave}
          onOpenChange={setConfirming}
          open={confirming}
          title={row?.title ?? ""}
        />
      )}
    </section>
  );
}
