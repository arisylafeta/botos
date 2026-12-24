import { IconPlus, IconRobot } from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";
import { ConversationHeader } from "@/components/channels/conversation-header";
import { InlineNotice } from "@/components/channels/inline-notice";
import { SidebarToggleBar } from "@/components/layout/sidebar-toggle";
import { PrimaryButton } from "@/components/liquid";
import { useMobileTabBarVisible } from "@/components/navigation/mobile-tab-bar";
import { TranscriptSkeleton } from "@/components/skeletons";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  lastBotChatNavigateOptions,
  readLastBotChat,
  resolveLastBotChatTarget,
} from "@/lib/channels/last-bot-chat";
import { channelListQueryOptions } from "@/lib/channels/queries";

/**
 * Lands the user straight into their last Bot chat (or most recently active Bot chat) without
 * flashing an intermediate Bots directory or blank home screen.
 *
 * Only renders a minimal empty state with `+ New Bot` when the user literally has zero Bots.
 */
export function LastBotChatRedirect() {
  const navigate = useNavigate();
  const tabBar = useMobileTabBarVisible();
  const [creatingBot, setCreatingBot] = useState(false);

  const agents = useQuery(agentListQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());

  // Hold the chat transcript skeleton while bots/channels resolve so there is no flicker.
  if (agents.isPending || channels.isPending) {
    return <TranscriptSkeleton />;
  }

  if (agents.isError && agents.data === undefined) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ConversationHeader />
        <div className="mx-auto w-full max-w-3xl px-4 pt-4">
          <InlineNotice
            onRetry={() => void agents.refetch()}
            retrying={agents.isFetching}
          >
            Couldn't load your Bots.
          </InlineNotice>
        </div>
      </div>
    );
  }

  const target = resolveLastBotChatTarget({
    saved: readLastBotChat(),
    bots: agents.data ?? [],
    channels: channels.data ?? [],
  });

  if (target) {
    return <Navigate {...lastBotChatNavigateOptions(target)} />;
  }

  return (
    <>
      {tabBar ? null : <SidebarToggleBar />}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-4 pb-[calc(env(safe-area-inset-bottom,0px)*0.45+4.75rem)] md:pb-12">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconRobot />
            </EmptyMedia>
            <EmptyTitle>No Bots yet</EmptyTitle>
            <EmptyDescription>
              Create your first Bot to start chatting.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <PrimaryButton
              icon={<IconPlus />}
              iconPosition="start"
              onClick={() => setCreatingBot(true)}
              size="sm"
            >
              New Bot
            </PrimaryButton>
          </EmptyContent>
        </Empty>
      </div>
      <NewBotSheet
        onClose={() => setCreatingBot(false)}
        onCreated={(agentId) => {
          setCreatingBot(false);
          void navigate({
            replace: true,
            search: { agent: agentId },
            to: "/bot",
          });
        }}
        open={creatingBot}
      />
    </>
  );
}
