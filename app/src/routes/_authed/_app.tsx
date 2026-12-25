import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { AmbientBackdrop } from "@/components/layout/ambient-backdrop";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { RouteTransitionViewport } from "@/components/layout/route-transition-viewport";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { UpdateBanner } from "@/components/layout/update-banner";
import {
  MobileTabBar,
  MobileTabBarShell,
} from "@/components/navigation/mobile-tab-bar";
import { SidebarInset } from "@/components/ui/sidebar";
import { useDismissBootShell } from "@/lib/boot-shell";

export const Route = createFileRoute("/_authed/_app")({
  component: RouteComponent,
});

function RouteComponent() {
  // The real shell is in the DOM from here: the boot frame index.html drew can go.
  useDismissBootShell();
  return (
    /*
     * Full-bleed edge-to-edge split layout: seamless sidebar separated from the full-height
     * content canvas by a single subtle hairline. Floating controls (header pills, composer,
     * popovers, dropdowns) carry Liquid Glass over the calm neutral canvas.
     *
     * One viewport, never scrolls: panes scroll inside the shell. A growable shell lets the
     * transcript's scroller size against the page, grow it, and grow again. Admin and settings
     * share the same split shell.
     */
    <SidebarShell>
      <MobileTabBarShell>
        <AppSidebar />
        {/* `isolate` keeps the ambient backdrop (z -1) above the panel's own background. */}
        <SidebarInset className="isolate h-full min-h-0 overflow-hidden">
          <AmbientBackdrop />
          <ConnectionBanner />
          <UpdateBanner />
          <RouteTransitionViewport>
            <Outlet />
          </RouteTransitionViewport>
        </SidebarInset>
        {/* Outside the panel: a blurred panel would become the bar's containing block. */}
        <MobileTabBar />
      </MobileTabBarShell>
    </SidebarShell>
  );
}
