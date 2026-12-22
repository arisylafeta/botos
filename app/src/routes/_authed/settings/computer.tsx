import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
  InactiveComputersSection,
  NetworkSection,
} from "@/components/admin/controls/computer-sections";
import { PageShell } from "@/components/layout/page-shell";
import { ComputersPage } from "@/components/manage/computers-page";
import { BrowserSections } from "@/components/settings/browsers/browser-sections";
import {
  ConnectInsteadSection,
  ConnectionSections,
} from "@/components/settings/connection-sections";
import { ThisComputerSections } from "@/components/settings/this-computer-sections";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  deploymentCapabilitiesQueryOptions,
  useNoBotComputers,
} from "@/lib/deployment/queries";
import { desktopConnectionQueryOptions } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { editionOf } from "@/lib/edition-guard";
import { useScrollToSection } from "@/lib/settings/computer-sections";

/**
 * Settings → Computer: where Bots browse, run commands and keep files.
 * Combines personal computer/browser controls with admin fleet controls when applicable.
 */
export const Route = createFileRoute("/_authed/settings/computer")({
  beforeLoad: async ({ context }) => {
    await editionOf(context.queryClient);
  },
  component: ComputerPage,
});

function ComputerPage() {
  const user = useQuery(currentUserQueryOptions()).data;
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const isAdmin = isOrganizationAdmin(user?.role);
  const noComputers = useNoBotComputers();
  const desktop = desktopShell() !== null;
  const connection = useQuery({
    ...desktopConnectionQueryOptions(),
    enabled: desktop,
  }).data;
  const connected = connection?.mode === "connected";
  useScrollToSection();
  return (
    <PageShell
      description={
        personal || isAdmin
          ? "Manage Bot computers, folders, network access, and the browsers you teach your Bots in."
          : connected
            ? "Connect the browsers you teach your Bots in, and see which Supabots this app is connected to."
            : desktop
              ? "Connect the browsers you teach your Bots in, and see what Supabots runs on this computer."
              : "Connect the browsers you teach your Bots in."
      }
      info={
        personal
          ? "Your Bots share one computer, where each keeps its own browser signed in. A command one Bot runs can still read another Bot's files."
          : undefined
      }
      title="Computer"
    >
      {personal ? (
        <ComputersPage embedded />
      ) : isAdmin ? (
        <BotListScopeProvider scope="organization">
          <ComputersPage embedded>
            {noComputers ? null : <InactiveComputersSection />}
            <NetworkSection />
          </ComputersPage>
        </BotListScopeProvider>
      ) : null}
      {!desktop || !connection ? null : connection.mode === "connected" ? (
        <ConnectionSections address={connection.address} />
      ) : (
        <>
          <ThisComputerSections />
          {connection.canConnect ? <ConnectInsteadSection /> : null}
        </>
      )}
      <BrowserSections />
    </PageShell>
  );
}
