import { createFileRoute } from "@tanstack/react-router";
import { BrokerDirectoryPage } from "@/components/manage/broker-directory-page";
import { requirePersonalOrAdmin } from "@/lib/settings/admin-guard";

export const Route = createFileRoute(
  "/_authed/_app/connections/browse/composio",
)({
  beforeLoad: ({ context }) =>
    requirePersonalOrAdmin(context.queryClient, "/connections"),
  component: () => <BrokerDirectoryPage provider="composio" />,
});
