import { type ReactNode, useCallback, useState } from "react";
import {
  createConfirm,
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from "@/components/liquid-glass/glass-dialog";
import { useGlassTheme } from "@/hooks/use-glass-theme";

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
   * `default`: the confirming answer is the main action (`solid`). This is also right for a
   * destruction the person chose: they pressed Delete, so "Delete Bot" is the main action.
   *
   * `destructive`: only for a destruction the person did NOT set out to do, such as "Don't Save"
   * when they only closed a draft. The answer is then the kit's `destructive` (red words on the
   * quiet button), never the main action.
   */
  tone?: "default" | "destructive";
}

export interface UseConfirm {
  /** Asks, and resolves `true` only for the confirming answer. Cancel and Escape resolve `false`. */
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  /** The alert itself. Render it once, anywhere in the component that asks. */
  dialog: ReactNode;
}

/**
 * Asks a question that must be answered, as a liquid glass alert, from code.
 *
 * ```tsx
 * const { confirm, dialog } = useConfirm();
 * // …render {dialog} once, then:
 * if (await confirm({ title: "Delete “Atlas”?", confirmLabel: "Delete Bot" })) remove();
 * ```
 *
 * For what cannot be taken back. Something undoable is undone, or said with a toast.
 * A second question asked while one is open waits for the first answer. The pane is the kit's:
 * Cancel first, the confirming answer last, and no padding, corners or gaps of ours on it.
 */
export function useConfirm(): UseConfirm {
  const theme = useGlassTheme();
  // One asker, and so one controller, for the life of the component.
  const [ask] = useState(() => createConfirm<ConfirmOptions>());
  const [question, setQuestion] = useState<ConfirmOptions | null>(null);
  const [open, setOpen] = useState(false);

  const confirm = useCallback((options: ConfirmOptions) => ask(options), [ask]);

  const alert = (
    <GlassDialog
      alert
      controller={ask.controller}
      onOpenChange={(next: boolean) => setOpen(next)}
      // A canvas reads the theme when it mounts, so a theme switch redraws the pane.
      key={theme}
      // The question on show is the one being asked now, not the last one queued.
      onPayloadChange={(payload) =>
        setQuestion((payload as ConfirmOptions | undefined) ?? null)
      }
    >
      {/*
       * Over a page of rows and small text: more of the pane's own tone and a deeper frost than
       * the kit's 0.6 / 10px, and a darker dim, so nothing behind can be read through it.
       */}
      <GlassDialogContent blur={22} dim={0.42} tint={0.84}>
        <GlassDialogTitle>{question?.title}</GlassDialogTitle>
        {question?.description ? (
          <GlassDialogDescription>
            {question.description}
          </GlassDialogDescription>
        ) : null}
        <GlassDialogFooter>
          <GlassDialogClose>
            {question?.cancelLabel ?? "Cancel"}
          </GlassDialogClose>
          <GlassDialogClose
            value="confirm"
            // The app's own primary, not the kit's blue.
            className={
              question?.tone === "destructive"
                ? undefined
                : "bg-primary! text-primary-foreground! hover:bg-primary/85!"
            }
            variant={question?.tone === "destructive" ? "destructive" : "solid"}
          >
            {question?.confirmLabel}
          </GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );

  const dialog = (
    <>
      {/*
       * The page goes out of focus while a question is open, as it does behind `ui/dialog`. The
       * kit pictures the page for its glass and skips this layer, so the pane still bends the
       * sharp page, not a blur of it.
       */}
      {open ? (
        <div
          aria-hidden="true"
          className="liquid-fade-in pointer-events-none fixed inset-0 z-40 backdrop-blur-[8px]"
          data-glass-skip=""
        />
      ) : null}
      {alert}
    </>
  );

  return { confirm, dialog };
}
