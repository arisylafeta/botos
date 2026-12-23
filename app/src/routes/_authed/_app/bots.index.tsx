import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";
import { LastBotChatRedirect } from "@/components/channels/last-bot-chat-redirect";
import { TranscriptSkeleton } from "@/components/skeletons";

/** Just longer than the sheet's 200ms exit, so it has finished sliding away before the page changes. */
const SHEET_CLOSE_MS = 240;

/**
 * `/bots` is no longer a standalone directory page — Bots live directly in the sidebar.
 * Visiting `/bots` immediately redirects to the user's last Bot chat (or most recently active Bot),
 * while `/bots?new=true` continues to support legacy deep links to the New Bot sheet.
 */
export const Route = createFileRoute("/_authed/_app/bots/")({
  validateSearch: z.object({ new: z.boolean().optional() }),
  component: BotsIndexRoute,
});

function BotsIndexRoute() {
  const { new: creating } = Route.useSearch();
  const navigate = Route.useNavigate();

  if (creating !== true) {
    return <LastBotChatRedirect />;
  }

  return (
    <>
      <TranscriptSkeleton />
      <NewBotSheet
        onClose={() => void navigate({ replace: true, to: "/" })}
        onCreated={(agentId) => {
          void navigate({ replace: true, search: {} });
          window.setTimeout(
            () =>
              void navigate({
                replace: true,
                search: { agent: agentId },
                to: "/bot",
              }),
            SHEET_CLOSE_MS,
          );
        }}
        open
      />
    </>
  );
}
