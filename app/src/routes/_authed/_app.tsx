import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { UpdateBanner } from "@/components/layout/update-banner";
import {
  MobileTabBar,
  MobileTabBarShell,
} from "@/components/navigation/mobile-tab-bar";
import { SidebarInset } from "@/components/ui/sidebar";
import { useActiveSkin } from "@/skins/registry";

export const Route = createFileRoute("/_authed/_app")({
  component: RouteComponent,
});

function RouteComponent() {
  const { Frame } = useActiveSkin();

  if (Frame) {
    return (
      <Frame>
        <Outlet />
      </Frame>
    );
  }

  return (
    /*
     * The window is the backdrop: calm washes that the sidebar sits on directly. The page is a
     * frosted panel inset 8px from the window's edge, so the sidebar and the edge read as one frame
     * and the page as the thing floating in it. On a phone the panel is the whole screen.
     *
     * One viewport, never scrolls: panes scroll inside the panel, which is also what keeps its
     * rounded corners on screen. A growable shell lets the transcript's scroller size against the
     * page, grow it, and grow again. Admin and settings use the same panel.
     */
    <SidebarShell className="h-svh overflow-hidden">
      <MobileTabBarShell>
        <AppSidebar />
        <SidebarInset className="min-h-0 overflow-hidden">
          <ConnectionBanner />
          <UpdateBanner />
          <Outlet />
        </SidebarInset>
        {/* Outside the panel: a blurred panel would become the bar's containing block. */}
        <MobileTabBar />
      </MobileTabBarShell>
    </SidebarShell>
  );
}
