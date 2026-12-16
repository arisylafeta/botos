import type * as React from "react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { isComposing } from "@/lib/composing";

/**
 * A short form asked over the page, on the app's one dialog (`ui/dialog`): a title, a field or
 * two, Cancel and the one answer. For a rename, an audience, an address. A long form is a page.
 *
 * MOUNT IT WHILE IT IS WANTED (`{editing ? <FormDialog … /> : null}`). It opens as it mounts and
 * owns its way out: Cancel, Escape, a press outside, or `onSubmit` resolving all close it first and
 * call `onClose` only once it has gone, so the caller can unmount it without cutting the motion
 * short. `onSubmit` that throws keeps it open; say why through `error`.
 *
 * Enter in a one-line field submits, handled here rather than left to the browser's implicit
 * submit, because the browser does not ask whether the Enter only confirmed a character an input
 * method was composing (Japanese, Chinese, Korean). A textarea keeps Enter for its line breaks.
 */
export function FormDialog({
  children,
  description,
  disabled = false,
  error,
  onClose,
  onSubmit,
  pending = false,
  pendingLabel,
  submitLabel,
  title,
}: {
  /** The fields. */
  children: React.ReactNode;
  description?: React.ReactNode;
  /** The answer cannot be given yet (an empty required field). */
  disabled?: boolean;
  /** Why the last answer failed, in a sentence. */
  error?: React.ReactNode;
  /** Called once the dialog has gone. */
  onClose: () => void;
  /** Resolve to close; throw (or reject) to stay open. */
  onSubmit: () => unknown | Promise<unknown>;
  pending?: boolean;
  /** "Saving…" */
  pendingLabel?: string;
  /** A verb or two in title case: "Save", "Publish". */
  submitLabel: string;
  title: string;
}) {
  const formId = useId();
  const [open, setOpen] = useState(true);
  const submit = async () => {
    if (disabled || pending) return;
    try {
      await onSubmit();
      setOpen(false);
    } catch {
      // The caller shows why through `error`; the dialog stays for another try.
    }
  };
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && !pending) setOpen(false);
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onClose();
      }}
      open={open}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? (
            <DialogDescription>{description}</DialogDescription>
          ) : null}
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          id={formId}
          noValidate
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              !(event.target instanceof HTMLInputElement)
            ) {
              return;
            }
            event.preventDefault();
            if (!isComposing(event)) void submit();
          }}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogBody className="gap-3 py-1">
            {children}
            {error ? (
              <p className="text-pretty text-destructive text-sm" role="alert">
                {error}
              </p>
            ) : null}
          </DialogBody>
        </form>
        <DialogFooter className="max-sm:*:flex-1">
          <Button
            disabled={pending}
            onClick={() => setOpen(false)}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            aria-busy={pending || undefined}
            disabled={disabled || pending}
            form={formId}
            type="submit"
          >
            {pending ? (pendingLabel ?? submitLabel) : submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
