import { createFileRoute } from "@tanstack/react-router";
import { ActionBoardPage } from "@/components/action-board/action-board-page";

export const Route = createFileRoute("/_authed/_app/board")({
  component: ActionBoardPage,
});
