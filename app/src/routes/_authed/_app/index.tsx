import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { LastBotChatRedirect } from "@/components/channels/last-bot-chat-redirect";

export const Route = createFileRoute("/_authed/_app/")({
  validateSearch: z.object({ ask: z.string().max(2000).optional() }),
  component: LastBotChatRedirect,
});
