import { createFileRoute, redirect } from "@tanstack/react-router";

/** Legacy `/admin` root redirects to the unified `/settings` shell. */
export const Route = createFileRoute("/_authed/admin/")({
  beforeLoad: () => {
    throw redirect({ to: "/settings", replace: true });
  },
});
