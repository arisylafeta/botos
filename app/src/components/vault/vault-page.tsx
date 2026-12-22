import { IconPlus } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { CredentialsList } from "@/components/manage/credentials-page";
import { Button } from "@/components/ui/button";
import { useManagePaths } from "@/lib/manage-paths";
import { SavedLogins } from "./saved-logins";

/**
 * The Vault: one place for the person's saved logins and keys. It sits beside the eight things a
 * Bot has, because no Bot sees what is in it (see `docs/how-openbot-works.md`).
 *
 * Two stores behind one page. Logins are the private sign-in form's, in both editions. Keys are
 * the personal edition's own: the team edition keeps an admin's keys under Admin, and a member
 * stores none.
 */
export function VaultPage() {
  const paths = useManagePaths();
  const personal = paths.edition === "personal";
  return (
    <PageShell
      description={
        personal ? "Your saved logins and keys." : "Your saved website logins."
      }
      info={
        personal
          ? "Bots never see saved secrets. You approve each use of a login, and a saved key can't be viewed again."
          : "Bots never see saved secrets, and you approve each use of a login."
      }
      title="Vault"
    >
      {/*
       * The team edition's Vault is its logins alone, one section, so it carries no heading: the
       * page title already names it.
       */}
      {personal ? (
        <PageSection title="Logins">
          <SavedLogins />
        </PageSection>
      ) : (
        <PageSection>
          <SavedLogins />
        </PageSection>
      )}
      {personal ? (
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
