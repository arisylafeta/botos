import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
  ModelAllowlistSection,
  ModelChoiceSection,
  ModelUsageSection,
  ProviderSection,
} from "@/components/admin/controls/model-sections";
import { PageShell } from "@/components/layout/page-shell";
import { AiModelSection } from "@/components/settings/ai-connection";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { availableModelsQueryOptions } from "@/lib/models/queries";

export const Route = createFileRoute("/_authed/settings/models")({
  component: ModelsSettingsPage,
});

/**
 * Unified AI & Models page: connects provider keys once in the encrypted Vault,
 * selects defaults for Chat, Voice, and Image (`AiModelsSettings`), and exposes
 * workspace provider controls and usage stats for admins.
 */
function ModelsSettingsPage() {
  const user = useQuery(currentUserQueryOptions()).data;
  const isAdmin = isOrganizationAdmin(user?.role);

  return (
    <PageShell
      description="Connect AI providers, choose defaults for Chat, Voice, and Image, and review model usage."
      descriptionAsTooltip
      title="AI & Models"
      width="wide"
    >
      <AiModelSection />
      {isAdmin ? (
        <BotListScopeProvider scope="organization">
          <AdminProviderControls />
        </BotListScopeProvider>
      ) : null}
    </PageShell>
  );
}

function AdminProviderControls() {
  const available = useQuery(availableModelsQueryOptions());
  const team = available.data?.exposure === "allowed";
  return (
    <>
      <ProviderSection />
      <ModelChoiceSection />
      {team ? <ModelAllowlistSection /> : null}
      <ModelUsageSection team={team} />
    </>
  );
}
