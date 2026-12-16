import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useEdition } from "@/components/edition/for-a-team";
import { Button } from "@/components/ui/button";
import { growFrom } from "@/components/ui/dialog";
import { deleteChannelMutationOptions } from "@/lib/channels/mutations";
import { deleteQuestion } from "@/lib/delete-question";

/**
 * The question, naming the conversation by what the sidebar calls it (`conversationTitle`). A
 * conversation nobody has used yet has no name to quote.
 */
export function deleteConversationQuestion(title: string): string {
  return deleteQuestion(title, "Delete this conversation?");
}

/**
 * What deleting it does. Only a team has other people in a conversation, so only a team is told it
 * goes for everyone. The personal edition has one person, and an edition not known yet is told
 * nothing that could be wrong for either.
 */
export function deleteConversationOutcome(
  edition: "team" | "personal" | undefined,
): string {
  return edition === "team"
    ? "It disappears for everyone in the conversation."
    : "It's deleted, with all its messages.";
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
  const edition = useEdition();
  const deleteChannel = useMutation(deleteChannelMutationOptions(queryClient));
  const { reset } = deleteChannel;

  // A refusal from a previous attempt is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  /*
   * The pane stays up while the delete is out (the answer says it is working), closes when it lands,
   * and stays open with the reason when it is refused.
   */
  const confirm = async () => {
    try {
      if (leave) await leave();
      await deleteChannel.mutateAsync(channelId);
      onOpenChange(false);
    } catch {
      // The reason is on the mutation, drawn in the pane.
    }
  };
  const cancel = useRef<HTMLButtonElement>(null);

  return (
    /*
     * The app's one confirm design (the same as `useConfirm()` in components/liquid, which cannot
     * keep the pane up while the delete is out): the blurred scrim, the pane growing out of what
     * was pressed, Cancel first and focused, and the answer that removes it for good in red.
     */
    <AlertDialog.Root
      onOpenChange={(next) => {
        if (!deleteChannel.isPending) onOpenChange(next);
      }}
      open={open}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="liquid-scrim fixed inset-0 z-50" />
        <AlertDialog.Popup
          className="liquid-float-solid liquid-dialog -translate-x-1/2 -translate-y-1/2 fixed top-1/2 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-sm flex-col gap-5 rounded-float p-6 text-sm max-sm:p-5"
          data-slot="confirm"
          initialFocus={cancel}
          ref={growFrom}
        >
          <div className="flex flex-col gap-1.5">
            <AlertDialog.Title className="text-balance font-semibold text-foreground text-lg leading-snug tracking-[-0.01em]">
              {deleteConversationQuestion(title)}
            </AlertDialog.Title>
            <AlertDialog.Description className="text-pretty text-muted-foreground text-sm leading-relaxed">
              {deleteConversationOutcome(edition)}
            </AlertDialog.Description>
            {deleteChannel.error ? (
              <p className="mt-1 text-destructive text-sm" role="alert">
                {deleteChannel.error.message}
              </p>
            ) : null}
          </div>
          <div className="flex flex-row items-center justify-end gap-2 max-sm:*:flex-1">
            <Button
              disabled={deleteChannel.isPending}
              onClick={() => onOpenChange(false)}
              ref={cancel}
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              className="liquid-button-danger text-white"
              data-tone="destructive"
              disabled={deleteChannel.isPending}
              onClick={confirm}
            >
              {deleteChannel.isPending ? "Deleting…" : "Delete"}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
