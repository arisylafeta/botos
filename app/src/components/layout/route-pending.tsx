import { ShimmerGroup } from "@/components/liquid/shimmer";
import {
  GroupedListSkeleton,
  PageHeaderSkeleton,
} from "@/components/skeletons";
import { useOptionalSidebar } from "@/components/ui/sidebar";
import { PageColumn } from "./page-parts";
import { useSidebarToggleVisible } from "./sidebar-toggle";

/**
 * What a route shows while its code or data loads: the page's own frame (`PageColumn`'s bar and
 * prose column, a `PageHeader` and a card of rows), faded in after 150ms. A fast transition shows
 * nothing; a slow one shows the shape of a page instead of a blank void, with one "Loading".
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

function ShellPending() {
  const bar = useSidebarToggleVisible();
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
