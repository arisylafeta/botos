import { createFileRoute } from "@tanstack/react-router";
import { ActionBoardPage } from "@/components/action-board/action-board-page";

type BoardRouteSearch = {
  card?: string;
};

function BoardRouteComponent() {
  const { card } = Route.useSearch();
  return <ActionBoardPage initialCardId={card} />;
}

export const Route = createFileRoute("/_authed/_app/board")({
  validateSearch: (search: Record<string, unknown>): BoardRouteSearch => ({
    card:
      typeof search.card === "string" && search.card.trim()
        ? search.card.trim()
        : undefined,
  }),
  component: BoardRouteComponent,
});
