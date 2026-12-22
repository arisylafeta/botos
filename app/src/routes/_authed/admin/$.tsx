import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Legacy `/admin/*` catch-all redirect so existing bookmarks land on the
 * unified `/settings/*`, `/skills`, `/connections`, or `/routines` pages.
 */
function resolveAdminRedirect(splat: string): string {
  const path = splat.replace(/^\/+|\/+$/g, "");
  if (!path) return "/settings";
  if (path === "people") return "/settings/people";
  if (path === "audit") return "/settings/activity";
  if (path === "credentials") return "/settings/vault";
  if (path === "credentials/new") return "/settings/vault/new";
  if (path === "computers") return "/settings/computer";
  if (path === "approvals") return "/settings/approvals";
  if (path === "approvals/describe") return "/settings/approvals/describe";
  if (path === "approvals/guidance") return "/settings/approvals/guidance";
  if (path === "providers") return "/settings/models";
  if (path === "boundaries") return "/settings/boundaries";
  if (path === "boundaries/new") return "/settings/boundaries/new";
  if (path.startsWith("boundaries/")) return `/settings/${path}`;
  if (path === "permissions") return "/settings/permissions";
  if (path === "permissions/describe") return "/settings/permissions/describe";
  if (path === "identity-providers") return "/settings/sso";
  if (path === "proactive") return "/routines";
  if (path === "skills" || path.startsWith("skills/")) return `/${path}`;
  if (path === "plugins") return "/connections";
  if (path === "plugins/composio") return "/connections/browse/composio";
  if (path === "plugins/arcade") return "/connections/browse/arcade";
  if (path.startsWith("plugins/")) {
    return `/connections/${path.slice("plugins/".length)}`;
  }
  return "/settings";
}

export const Route = createFileRoute("/_authed/admin/$")({
  beforeLoad: ({ params, location }) => {
    const target = resolveAdminRedirect(params._splat ?? "");
    throw redirect({
      href: location.searchStr ? `${target}${location.searchStr}` : target,
      replace: true,
    });
  },
});
