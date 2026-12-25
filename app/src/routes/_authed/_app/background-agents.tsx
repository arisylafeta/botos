import { createFileRoute } from "@tanstack/react-router";
import {
  BackgroundAgentsPage,
  type BackgroundAgentsSubTab,
} from "@/components/background-agents";

type BackgroundAgentsSearch = {
  tab?: BackgroundAgentsSubTab;
  add?: boolean;
};

function parseSubTab(raw: unknown): BackgroundAgentsSubTab | undefined {
  if (raw === "agents" || raw === "runs" || raw === "registry") {
    return raw;
  }
  return undefined;
}

function BackgroundAgentsRouteComponent() {
  const { tab, add } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <BackgroundAgentsPage
      initialAddOpen={Boolean(add)}
      initialTab={tab ?? "agents"}
      onAddOpenChange={(open) => {
        void navigate({
          search: (prev) => ({
            ...prev,
            add: open ? true : undefined,
          }),
          replace: true,
        });
      }}
      onTabChange={(nextTab) => {
        void navigate({
          search: (prev) => ({
            ...prev,
            tab: nextTab === "agents" ? undefined : nextTab,
          }),
          replace: true,
        });
      }}
    />
  );
}

export const Route = createFileRoute("/_authed/_app/background-agents")({
  validateSearch: (search: Record<string, unknown>): BackgroundAgentsSearch => {
    const tab = parseSubTab(search.tab);
    const add =
      search.add === true || search.add === "1" || search.add === "true"
        ? true
        : undefined;
    return {
      ...(tab ? { tab } : {}),
      ...(add ? { add } : {}),
    };
  },
  component: BackgroundAgentsRouteComponent,
});
