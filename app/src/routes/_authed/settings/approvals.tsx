import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ApprovalSettings } from "@/components/approvals/settings";
import { TeamApprovalSettings } from "@/components/approvals/team-settings";
import { PageShell } from "@/components/layout/page-shell";
import { TeamBotConsents } from "@/components/settings/team-bot-consents";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

export const Route = createFileRoute("/_authed/settings/approvals")({
  component: ApprovalsSettingsPage,
});

function ApprovalsSettingsPage() {
  const user = useQuery(currentUserQueryOptions()).data;
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const isAdmin = isOrganizationAdmin(user?.role);

  return (
    <PageShell
      description="Choose when your Bots ask before they change things. Rules here apply to all of them."
      title="Approvals"
    >
      <ApprovalSettings />
      <TeamBotConsents />
      {!personal && isAdmin ? (
        <BotListScopeProvider scope="organization">
          <TeamApprovalSettings />
        </BotListScopeProvider>
      ) : null}
    </PageShell>
  );
}
