import type { CSSProperties, ReactNode } from "react";
import { useEffect } from "react";
import { installSwipeBackGuard } from "@/lib/route-transition";
import { cn } from "@/lib/utils";

const VIEWPORT_STYLE: CSSProperties = {
  viewTransitionName: "supabots-page",
};

/**
 * Stable, unkeyed route transition viewport scoped to `view-transition-name: supabots-page`
 * so `MobileTabBar` and `AppSidebar` stay pinned outside native View Transitions without
 * ever unmounting `<Outlet />` or discarding unsent drafts on browsers without View Transitions.
 */
export function RouteTransitionViewport({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  useEffect(() => {
    installSwipeBackGuard();
  }, []);

  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
        className,
      )}
      data-slot="route-transition-viewport"
      style={VIEWPORT_STYLE}
    >
      {children}
    </div>
  );
}
