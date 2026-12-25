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

const MODELS_SHELL_CLASS = [
  "[&_section]:mt-5 md:[&_section]:mt-6",
  "[&_section>p:not([role=status]):not([role=alert])]:hidden",
  "[&_[data-slot=page-rows]]:mt-2",
  "[&_[data-slot=item-media][data-variant=icon]]:size-5",
  "[&_[data-slot=item-media][data-variant=icon]]:bg-transparent",
  "[&_[data-slot=item-media][data-variant=icon]]:text-muted-foreground",
].join(" ");

/**
 * `AiModelSection` renders its own `PageSection` titled "AI & Models" for legacy hosts.
 * Hide that inner section heading so "AI & Models" appears once in `PageHeader`.
 */
const PRIMARY_MODEL_SECTION_CLASS = [
  "[&>section:first-child]:mt-0",
  "[&>section:first-child>div:first-child]:hidden",
  "[&>section:first-child>p:not([role=status]):not([role=alert])]:hidden",
  "[&>section:first-child>div:nth-child(2)]:mt-0",
].join(" ");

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
      className={MODELS_SHELL_CLASS}
      info="Connect AI providers once in your Vault, choose defaults for Chat, Voice, and Image, and review model usage."
      title="AI & Models"
      width="wide"
    >
      <div className={PRIMARY_MODEL_SECTION_CLASS}>
        <AiModelSection />
      </div>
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
