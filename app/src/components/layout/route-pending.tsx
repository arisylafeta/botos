import { useRouterState } from "@tanstack/react-router";
import { ShimmerGroup } from "@/components/liquid/shimmer";
import {
  GroupedListSkeleton,
  PageHeaderSkeleton,
  TranscriptSkeleton,
} from "@/components/skeletons";
import { useOptionalSidebar } from "@/components/ui/sidebar";
import { PageColumn } from "./page-parts";
import { useSidebarToggleVisible } from "./sidebar-toggle";

/**
 * What a route shows while its code or data loads: the page's own frame (`PageColumn`'s bar and
 * prose column, a `PageHeader` and a card of rows), faded in after 150ms. A fast transition shows
 * nothing; a slow one shows the shape of a page instead of a blank void, with one "Loading".
 *
 * A conversation (`/bot`, `/channel/*`, `/group/*`, `/start/*`) shows the chat's own frame instead,
 * and Home a quiet empty pane: neither is a Settings page, so neither gets a list of rows.
 */
export function RoutePending() {
  const inShell = useOptionalSidebar() !== null;
  if (!inShell) {
    return (
      <div
        aria-busy="true"
        className="flex h-svh w-full overflow-hidden bg-background text-foreground"
        data-slot="route-pending"
        role="status"
      >
        <span className="sr-only">Loading</span>
      </div>
    );
  }
  return <ShellPending />;
}

/** A conversation's route: the direct Bot chat, a channel, a group, or a new chat being started. */
export function isChatPath(pathname: string): boolean {
  return (
    pathname === "/bot" ||
    pathname.startsWith("/bot/") ||
    pathname.startsWith("/channel/") ||
    pathname.startsWith("/group/") ||
    pathname.startsWith("/start/")
  );
}

function ShellPending() {
  const bar = useSidebarToggleVisible();
  // The location being loaded: `location` moves to it as soon as the navigation starts.
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  if (isChatPath(pathname)) return <TranscriptSkeleton />;
  if (pathname === "/") {
    return (
      <div
        aria-busy="true"
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        data-slot="route-pending"
        role="status"
      >
        <span className="sr-only">Loading</span>
      </div>
    );
  }
  return (
    <ShimmerGroup
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      label="Loading this page"
    >
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        data-slot="route-pending"
      >
        <PageColumn
          bar={bar}
          barContent={bar ? <span className="size-8" /> : undefined}
        >
          <PageHeaderSkeleton nested />
          <GroupedListSkeleton nested rows={4} />
        </PageColumn>
      </div>
    </ShimmerGroup>
  );
}
