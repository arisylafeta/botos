import { IconPlus } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { CredentialsList } from "@/components/manage/credentials-page";
import { Button } from "@/components/ui/button";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { useManagePaths } from "@/lib/manage-paths";
import { SavedLogins } from "./saved-logins";

/**
 * The Vault: one place for saved logins and keys.
 *
 * Logins are available in both editions. Keys are shown in the personal edition
 * and for workspace admins in the team edition.
 */
export function VaultPage() {
  const paths = useManagePaths();
  const user = useQuery(currentUserQueryOptions()).data;
  const personal = paths.edition === "personal";
  const showKeys = personal || isOrganizationAdmin(user?.role);
  return (
    <PageShell
      description={
        showKeys ? "Your saved logins and keys." : "Your saved website logins."
      }
      info={
        showKeys
          ? "Bots never see saved secrets. You approve each use of a login, and a saved key can't be viewed again."
          : "Bots never see saved secrets, and you approve each use of a login."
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
            // Its own screen, `vault_.new.tsx`, which says why the form is not on this page.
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
