import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from "@/components/liquid-glass/glass-dialog";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { deleteChannelMutationOptions } from "@/lib/channels/mutations";
import { openingOf } from "@/lib/voice/cut";

/** How much of a conversation's name the question quotes before it is cut. */
const TITLE_LIMIT = 60;

/**
 * The question, naming the conversation by what the sidebar calls it (`conversationTitle`). A
 * conversation nobody has used yet has no name to quote.
 */
export function deleteConversationQuestion(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return "Delete this conversation?";
  const shown =
    trimmed.length > TITLE_LIMIT
      ? `${openingOf(trimmed, TITLE_LIMIT).trimEnd()}…`
      : trimmed;
  return `Delete “${shown}”?`;
}

/**
 * Confirms deleting a conversation, naming it, and deletes it.
 *
 * `title` is the conversation's own name, never its channel `name`: that is the Bot's for every
 * one-Bot conversation, and "Delete Personal Assistant?" asked about the wrong thing.
 *
 * Shared by the sidebar row's menu and the Bot panel beside an open conversation, so both ask the
 * same question and fail the same way. `leave` runs before the delete when the conversation is the
 * one on screen: the roster invalidates the moment the delete lands, and whatever drew this dialog
 * can unmount while the rest of the work is still owed, leaving somebody looking at a conversation
 * that no longer exists. Leaving first is safe in the other direction: a refused delete puts them on
 * the roster with the conversation still in it, and the dialog says why.
 */
export function DeleteConversationDialog({
  channelId,
  leave,
  onOpenChange,
  open,
  title,
}: {
  channelId: string;
  /** Navigates away from the conversation. Only passed where it is the one on screen. */
  leave?: () => Promise<unknown>;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  /** What the conversation is called (`conversationTitle`), or empty when it has no name yet. */
  title: string;
}) {
  const queryClient = useQueryClient();
  const deleteChannel = useMutation(deleteChannelMutationOptions(queryClient));
  const { reset } = deleteChannel;

  // A refusal from a previous attempt is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  /*
   * The kit's Close part runs this before it closes: the pane stays up and the answer shows it is
   * working while the promise is out, closes when it resolves, and stays open when it rejects. So
   * a refused delete throws here, and the reason (on the mutation) is drawn in the pane.
   */
  const confirm = async () => {
    if (leave) await leave();
    await deleteChannel.mutateAsync(channelId);
  };
  const theme = useGlassTheme();

  return (
    // The kit's glass pane, laid out as an alert: Cancel first, the answer that does it last. The
    // person pressed Delete to get here, so the answer is the main action, not a red one.
    <GlassDialog
      key={theme}
      onOpenChange={(next) => onOpenChange(next)}
      open={open}
    >
      <GlassDialogContent dim={0.32} tint={0.8}>
        <GlassDialogTitle>{deleteConversationQuestion(title)}</GlassDialogTitle>
        <GlassDialogDescription>
          It disappears for everyone in the conversation.
        </GlassDialogDescription>
        {deleteChannel.error ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {deleteChannel.error.message}
          </p>
        ) : null}
        <GlassDialogFooter>
          <GlassDialogClose>Cancel</GlassDialogClose>
          <GlassDialogClose action={confirm} variant="solid">
            {deleteChannel.isPending ? "Deleting…" : "Delete"}
          </GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );
}
