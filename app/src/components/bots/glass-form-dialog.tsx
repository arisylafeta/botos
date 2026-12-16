import type * as React from "react";
import { useId, useState } from "react";
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from "@/components/liquid-glass/glass-dialog";
import { useGlassTheme } from "@/hooks/use-glass-theme";

/**
 * A short form asked over the page, in the kit's glass pane: a title, a field or two, Cancel and
 * the one answer. For a rename, an audience, an address. A long form is a page or a drawer.
 *
 * MOUNT IT WHILE IT IS WANTED (`{editing ? <GlassFormDialog … /> : null}`). It opens as it mounts
 * and owns its way out: Cancel, Escape, a press outside, or `onSubmit` resolving all close the
 * pane first and call `onClose` only once it has sunk away, so the caller can unmount it without
 * cutting the motion short. `onSubmit` that throws keeps it open; say why through `error`.
 *
 * The pane's layout is the kit's (docs: liquid-glass skill, "The dialog's pane never scrolls").
 * Fields inside are the foundation's `.liquid-field` inputs; long content scrolls in the body.
 */
export function GlassFormDialog({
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
  /** Called once the pane has gone. */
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
  const theme = useGlassTheme();
  const [open, setOpen] = useState(true);
  return (
    <GlassDialog
      // A canvas reads the theme when it mounts, so a theme switch redraws the pane.
      key={theme}
      onOpenChange={(next) => {
        if (!next && !pending) setOpen(false);
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onClose();
      }}
      open={open}
    >
      {/* Over a page of rows and small text: a little more of the pane's own tone, as `useConfirm`. */}
      <GlassDialogContent tint={0.76}>
        <GlassDialogTitle>{title}</GlassDialogTitle>
        {description ? (
          <GlassDialogDescription>{description}</GlassDialogDescription>
        ) : null}
        <form
          className="flex min-h-0 flex-col gap-3 overflow-y-auto px-0.5 py-1"
          id={formId}
          onSubmit={async (event) => {
            event.preventDefault();
            if (disabled || pending) return;
            try {
              await onSubmit();
              setOpen(false);
            } catch {
              // The caller shows why through `error`; the pane stays for another try.
            }
          }}
        >
          {children}
          {error ? (
            <p className="text-pretty text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
        </form>
        <GlassDialogFooter>
          <GlassDialogClose disabled={pending}>Cancel</GlassDialogClose>
          <GlassDialogClose
            aria-busy={pending || undefined}
            disabled={disabled || pending}
            form={formId}
            type="submit"
            variant="solid"
          >
            {pending ? (pendingLabel ?? submitLabel) : submitLabel}
          </GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );
}
