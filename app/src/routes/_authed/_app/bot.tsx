import { IconPlus, IconRobot } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useCallback } from "react";
import { ConversationApprovals } from "@/components/approvals/inline-approval";
import { ChannelAvatar } from "@/components/channels/avatar";
import { BotWorkingStripSlot } from "@/components/channels/bot-working-strip";
import { Composer, type ComposerDraft } from "@/components/channels/composer";
import {
  ConversationHeader,
  ConversationNotice,
} from "@/components/channels/conversation-header";
import { InlineNotice } from "@/components/channels/inline-notice";
import {
  deriveLiveWorkingLabel,
  MessageList,
} from "@/components/chat/message-list";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { DetailPanel } from "@/components/layout/detail-panel";
import { TranscriptSkeleton } from "@/components/skeletons";
import { StarPrompt } from "@/components/star-prompt/star-prompt";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { defaultAgentId } from "@/lib/agents/default-agent";
import {
  type AgentProfile,
  agentKeys,
  agentListQueryOptions,
} from "@/lib/agents/queries";
import { getBot } from "@/lib/api/generated/bots/bots";
import { organizationId } from "@/lib/api/request";
import { chatFilesOf, useChannelChat } from "@/lib/chat/use-channel-chat";
import { ClientError } from "@/lib/client";
import { useOpenComputerOnRequest } from "@/lib/computers/panel-view";
import { useActiveBot } from "@/lib/copilot/active-bot";
import { useBotThread } from "@/lib/copilot/bot-thread";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { searchTextEntry } from "@/lib/search-text";
import "@/components/channels/chat-liquid.css";

export const Route = createFileRoute("/_authed/_app/bot")({
  component: RouteComponent,
  validateSearch: (
    search: Record<string, unknown>,
  ): { agent?: string; watch?: boolean } => ({
    ...searchTextEntry("agent", search.agent),
    ...(search.watch === true ? { watch: true } : {}),
  }),
});

type BotDetailLookup =
  | { bot: AgentProfile; status: "found" }
  | { status: "missing" };

async function loadExplicitBot(agentId: string): Promise<BotDetailLookup> {
  try {
    const { bot } = await getBot(organizationId(), agentId, {
      fallback: "Couldn't load this Bot.",
    });
    return { bot, status: "found" };
  } catch (error) {
    if (error instanceof ClientError && error.status === 404)
      return { status: "missing" };
    throw error;
  }
}

function BotScreenState({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ConversationHeader />
      <div className="mx-auto w-full max-w-3xl px-4 pt-4">{children}</div>
    </div>
  );
}

function RouteComponent() {
  const search = Route.useSearch();
  const agent = search.agent === "" ? undefined : search.agent;
  const {
    data: agents,
    isError,
    isPending,
    isFetching,
    refetch,
  } = useQuery(agentListQueryOptions());
  const agentId = agent ?? defaultAgentId(agents);
  const listedBot = agents?.find((candidate) => candidate.id === agentId);
  const detailAgentId = agent ?? "";
  const shouldLoadExplicitBot =
    Boolean(agent) && agents !== undefined && listedBot === undefined;
  const {
    data: detail,
    isError: isDetailError,
    isPending: isDetailPending,
    isFetching: isDetailFetching,
    refetch: refetchDetail,
  } = useQuery({
    enabled: shouldLoadExplicitBot,
    queryKey: agentKeys.botRouteDetail(detailAgentId),
    queryFn: () => loadExplicitBot(detailAgentId),
    retry: false,
  });
  const bot =
    listedBot ?? (detail?.status === "found" ? detail.bot : undefined);
  const known = bot !== undefined;

  // The chat's own frame (transcript restoring, composer docked) rather than a blank pane.
  if (isPending || (shouldLoadExplicitBot && isDetailPending))
    return <TranscriptSkeleton />;
  if (isError && agents === undefined) {
    return (
      <BotScreenState>
        <InlineNotice onRetry={() => void refetch()} retrying={isFetching}>
          Couldn't load your Bots.
        </InlineNotice>
      </BotScreenState>
    );
  }
  if (shouldLoadExplicitBot && isDetailError) {
    return (
      <BotScreenState>
        <InlineNotice
          onRetry={() => void refetchDetail()}
          retrying={isDetailFetching}
        >
          Couldn't load this Bot.
        </InlineNotice>
      </BotScreenState>
    );
  }
  if (!agentId || !known) {
    return (
      <BotScreenState>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconRobot />
            </EmptyMedia>
            <EmptyTitle>
              {agent ? `There's no Bot called "${agent}"` : "No Bots yet"}
            </EmptyTitle>
            <EmptyDescription>
              {agent
                ? "It may have been renamed or removed."
                : "Create one to start a conversation."}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button render={<Link to="/bots" />} size="sm" variant="secondary">
              See all Bots
            </Button>
          </EmptyContent>
        </Empty>
      </BotScreenState>
    );
  }

  return (
    <BotChat
      agentId={agentId}
      avatarSeed={bot.avatarSeed ?? agentId}
      key={agentId}
      name={bot.name}
    />
  );
}

function BotChat({
  agentId,
  avatarSeed,
  name,
}: {
  agentId: string;
  avatarSeed: string;
  name: string;
}) {
  useActiveBot(agentId);
  const { threadId, history, startNew } = useBotThread(agentId);
  const { watch } = Route.useSearch();
  const navigate = Route.useNavigate();
  const showComputer = (open: boolean) =>
    navigate({
      search: (previous) => ({ ...previous, watch: open ? true : undefined }),
    });
  useOpenComputerOnRequest(agentId, () => showComputer(true));
  const noComputers = useNoBotComputers() === true;

  return (
    <DetailPanel
      title="Computer"
      open={watch === true}
      onClose={() => showComputer(false)}
      waiting={threadId ? <ConversationApprovals threadId={threadId} /> : null}
      detail={<ComputerViewPanel agentId={agentId} name={name} />}
    >
      <div className="flex h-full min-h-0 flex-col">
        <ConversationHeader
          actions={
            <>
              <ComputerChatControls
                computerId={agentId}
                noComputers={noComputers}
                open={watch === true}
                onOpenChange={showComputer}
              />
              <Button onClick={startNew} size="sm" variant="secondary">
                <IconPlus data-icon="inline-start" />
                New chat
              </Button>
            </>
          }
        >
          <ChannelAvatar participantIds={[agentId]} size={32} />
          <h1 className="min-w-0 truncate font-medium text-sm tracking-[-0.01em]">
            {name}
          </h1>
          <span className="hidden min-w-0 truncate text-muted-foreground text-sm lg:inline">
            Ask it to open a page and watch it work.
          </span>
        </ConversationHeader>
        {history === "unavailable" ? (
          <ConversationNotice
            data-testid="bot-chat-history-unavailable"
            role="alert"
          >
            Couldn't load earlier messages. The Bot is answering without them.
          </ConversationNotice>
        ) : null}
        {history === "unavailable" ? null : (
          <div className="mx-auto w-full max-w-[calc(var(--container-3xl)+2rem)] px-4 pt-3 empty:hidden">
            <StarPrompt />
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col" data-slot="bot-chat">
          {threadId ? (
            <DirectBotThread
              agentId={agentId}
              avatarSeed={avatarSeed}
              key={`${agentId}:${threadId}`}
              name={name}
              threadId={threadId}
            />
          ) : null}
        </div>
      </div>
    </DetailPanel>
  );
}

function DirectBotThread({
  agentId,
  avatarSeed,
  name,
  threadId,
}: {
  agentId: string;
  avatarSeed: string;
  name: string;
  threadId: string;
}) {
  const chat = useChannelChat({ threadId });
  /** What the working bar over the composer says; null once the turn is over. */
  const workingLabel = deriveLiveWorkingLabel(chat.messages, chat.isStreaming);

  /*
   * NO `channelId`, SO THIS COMPOSER TAKES NO FILES, and that is not an oversight. This thread is
   * minted by Intelligence (`useBotThread`) and the client is never told a channel for it, while an
   * upload can only land in a channel (`/conversations/:channelId/attachments`). `holdsFilesUntilSent`
   * would show the `+` and then have nowhere to send what it held. `chatFilesOf` is still applied
   * so the send path is the one every other chat uses, the day this thread knows its channel.
   */
  const submitDraft = useCallback(
    async (draft: ComposerDraft) => {
      await chat.send(draft.text, chatFilesOf(draft.attachments));
    },
    [chat],
  );

  const askFromComponent = useCallback(
    (text: string) => {
      void chat.send(text).catch(() => undefined);
    },
    [chat],
  );

  return (
    <ConversationProvider ask={askFromComponent} threadId={threadId}>
      <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col">
        <MessageList
          activeRunId={chat.activeRun?.id}
          botName={name}
          botSeed={avatarSeed}
          computerId={agentId}
          error={chat.error}
          isStreaming={chat.isStreaming}
          loading={chat.loading}
          messages={chat.messages}
          onSubmitToolOutput={chat.submitToolOutput}
        />
        <div className="relative z-10 shrink-0 px-3 pt-1 pb-3 md:px-6 md:pb-5">
          <div className="mx-auto flex w-full max-w-3xl flex-col items-center">
            <div className="relative w-full">
              <BotWorkingStripSlot
                avatarSeed={avatarSeed}
                name={name}
                step={
                  workingLabel
                    ? { status: "working", label: workingLabel }
                    : null
                }
              />
              <Composer
                autoFocus
                className="relative w-full"
                compact
                onStop={chat.isStreaming ? () => void chat.stop() : undefined}
                onSubmit={submitDraft}
                pending={chat.isStreaming}
                placeholder={`Message ${name}…`}
                stoppable={chat.isStreaming}
              />
            </div>
          </div>
        </div>
      </div>
    </ConversationProvider>
  );
}
