import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useEdition } from "@/components/edition/for-a-team";
import { Button } from "@/components/ui/button";
import { growFrom } from "@/components/ui/dialog";
import { deleteAgentMutationOptions } from "@/lib/agents/mutations";
import { deleteQuestion } from "@/lib/delete-question";

/**
 * The question, naming the Bot. Falls back to "Delete this Bot?" when its name is empty.
 */
export function deleteBotQuestion(name: string): string {
  return deleteQuestion(name, "Delete this Bot?");
}

/**
 * Confirms deleting a Bot, naming it, and deletes it.
 *
 * Shared by the sidebar row's right-click menu and the Bot panel beside an open conversation, so
 * both ask the same question and fail the same way. `leave` runs before the delete when the Bot or
 * its conversation is on screen, preventing a 404 flash while the sidebar refreshes.
 */
export function DeleteBotDialog({
  agentId,
  leave,
  name,
  onOpenChange,
  open,
}: {
  agentId: string;
  /** Navigates away from the Bot or its conversation. Only passed when it is on screen. */
  leave?: () => Promise<unknown>;
  name: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const queryClient = useQueryClient();
  const edition = useEdition();
  const deleteBot = useMutation(deleteAgentMutationOptions(queryClient));
  const { reset } = deleteBot;

  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const confirm = async () => {
    try {
      if (leave) await leave();
      await deleteBot.mutateAsync(agentId);
      onOpenChange(false);
    } catch {
      // The reason is on the mutation, drawn in the pane.
    }
  };
  const cancel = useRef<HTMLButtonElement>(null);

  return (
    <AlertDialog.Root
      onOpenChange={(next) => {
        if (!deleteBot.isPending) onOpenChange(next);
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
              {deleteBotQuestion(name)}
            </AlertDialog.Title>
            <AlertDialog.Description className="text-pretty text-muted-foreground text-sm leading-relaxed">
              {edition === "team"
                ? "It's deleted for everyone and can no longer reply. You can't undo this."
                : "It's removed from your Bots list and can no longer reply. You can't undo this."}
            </AlertDialog.Description>
            {deleteBot.error ? (
              <p className="mt-1 text-destructive text-sm" role="alert">
                {deleteBot.error.message}
              </p>
            ) : null}
          </div>
          <div className="flex flex-row items-center justify-end gap-2 max-sm:*:flex-1">
            <Button
              disabled={deleteBot.isPending}
              onClick={() => onOpenChange(false)}
              ref={cancel}
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              className="liquid-button-danger text-white"
              data-tone="destructive"
              disabled={deleteBot.isPending}
              onClick={confirm}
            >
              {deleteBot.isPending ? "Deleting…" : "Delete Bot"}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
