import type { ReactNode } from "react";
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogTitle,
} from "@/components/liquid-glass/glass-dialog";
import { useGlassTheme } from "@/hooks/use-glass-theme";

export {
  GlassDialogClose as GlassFormDialogButton,
  GlassDialogFooter as GlassFormDialogFooter,
} from "@/components/liquid-glass/glass-dialog";

export interface GlassFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Names the dialog: a fragment in title case, no full stop ("Your name"). */
  title: string;
  /** Only what the title cannot say, in a sentence or two. */
  description?: ReactNode;
  /** The form, ending in a `GlassFormDialogFooter` with Cancel first and the main action last. */
  children: ReactNode;
}

/**
 * A short form the page waits for, on the kit's liquid glass pane: a settings row's summary opens
 * it, one or two fields, Cancel and the main action.
 *
 * Heavier than the kit's defaults on purpose. A settings page behind it is rows of small text, so
 * the page dims further and the pane takes more of its own tone and more frost: nothing behind it
 * stays legible through the glass (QA directive 3).
 *
 * The pane itself never scrolls; a long body scrolls in its own element. A form with many fields
 * stays on `ui/dialog`.
 */
export function GlassFormDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
}: GlassFormDialogProps) {
  const theme = useGlassTheme();
  return (
    <GlassDialog
      // A canvas reads the theme when it mounts.
      key={theme}
      onOpenChange={(next) => onOpenChange(next)}
      open={open}
    >
      {/*
       * Frost over the whole page while the dialog is up, under the kit's dim. The kit's backdrop
       * only darkens; with this the rows behind are shapes, not words. Left out of the picture
       * the pane's glass takes of the page (`data-glass-skip`).
       */}
      {open ? (
        <div
          aria-hidden="true"
          className="liquid-fade-in pointer-events-none fixed inset-0 z-50 backdrop-blur-[6px]"
          data-glass-skip=""
        />
      ) : null}
      <GlassDialogContent blur={18} dim={0.42} tint={0.84}>
        <GlassDialogTitle>{title}</GlassDialogTitle>
        {description ? (
          <GlassDialogDescription>{description}</GlassDialogDescription>
        ) : null}
        {children}
      </GlassDialogContent>
    </GlassDialog>
  );
}
