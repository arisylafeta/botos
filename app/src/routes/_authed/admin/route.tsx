import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { AmbientBackdrop } from "@/components/layout/ambient-backdrop";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import {
  MobileTabBar,
  MobileTabBarShell,
} from "@/components/navigation/mobile-tab-bar";
import { SidebarInset } from "@/components/ui/sidebar";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { currentUserQueryOptions } from "../../../lib/auth/queries";

export const Route = createFileRoute("/_authed/admin")({
  /*
   * Admin is for an admin, in every edition. In the personal edition the one person is the admin:
   * single-user mode signs them in as one (`DEV_ACTOR` on the server).
   *
   * The edition is read first, though nothing here depends on it: a page that draws something else
   * in the personal edition (`components/edition/for-a-team.tsx`) then knows which on its first
   * frame. One that could not be read is the team edition, as everywhere else.
   */
  beforeLoad: async ({ context }) => {
    await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    const user = await context.queryClient.ensureQueryData(
      currentUserQueryOptions(),
    );
    if (!isOrganizationAdmin(user?.role)) {
      throw redirect({ to: "/" });
    }
  },
  component: RouteComponent,
});

function RouteComponent() {
  return (
    // The same inset panel as the app's shell; see `_app.tsx`.
    <SidebarShell className="h-dvh overflow-hidden">
      {/*
       * On a phone, the app's tab bar too: the same foot on every screen, its last item opening
       * this shell's sections. See `mobile-tab-bar.tsx`.
       */}
      <MobileTabBarShell>
        <AdminSidebar />
        {/* Same backdrop as the app and Settings, so Admin's glass frosts over the same scene. */}
        <SidebarInset className="isolate min-h-0 min-w-0 overflow-hidden">
          <AmbientBackdrop />
          <ConnectionBanner />
          {/* Admin's screens list every Bot in the organization (lib/agents/list-scope.tsx). */}
          <BotListScopeProvider scope="organization">
            <Outlet />
          </BotListScopeProvider>
        </SidebarInset>
        <MobileTabBar />
      </MobileTabBarShell>
    </SidebarShell>
  );
}
