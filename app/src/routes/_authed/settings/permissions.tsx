import { createFileRoute } from "@tanstack/react-router";
import { CapabilitiesSection } from "@/components/admin/controls/capabilities-section";
import { TeamPage } from "@/components/edition/for-a-team";
import { PageShell } from "@/components/layout/page-shell";
import { BoundariesPermissionsTabs } from "@/components/settings/boundaries-tabs";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { requireWorkspaceAdmin } from "@/lib/settings/admin-guard";

export const Route = createFileRoute("/_authed/settings/permissions")({
  beforeLoad: ({ context }) => requireWorkspaceAdmin(context.queryClient),
  component: PermissionsPageInEveryEdition,
});

/** Workspace Permissions: what people may do with Bots, for everybody and per role or team. */
export function PermissionsPage() {
  return (
    <PageShell
      description="Each switch applies to everybody. A role can override it, and a team can get a permission the organization has off. All changes appear in Activity."
      descriptionAsTooltip
      title="Boundaries & Permissions"
    >
      <div className="mb-2">
        <BoundariesPermissionsTabs active="permissions" />
      </div>
      <CapabilitiesSection />
    </PageShell>
  );
}

/** The personal edition shows this page's title, and that it applies to a team. */
function PermissionsPageInEveryEdition() {
  return (
    <BotListScopeProvider scope="organization">
      <TeamPage
        description="Each switch applies to everybody. A role can override it, and a team can get a permission the organization has off. All changes appear in Activity."
        title="Boundaries & Permissions"
      >
        <PermissionsPage />
      </TeamPage>
    </BotListScopeProvider>
  );
}
