import type { ComponentType, ReactNode } from "react";
import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";

/**
 * What a secondary section says when it has nothing to list: one row where its rows would be.
 *
 * Automatic learning has several lists on a view, and an empty box for each stacked three of them
 * down the page. The view's main list keeps the empty state; the others say it in a line.
 */
export function QuietRow({
  children,
  icon: Icon,
  title,
}: {
  children?: ReactNode;
  icon: ComponentType<{ className?: string }>;
  title: string;
}) {
  return (
    <PageRows>
      <Item size="sm">
        <ItemMedia variant="icon">
          <Icon className="text-muted-foreground" />
        </ItemMedia>
        <ItemContent>
          <ItemTitle className="font-normal text-muted-foreground">
            {title}
          </ItemTitle>
          {children ? (
            <ItemDescription className="line-clamp-none">
              {children}
            </ItemDescription>
          ) : null}
        </ItemContent>
      </Item>
    </PageRows>
  );
}
