import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useState } from "react";
import { BotPausedBanner } from "@/components/bot-profile/pause-banner";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  ConversationHeader,
  ConversationTitle,
} from "@/components/channels/conversation-header";
import { GroupChat } from "@/components/channels/group-chat";
import { GroupPeopleButton } from "@/components/channels/group-people";
import { RenameConversationDialog } from "@/components/channels/rename-conversation-dialog";
import { chosenGroupName, groupName } from "@/lib/channels/label";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import {
  channelListQueryOptions,
  channelQueryOptions,
} from "@/lib/channels/queries";

/** A conversation with several Bots. The channel is an ordinary channel with more than one Bot. */
export const Route = createFileRoute("/_authed/_app/group/$channelId")({
  component: RouteComponent,
});

function RouteComponent() {
  const { channelId } = Route.useParams();
  const channel = useQuery(channelQueryOptions(channelId));
  // The roster's row, which the sidebar already holds: its chosen name and whether this person may rename it.
  const listed = useInfiniteQuery({
    ...channelListQueryOptions(),
    select: (data) =>
      data.pages
        .flatMap((page) => page.channels)
        .find((one) => one.id === channelId),
  }).data;
  const [renaming, setRenaming] = useState(false);
  useMarkOpenChannelRead(channelId);
  const naming = {
    name: listed?.name ?? channel.data?.name ?? "Group",
    title:
      channel.data?.title !== undefined ? channel.data.title : listed?.title,
    summary: listed?.summary,
  };
  const name = groupName(naming);
  // Only the person who started the group may rename it; the server says who that is.
  const canRename = listed?.canRename ?? false;
  /*
   * A conversation with one Bot opened at a group's address (an old link, a typed URL) is its
   * one-to-one chat, which `/channel` draws; the group transcript would wait for it forever.
   * `/channel` sends two or more Bots back here, so only exactly one leaves.
   */
  if (channel.data?.agentIds.length === 1) {
    return <Navigate params={{ channelId }} replace to="/channel/$channelId" />;
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ConversationHeader
        actions={<GroupPeopleButton channelId={channelId} />}
        {...(canRename
          ? {
              onPillClick: () => setRenaming(true),
              pillLabel: `Rename ${name}`,
              pillPressed: renaming,
            }
          : {})}
      >
        <ChannelAvatar
          participantIds={channel.data?.agentIds ?? []}
          size={32}
        />
        <ConversationTitle title={name}>{name}</ConversationTitle>
      </ConversationHeader>
      <RenameConversationDialog
        channelId={channelId}
        kind="group"
        onOpenChange={setRenaming}
        open={renaming}
        title={chosenGroupName(naming)}
      />
      {(channel.data?.agentIds ?? []).map((agentId) => (
        <BotPausedBanner agentId={agentId} key={agentId} />
      ))}
      {/* Remounted per channel so one group's transcript never flashes in another. */}
      <GroupChat channelId={channelId} key={channelId} />
    </div>
  );
}
