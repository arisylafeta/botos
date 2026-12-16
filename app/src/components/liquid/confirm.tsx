import { AlertDialog } from "@base-ui/react/alert-dialog";
import { type ReactNode, useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { growFrom } from "@/components/ui/dialog";

export interface ConfirmOptions {
  /**
   * What is being asked, in two lines at most. A whole sentence ends in its mark
   * ("Delete “Atlas”?"); a fragment takes a capital on each word and no mark ("Rename Bot").
   */
  title: string;
  /** Only when it adds something the title cannot: short, whole sentences, never explaining the buttons. */
  description?: ReactNode;
  /** A verb or two for what agreeing does, in title case: "Delete Bot". Never "Yes" or "OK". */
  confirmLabel: string;
  /** The way out. "Cancel" unless the question has a better word for it. */
  cancelLabel?: string;
  /**
   * `default`: the confirming answer is the main action (tinted glass in `--primary`).
   * `destructive`: the answer removes something for good ("Delete Bot", "Remove person",
   * "Don't Save"): it is drawn in red, so every destructive confirm in the app looks alike.
   */
  tone?: "default" | "destructive";
}

export interface UseConfirm {
  /** Asks, and resolves `true` only for the confirming answer. Cancel and Escape resolve `false`. */
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  /** The alert itself. Render it once, anywhere in the component that asks. */
  dialog: ReactNode;
}

type Asked = { options: ConfirmOptions; answer: (agreed: boolean) => void };

/**
 * Asks a question that must be answered, from code.
 *
 * ```tsx
 * const { confirm, dialog } = useConfirm();
 * // …render {dialog} once, then:
 * if (await confirm({ title: "Delete “Atlas”?", confirmLabel: "Delete Bot", tone: "destructive" })) remove();
 * ```
 *
 * For what cannot be taken back. Something undoable is undone, or said with a toast.
 * A second question asked while one is open waits for the first answer.
 *
 * The same glass as `ui/dialog` (one dialog design across the app): the blurred scrim, the pane
 * that grows out of whatever was pressed, Cancel first and the answer last. An alert, so a press
 * outside does not answer it and focus starts on Cancel, the least destructive answer.
 */
export function useConfirm(): UseConfirm {
  const queue = useRef<Asked[]>([]);
  // The question on screen, also in a ref so asking never depends on a render having happened.
  const current = useRef<Asked | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [open, setOpen] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);

  const show = useCallback((next: Asked | null) => {
    current.current = next;
    setAsked(next);
    if (next) setOpen(true);
  }, []);

  const confirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        const next: Asked = { options, answer: resolve };
        if (current.current) queue.current.push(next);
        else show(next);
      }),
    [show],
  );

  // Answered once: a button, then the close it causes, must not answer twice.
  const answer = (agreed: boolean) => {
    const question = current.current;
    if (!question || !open) return;
    question.answer(agreed);
    setOpen(false);
  };

  const dialog = (
    <AlertDialog.Root
      onOpenChange={(next) => {
        // Escape, or anything else that closes it without a button: the answer is no.
        if (!next) answer(false);
      }}
      // Once the pane has left, the next question in line is asked.
      onOpenChangeComplete={(next) => {
        if (next) return;
        show(queue.current.shift() ?? null);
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
              {asked?.options.title}
            </AlertDialog.Title>
            {asked?.options.description ? (
              <AlertDialog.Description className="text-pretty text-muted-foreground text-sm leading-relaxed">
                {asked.options.description}
              </AlertDialog.Description>
            ) : null}
          </div>
          <div className="flex flex-row items-center justify-end gap-2 max-sm:*:flex-1">
            <Button
              onClick={() => answer(false)}
              ref={cancel}
              variant="secondary"
            >
              {asked?.options.cancelLabel ?? "Cancel"}
            </Button>
            <Button
              className={
                asked?.options.tone === "destructive"
                  ? "liquid-button-danger text-white"
                  : undefined
              }
              data-tone={asked?.options.tone ?? "default"}
              onClick={() => answer(true)}
            >
              {asked?.options.confirmLabel}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );

  return { confirm, dialog };
}
