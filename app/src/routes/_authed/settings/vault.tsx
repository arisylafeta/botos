import { IconPlus } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { CredentialsList } from "@/components/manage/credentials-page";
import { Button } from "@/components/ui/button";
import { SavedLogins } from "@/components/vault/saved-logins";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { useManagePaths } from "@/lib/manage-paths";

export const Route = createFileRoute("/_authed/settings/vault")({
  component: VaultSettingsPage,
});

const VAULT_SHELL_CLASS = [
  "[&_section]:mt-5 md:[&_section]:mt-6",
  "[&_section>p:not([role=status]):not([role=alert])]:hidden",
  "[&_[data-slot=page-rows]]:mt-2",
  "[&_[data-slot=item]]:min-h-10",
  "[&_[data-slot=item]]:py-2.5",
  "[&_[data-slot=item-media][data-variant=icon]]:size-5",
  "[&_[data-slot=item-media][data-variant=icon]]:bg-transparent",
  "[&_[data-slot=item-media][data-variant=icon]]:text-muted-foreground",
  "[&_[data-slot=item]:has([data-slot=item-media])+[data-slot=separator][data-orientation=horizontal]]:ml-11",
].join(" ");

function VaultSettingsPage() {
  const paths = useManagePaths();
  const user = useQuery(currentUserQueryOptions()).data;
  const personal = paths.edition === "personal";
  const showKeys = personal || isOrganizationAdmin(user?.role);

  return (
    <PageShell
      className={VAULT_SHELL_CLASS}
      info={
        showKeys
          ? "Saved logins and API keys. Bots never see secrets — you approve each login use, and saved keys can’t be viewed again."
          : "Saved website logins. Bots never see secrets, and you approve each login use."
      }
      title="Vault"
    >
      {showKeys ? (
        <PageSection title="Logins">
          <SavedLogins />
        </PageSection>
      ) : (
        <PageSection>
          <SavedLogins />
        </PageSection>
      )}
      {showKeys ? (
        <PageSection
          action={
            <Button
              render={(props) => <Link {...props} {...paths.newCredential()} />}
              size="sm"
              variant="secondary"
            >
              <IconPlus />
              Add key
            </Button>
          }
          title="Keys"
        >
          <CredentialsList />
        </PageSection>
      ) : null}
    </PageShell>
  );
}
