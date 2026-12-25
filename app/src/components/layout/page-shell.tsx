import { IconChevronLeft } from "@tabler/icons-react";
import { Link, type LinkProps } from "@tanstack/react-router";
import type * as React from "react";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import { PageColumn, PageHeader, type ShellWidth } from "./page-parts";
import { SidebarToggle, useSidebarToggleVisible } from "./sidebar-toggle";

/**
 * The frame every configuration screen sits in.
 *
 * WHAT THIS IS FIXING. Admin was nine pages that shared no layout: four container widths plus three
 * pages with no container at all, four heading sizes, four padding schemes, and a sidebar 20px wider
 * than the rest of the app. Three of those pages imported nothing from `components/ui` and drew
 * their own buttons, inputs and tables. The result did not read as a different screen, it read as a
 * different application — which is the impression an administrator forms at exactly the moment they
 * are deciding whether to trust it with credentials.
 *
 * The shape was never in doubt: Skills and Settings already had it. So this is that shape, extracted
 * once and used everywhere, INCLUDING by Skills and Settings. Leaving those two as hand-written
 * copies would mean three dialects rather than two, and the next screen somebody writes copies
 * whichever it happened to see first.
 */

export function PageShell({
  action,
  children,
  className,
  description,
  descriptionAsTooltip,
  info,
  title,
  width = "prose",
  backButton,
}: {
  /** Sits on the title's baseline. For the page's one primary verb, if it has one. */
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  description?: React.ReactNode;
  /** Move `description` into a `?` beside the title instead of a paragraph under it. */
  descriptionAsTooltip?: boolean;
  /** An explanation behind a `?` beside the title. */
  info?: React.ReactNode;
  title: string;
  width?: ShellWidth;
  backButton?: {
    linkProps: LinkProps;
    label: string;
    /** Drawn, but not a link: leaving now would lose what the page is waiting on. */
    disabled?: boolean;
  };
}) {
  /*
   * The bar carries the toggle and the Back link, and is drawn when it has at least one of them.
   * The screens with a Back link already drew exactly this bar, so for them nothing changes; what
   * changed is that a sidebar is now reason enough on its own, because the toggle has to sit at the
   * pane's left edge in both states and the prose column is centred — a control inside it would be
   * 400px from the edge it belongs to on a wide screen. With neither, `PageColumn` still draws a
   * title bar, but one that takes no room and only frosts in once the heading has scrolled away:
   * a 56px band holding nothing at rest would read as a layout bug rather than as chrome.
   *
   * The question is whether the toggle will DRAW, not whether a sidebar exists: it hides itself on
   * a desktop-width window while the sidebar is already open, which is most of the time on these
   * screens. Asking `useSidebarToggleVisible` rather than re-deriving the condition here is what
   * keeps the two from drifting apart and reintroducing that empty band. It also still answers false
   * on `/assist` and `/link/slack`, which draw PageShell directly under `_authed` with no sidebar
   * provider at all, so there is nothing for a toggle to act on there.
   */
  const showToggle = useSidebarToggleVisible();
  const bar = showToggle || !!backButton;

  const header = (
    <PageHeader
      action={action}
      description={description}
      descriptionAsTooltip={descriptionAsTooltip}
      info={info}
      title={title}
    />
  );

  const barContent = bar ? (
    <>
      {showToggle ? <SidebarToggle /> : null}
      {!backButton ? null : backButton.disabled ? (
        <Button
          className="text-muted-foreground"
          disabled
          size="sm"
          variant="ghost"
        >
          <IconChevronLeft />
          {backButton.label}
        </Button>
      ) : (
        <Button
          /*
           * A 32px button in a 48px bar. On a phone its hit area reaches 44px tall, 6px above and
           * below what is drawn, so the thumb finds it without the bar or the title moving.
           */
          className="relative text-muted-foreground after:absolute after:inset-x-0 after:-inset-y-[9px] hover:text-foreground md:after:hidden"
          render={(props) => <Link {...backButton.linkProps} {...props} />}
          size="sm"
          variant="ghost"
        >
          <IconChevronLeft />
          {backButton.label}
        </Button>
      )}
    </>
  ) : null;
  const barRow = bar ? (
    <div className="flex h-[calc(env(safe-area-inset-top)+3rem)] w-full shrink-0 items-center gap-1 px-3 pt-[env(safe-area-inset-top)] md:h-14 md:pt-0">
      {barContent}
    </div>
  ) : null;

  if (width === "full") {
    return (
      /*
       * Exactly the panel's height, never scrolls. `min-w-0` lets a table wider than the pane scroll
       * inside its own container instead of pushing the page sideways.
       */
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {barRow}
        <div
          className={cn(
            // 16px, the gutter the full-width content under it keeps, so the title lines up with it.
            "shrink-0 px-4",
            bar
              ? "pt-3 md:pt-4"
              : "pt-[calc(env(safe-area-inset-top)+1.5rem)] md:pt-10",
          )}
        >
          {header}
        </div>
        <div className={cn("mt-6 flex min-h-0 flex-1 flex-col", className)}>
          {children}
        </div>
      </div>
    );
  }

  return (
    <PageColumn
      bar={bar}
      barContent={barContent}
      barTitle={title}
      className={className}
      width={width === "wide" ? "wide" : "prose"}
    >
      {header}
      {children}
    </PageColumn>
  );
}

export { PageCard, PageEmpty, PageRows, PageSection } from "./page-parts";
