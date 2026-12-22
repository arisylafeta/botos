import { createFileRoute } from "@tanstack/react-router";
import { NewCredentialPage } from "@/components/manage/new-credential-page";
import { requirePersonalOrAdmin } from "@/lib/settings/admin-guard";

/** Adding a key or credential to the Vault. Available in the personal edition and to admins. */
export const Route = createFileRoute("/_authed/settings/vault_/new")({
  beforeLoad: ({ context }) => requirePersonalOrAdmin(context.queryClient),
  component: NewCredentialPage,
});
