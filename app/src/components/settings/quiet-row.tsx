import type * as React from "react";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";

/**
 * A section that has nothing to list yet, said as one row in the section's own card.
 *
 * For a settings page made of several short sections, where a full empty state per section would
 * turn the page into a stack of placeholders. It has the shape of the rows that will replace it
 * (icon tile, title, one line under it), so the page keeps its rhythm when the first one arrives.
 * A section that is the whole page still uses `PageEmpty`.
 */
export function QuietRow({
  action,
  children,
  icon: Icon,
  title,
}: {
  /** The one next step, if this person can take it. */
  action?: React.ReactNode;
  /** How something gets here, in a sentence. */
  children: React.ReactNode;
  icon: React.ComponentType<{ className?: string }>;
  title: string;
}) {
  return (
    <Item data-slot="quiet-row" size="sm">
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {children}
        </ItemDescription>
      </ItemContent>
      {action ? (
        <ItemActions className="max-sm:basis-full max-sm:pl-11">
          {action}
        </ItemActions>
      ) : null}
    </Item>
  );
}
