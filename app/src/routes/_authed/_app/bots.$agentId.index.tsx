import { useInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { resolveBotChatTarget } from "@/lib/agents/bot-chat-target";
import { channelListQueryOptions } from "@/lib/channels/queries";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/")({
  component: BotProfileRedirect,
});

/**
 * The standalone Bot profile/elements page has moved into the Bot's in-chat sidebar.
 * Redirect any deep link to `/bots/$agentId` straight into that Bot's chat with its sidebar open.
 */
function BotProfileRedirect() {
  const { agentId } = Route.useParams();
  const channels = useInfiniteQuery(channelListQueryOptions());

  if (channels.isPending) {
    return null;
  }

  const allChannels = channels.data?.pages.flatMap((page) => page.channels);
  const target = resolveBotChatTarget(agentId, allChannels);

  if (target.to === "/channel/$channelId") {
    return (
      <Navigate
        params={target.params}
        replace
        search={target.search}
        to={target.to}
      />
    );
  }

  return <Navigate replace search={target.search} to={target.to} />;
}
