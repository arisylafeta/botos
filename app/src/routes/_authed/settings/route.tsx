import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AmbientBackdrop } from "@/components/layout/ambient-backdrop";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { RouteTransitionViewport } from "@/components/layout/route-transition-viewport";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import {
  MobileTabBar,
  MobileTabBarShell,
} from "@/components/navigation/mobile-tab-bar";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { NotFound, RouteError } from "@/components/states";
import { SidebarInset } from "@/components/ui/sidebar";

export const Route = createFileRoute("/_authed/settings")({
  component: RouteComponent,
  /*
   * A settings address that doesn't exist says so inside the panel, with the sidebar still there
   * to pick a real one from. A page that threw is caught here too, as the last net under the
   * router's own boundary.
   */
  notFoundComponent: () => <NotFound layout="embedded" />,
  errorComponent: RouteError,
});

function RouteComponent() {
  return (
    // The same inset panel as the app's shell; see `_app.tsx`.
    <SidebarShell>
      {/*
       * On a phone, the app's tab bar too: the same foot on every screen, its last item opening
       * this shell's sections. See `mobile-tab-bar.tsx`.
       */}
      <MobileTabBarShell>
        <SettingsSidebar />
        {/* Same backdrop as the app shell, so picking one in Appearance shows it right here. */}
        <SidebarInset className="isolate h-full min-h-0 min-w-0 overflow-hidden">
          <AmbientBackdrop />
          <ConnectionBanner />
          <RouteTransitionViewport>
            <Outlet />
          </RouteTransitionViewport>
        </SidebarInset>
        <MobileTabBar />
      </MobileTabBarShell>
    </SidebarShell>
  );
}
