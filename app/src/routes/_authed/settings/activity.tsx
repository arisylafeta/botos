import { useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { z } from "zod";
import { RecordingSection } from "@/components/admin/controls/recording-section";
import { AuditPage } from "@/components/manage/audit-page";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { requirePersonalOrAdmin } from "@/lib/settings/admin-guard";

/**
 * Unified Activity & Audit trail for personal edition users and workspace admins.
 * `bot` narrows the trail to one Bot, which is how a Bot's own Activity page links here.
 */
export const Route = createFileRoute("/_authed/settings/activity")({
  validateSearch: z.object({ bot: z.string().optional() }),
  beforeLoad: ({ context }) => requirePersonalOrAdmin(context.queryClient),
  component: ActivitySettingsPage,
});

function ActivitySettingsPage() {
  const { bot } = useSearch({ strict: false }) as { bot?: string };
  const navigate = useNavigate();
  const user = useQuery(currentUserQueryOptions()).data;
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const isAdmin = isOrganizationAdmin(user?.role);

  if (!personal && isAdmin) {
    return (
      <BotListScopeProvider scope="organization">
        <AuditPage
          ask
          bot={bot}
          onClearBot={() => navigate({ to: "/settings/activity" })}
          recording={<RecordingSection />}
        />
      </BotListScopeProvider>
    );
  }

  return (
    <AuditPage
      bot={bot}
      description="See what your Bots did, and which of their actions were allowed, blocked or didn't happen."
      onClearBot={() => navigate({ to: "/settings/activity" })}
    />
  );
}
