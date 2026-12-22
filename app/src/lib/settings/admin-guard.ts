import type { QueryClient } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/**
 * Ensures the deployment capabilities and current user are loaded, then
 * redirects non-admins back to `/settings`. Used by workspace-scoped
 * Settings routes (`People`, `Boundaries & Permissions`, `Identity Providers`).
 */
export async function requireWorkspaceAdmin(queryClient: QueryClient) {
  await queryClient
    .ensureQueryData(deploymentCapabilitiesQueryOptions())
    .catch(() => undefined);
  const user = await queryClient.ensureQueryData(currentUserQueryOptions());
  if (!isOrganizationAdmin(user?.role)) {
    throw redirect({ to: "/settings" });
  }
}

/**
 * Allows the personal edition's owner or a team edition admin; redirects
 * regular team members back to `to` (defaults to `/settings`).
 */
export async function requirePersonalOrAdmin(
  queryClient: QueryClient | undefined,
  to: "/settings" | "/connections" = "/settings",
) {
  if (!queryClient) return;
  const capabilities = await queryClient
    .ensureQueryData(deploymentCapabilitiesQueryOptions())
    .catch(() => undefined);
  if (capabilities?.edition === "personal") return;
  const user = await queryClient.ensureQueryData(currentUserQueryOptions());
  if (!isOrganizationAdmin(user?.role)) {
    throw redirect({ to });
  }
}
