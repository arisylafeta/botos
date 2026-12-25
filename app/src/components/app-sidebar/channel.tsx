import {
  IconEye,
  IconEyeOff,
  IconPencil,
  IconPin,
  IconPinnedOff,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { memo, useState } from "react";
import { DeleteBotDialog } from "@/components/channels/delete-bot-dialog";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { RenameConversationDialog } from "@/components/channels/rename-conversation-dialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { setChannelPinnedMutationOptions } from "@/lib/channels/mutations";
import { useHiddenChannels } from "@/lib/settings/hidden-channels";
import type { MessageListEmphasis } from "@/lib/settings/message-list";
import { ChannelItemContent } from "./channel-item-content";

/** The row look shared by every roster row, conversation or not-yet-started Bot. */
/*
 * On a phone a row is a full 52px thumb target (the DESIGN.md ceiling) and gives a little under the
 * finger the instant it lands, as a native list row does; `scale` stays on the compositor.
 */
export const ROSTER_ROW_CLASS =
  "flex w-full flex-row items-center gap-2.5 rounded-[10px] border-0 px-3 py-2 outline-none transition-[background-color,scale] duration-fast ease-out select-none [-webkit-touch-callout:none] [contain-intrinsic-size:auto_3.25rem] [content-visibility:auto] hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.985] active:bg-surface-pressed active:duration-instant motion-reduce:active:scale-100 max-md:min-h-[52px]";

/** The open row: a clean, borderless Surface B flat tonal highlight. */
export const ROSTER_ROW_SELECTED_CLASS =
  "bg-foreground/[0.08] border-0 shadow-none hover:bg-foreground/[0.08]";

/**
 * Memoized roster row: one Bot's conversation, or a group. `use-channel-events` preserves unchanged
 * row identity, and `content-visibility` keeps off-screen rows cheap without virtualization.
 *
 * Right-click opens Pin, Hide, Rename (groups only) and Delete. Rename is offered only to the person
 * who started the group, which is who the server lets rename it; a Bot's conversation is named by
 * its Bot. Deleting is confirmed in a dialog that names the channel.
 */
export const Channel = memo(function Channel({
  channelId,
  participantIds,
  name,
  preview,
  title,
  chosenName,
  lastMessageAt,
  pinned,
  canRename,
  canDeleteBot = false,
  unread,
  busy,
  emphasis,
}: {
  channelId: string;
  participantIds: string[];
  /** The Bot's name, or the group's. */
  name: string;
  /** The last message as one line, or null when nothing has been said. */
  preview: string | null;
  /** What the delete dialog calls it. */
  title: string;
  /** A group's chosen name, to rename from; empty while it is named for its Bots. */
  chosenName?: string;
  lastMessageAt?: string;
  pinned: boolean;
  /** Whether this person started the conversation, and so may rename it. The server's answer. */
  canRename: boolean;
  /** Whether this person may delete the Bot this direct row represents. */
  canDeleteBot?: boolean;
  unread: boolean;
  busy: boolean;
  emphasis: MessageListEmphasis;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // Whether this row's channel is the one on screen, as a boolean, so navigating between
  // channels re-renders the two rows whose answer changed rather than the whole roster.
  const isOpen = useParams({
    strict: false,
    select: (params) =>
      (params as { channelId?: string }).channelId === channelId,
  });
  const isGroup = participantIds.length > 1;
  const botId = !isGroup ? participantIds[0] : undefined;
  const deletesBot = Boolean(botId && canDeleteBot);
  const setPinned = useMutation(setChannelPinnedMutationOptions(queryClient));
  const { isHidden, setHidden } = useHiddenChannels();
  const hidden = isHidden(channelId);
  const [confirming, setConfirming] = useState(false);
  const [renaming, setRenaming] = useState(false);
  /**
   * Why a pin did not take, said on the row it was asked of.
   *
   * Pinning used to fail in total silence: the menu closed, the pin did not move, and nothing on
   * screen accounted for it — which reads as the app ignoring the click. There is no toast in this
   * app, and the row is where the person was looking, so the sentence goes here and is replaced by
   * the next attempt.
   */
  const [pinProblem, setPinProblem] = useState<string | null>(null);

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger>
          <Link
            // Two or more Bots is a group conversation, which has its own shared transcript.
            to={isGroup ? "/group/$channelId" : "/channel/$channelId"}
            params={{ channelId }}
            className={ROSTER_ROW_CLASS}
            activeProps={{ className: ROSTER_ROW_SELECTED_CLASS }}
          >
            <ChannelItemContent
              participantIds={participantIds}
              name={name}
              preview={preview}
              lastMessageAt={lastMessageAt}
              emphasis={emphasis}
              busy={busy}
              unread={unread}
              pinned={pinned}
            />
          </Link>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem
            onClick={() => {
              setPinProblem(null);
              setPinned.mutate(
                { channelId, pinned: !pinned },
                { onError: (thrown) => setPinProblem(thrown.message) },
              );
            }}
          >
            {pinned ? <IconPinnedOff /> : <IconPin />}
            {pinned ? "Unpin conversation" : "Pin conversation"}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => setHidden(channelId, !hidden)}>
            {hidden ? <IconEye /> : <IconEyeOff />}
            {hidden ? "Show in sidebar" : "Hide from sidebar"}
          </ContextMenuItem>
          {isGroup && canRename ? (
            <ContextMenuItem onClick={() => setRenaming(true)}>
              <IconPencil />
              Rename group…
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem
            variant="destructive"
            onClick={() => setConfirming(true)}
          >
            <IconTrash />
            {deletesBot
              ? "Delete Bot…"
              : isGroup
                ? "Delete group…"
                : "Delete conversation…"}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {pinProblem ? (
        <p className="px-2.5 pb-1 text-destructive text-xs" role="alert">
          {pinProblem}
        </p>
      ) : null}
      {isGroup ? (
        <RenameConversationDialog
          channelId={channelId}
          kind="group"
          onOpenChange={setRenaming}
          open={renaming}
          title={chosenName ?? ""}
        />
      ) : null}
      {deletesBot && botId ? (
        <DeleteBotDialog
          agentId={botId}
          // Away first when this Bot's channel is the one on screen.
          leave={isOpen ? () => navigate({ to: "/" }) : undefined}
          name={name}
          onOpenChange={setConfirming}
          open={confirming}
        />
      ) : (
        <DeleteConversationDialog
          channelId={channelId}
          // Away first when this row's channel is the one on screen.
          leave={isOpen ? () => navigate({ to: "/" }) : undefined}
          onOpenChange={setConfirming}
          open={confirming}
          title={title}
        />
      )}
    </>
  );
});
