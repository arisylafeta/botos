import type { ReactElement, ReactNode } from "react";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { cn } from "@/lib/utils";

export interface ListRowProps {
  /** The leading mark: an avatar, or an icon (pass `mediaVariant="icon"` for the 32px tile). */
  media?: ReactNode;
  mediaVariant?: "default" | "icon" | "image";
  /** One line, cut with an ellipsis. Pass a string so the whole of it becomes the tooltip. */
  title: ReactNode;
  /** A status beside the title: a `Pill`. Never a dot on the avatar's corner. */
  status?: ReactNode;
  /** The second line: who, when, how many. One line, quieter and smaller than the title. */
  meta?: ReactNode;
  /**
   * The row's one setting: a `SwitchField`, a small `Select`. On a desktop it sits before the
   * actions. On a phone it drops to a line of its own under the text, so the title keeps its width.
   */
  control?: ReactNode;
  /** The end of the row: `RowActions`, a chevron. */
  actions?: ReactNode;
  /** Makes the whole row a link or a button. */
  render?: ReactElement;
  /** `card` draws the row as its own glass card (a grid or a short stack), not inside `PageRows`. */
  variant?: "plain" | "card";
  className?: string;
}

/**
 * The row every list is made of: a mark, a title with its status, one line of meta, and the
 * actions grouped at the end.
 *
 * The hierarchy is fixed so lists agree with each other: the title is `text-sm font-medium` and
 * never wraps; the status sits on the title's line after it and never shrinks; the meta line is
 * `text-xs` muted and never wraps; the actions never shrink and never push into the title, which
 * is the part that gives way. A long title ends in an ellipsis, with the whole of it on hover.
 */
export function ListRow({
  media,
  mediaVariant = "default",
  title,
  status,
  meta,
  control,
  actions,
  render,
  variant = "plain",
  className,
}: ListRowProps) {
  return (
    <Item
      className={cn(control ? "md:flex-nowrap" : "flex-nowrap", className)}
      data-slot="list-row"
      render={render}
      size="sm"
      variant={variant === "card" ? "outline" : "default"}
    >
      {media ? (
        <ItemMedia
          className="translate-y-0! self-center!"
          variant={mediaVariant}
        >
          {media}
        </ItemMedia>
      ) : null}
      <ItemContent className="min-w-0 basis-0">
        <div className="flex min-w-0 items-center gap-2">
          <ItemTitle
            className="block min-w-0 truncate"
            title={typeof title === "string" ? title : undefined}
          >
            {title}
          </ItemTitle>
          {status ? <span className="flex shrink-0">{status}</span> : null}
        </div>
        {meta ? (
          <ItemDescription className="line-clamp-1 max-md:line-clamp-2 max-sm:text-xs">
            {meta}
          </ItemDescription>
        ) : null}
      </ItemContent>
      {control ? (
        /*
         * `order-last` and a full line below 768px, indented to the text's left edge (the 32px
         * mark and its 12px gap); inline, before the actions, above it.
         */
        <div
          className={cn(
            "flex shrink-0 items-center max-md:order-last max-md:basis-full",
            media ? "max-md:pl-11" : null,
          )}
          data-slot="list-row-control"
        >
          {control}
        </div>
      ) : null}
      {actions ? (
        <ItemActions className="shrink-0">{actions}</ItemActions>
      ) : null}
    </Item>
  );
}
