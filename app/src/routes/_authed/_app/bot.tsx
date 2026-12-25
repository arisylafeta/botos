import { IconPlus, IconRobot, IconStack2 } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { ConversationApprovals } from "@/components/approvals/inline-approval";
import {
  ARTIFACT_PANEL_DEFAULT_WIDTH,
  ARTIFACT_PANEL_MAX_WIDTH,
  ARTIFACT_PANEL_MIN_WIDTH,
  ARTIFACT_PANEL_WIDTH_STORAGE_KEY,
  ArtifactPane,
} from "@/components/artifacts/artifact-pane";
import type { SendToChannelFn } from "@/components/artifacts/widget-bridge";
import { ChannelAvatar } from "@/components/channels/avatar";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  ConversationHeader,
  ConversationNotice,
} from "@/components/channels/conversation-header";
import { InlineNotice } from "@/components/channels/inline-notice";
import { LastBotChatRedirect } from "@/components/channels/last-bot-chat-redirect";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { DetailPanel } from "@/components/layout/detail-panel";
import { GlassIconButton, SecondaryGlassButton } from "@/components/liquid";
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
import {
  type AgentProfile,
  agentKeys,
  agentListQueryOptions,
} from "@/lib/agents/queries";
import { getBot } from "@/lib/api/generated/bots/bots";
import { organizationId } from "@/lib/api/request";
import { channelArtifactsQueryOptions } from "@/lib/artifacts";
import { saveLastBotChat } from "@/lib/channels/last-bot-chat";
import { channelKeys } from "@/lib/channels/queries";
import { ClientError } from "@/lib/client";
import {
  followedView,
  subscribeToViews,
  useOpenComputerOnRequest,
} from "@/lib/computers/panel-view";
import { useActiveBot } from "@/lib/copilot/active-bot";
import { useBotThread } from "@/lib/copilot/bot-thread";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { searchTextEntry } from "@/lib/search-text";

export const Route = createFileRoute("/_authed/_app/bot")({
  component: RouteComponent,
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    agent?: string;
    watch?: boolean;
    view?: "browser" | "terminal";
    artifact?: string;
    pane?: "artifacts";
  } => {
    const artifactEntry = searchTextEntry("artifact", search.artifact);
    const view =
      search.view === "terminal" || search.view === "browser"
        ? search.view
        : undefined;
    const pane = search.pane === "artifacts" ? "artifacts" : undefined;
    return {
      ...searchTextEntry("agent", search.agent),
      ...(search.watch === true ? { watch: true } : {}),
      ...(view ? { view } : {}),
      ...(artifactEntry.artifact?.trim()
        ? { artifact: artifactEntry.artifact.trim() }
        : {}),
      ...(pane ? { pane } : {}),
    };
  },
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

  // Blank `/bot` index goes straight to the user's last Bot chat (or most recently active Bot).
  if (!agent) {
    return <LastBotChatRedirect />;
  }

  return <ExplicitBotRoute agent={agent} />;
}

function ExplicitBotRoute({ agent }: { agent: string }) {
  const {
    data: agents,
    isError,
    isPending,
    isFetching,
    refetch,
  } = useQuery(agentListQueryOptions());
  const agentId = agent;
  const listedBot = agents?.find((candidate) => candidate.id === agentId);
  const shouldLoadExplicitBot = agents !== undefined && listedBot === undefined;
  const {
    data: detail,
    isError: isDetailError,
    isPending: isDetailPending,
    isFetching: isDetailFetching,
    refetch: refetchDetail,
  } = useQuery({
    enabled: shouldLoadExplicitBot,
    queryKey: agentKeys.botRouteDetail(agent),
    queryFn: () => loadExplicitBot(agent),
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
  if (!known) {
    return (
      <BotScreenState>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconRobot />
            </EmptyMedia>
            <EmptyTitle>{`There's no Bot called "${agent}"`}</EmptyTitle>
            <EmptyDescription>
              It may have been renamed or removed.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button render={<Link to="/" />} size="sm" variant="secondary">
              Back to chat
            </Button>
          </EmptyContent>
        </Empty>
      </BotScreenState>
    );
  }

  return <BotChat agentId={agentId} key={agentId} name={bot.name} />;
}

function BotChat({ agentId, name }: { agentId: string; name: string }) {
  useActiveBot(agentId);
  const queryClient = useQueryClient();
  const invalidateChannels = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: channelKeys.all });
  }, [queryClient]);
  const { channel, threadId, history, error, retrying, startNew } =
    useBotThread(agentId, { onChannelCreated: invalidateChannels });
  const currentChannelId = channel?.id;

  useEffect(() => {
    if (currentChannelId) {
      saveLastBotChat({
        kind: "channel",
        channelId: currentChannelId,
        agentId,
      });
    } else {
      saveLastBotChat({ kind: "bot", agentId });
    }
  }, [agentId, currentChannelId]);
  const pinnedArtifactsQuery = useQuery({
    ...channelArtifactsQueryOptions(currentChannelId ?? ""),
    enabled: Boolean(currentChannelId),
  });
  const pinnedArtifacts = currentChannelId
    ? (pinnedArtifactsQuery.data ?? [])
    : [];
  const { watch, view, artifact, pane } = Route.useSearch();
  const navigate = Route.useNavigate();

  const activeArtifactId = artifact?.trim() ? artifact.trim() : null;
  const isArtifactOpen = activeArtifactId !== null;
  const isWatching = watch === true;
  const isLauncherOpen = pane === "artifacts" && !isArtifactOpen && !isWatching;
  const followed = useSyncExternalStore(
    subscribeToViews,
    () => (agentId ? followedView(agentId) : undefined),
    () => (agentId ? followedView(agentId) : undefined),
  );
  const activeComputerTab: "browser" | "terminal" =
    view ?? (followed === "terminal" ? "terminal" : "browser");
  const isArtifactPaneOpen = isArtifactOpen || isWatching || isLauncherOpen;

  // Channel-bound sender for `supabots.send()` — strictly tied to this open Bot channel's live chat.
  const channelSendRef = useRef<{
    channelId: string;
    send: (text: string) => Promise<void>;
  } | null>(null);
  const registerChannelSend = useCallback(
    (sendFn: ((text: string) => Promise<void>) | null) => {
      channelSendRef.current =
        sendFn && currentChannelId
          ? { channelId: currentChannelId, send: sendFn }
          : null;
    },
    [currentChannelId],
  );
  const sendToCurrentChannel = useCallback<SendToChannelFn>(
    async (targetChannelId, formattedMessage) => {
      const bound = channelSendRef.current;
      if (
        !bound ||
        !currentChannelId ||
        bound.channelId !== currentChannelId ||
        targetChannelId !== currentChannelId
      ) {
        throw new Error(
          "supabots.send() is only available inside an open channel.",
        );
      }
      await bound.send(formattedMessage);
    },
    [currentChannelId],
  );

  const closePane = useCallback(
    () =>
      navigate({
        search: (previous) => ({
          ...previous,
          watch: undefined,
          view: undefined,
          artifact: undefined,
          pane: undefined,
        }),
      }),
    [navigate],
  );

  const showComputer = useCallback(
    (open: boolean, nextView?: "browser" | "terminal") =>
      navigate({
        search: (previous) => ({
          ...previous,
          watch: open ? true : undefined,
          view: open ? nextView : undefined,
          artifact: undefined,
          pane: undefined,
        }),
      }),
    [navigate],
  );

  const openArtifact = useCallback(
    (artifactId: string) =>
      navigate({
        search: (previous) => ({
          ...previous,
          watch: undefined,
          view: undefined,
          pane: undefined,
          artifact: artifactId,
        }),
      }),
    [navigate],
  );

  const openLauncher = useCallback(
    () =>
      navigate({
        search: (previous) => ({
          ...previous,
          watch: undefined,
          view: undefined,
          artifact: undefined,
          pane: "artifacts",
        }),
      }),
    [navigate],
  );

  const handleStartNew = useCallback(() => {
    if (activeArtifactId !== null) {
      void navigate({
        search: (previous) => ({
          ...previous,
          artifact: undefined,
        }),
      });
    }
    startNew();
  }, [activeArtifactId, navigate, startNew]);

  useOpenComputerOnRequest(agentId, (requestedView) => {
    void showComputer(
      true,
      requestedView === "terminal" ? "terminal" : "browser",
    );
  });
  const noComputers = useNoBotComputers() === true;

  return (
    <DetailPanel
      accessibleTitle={
        isArtifactOpen || isLauncherOpen
          ? "Artifacts"
          : activeComputerTab === "terminal"
            ? "Terminal"
            : "Browser"
      }
      detailWidth={ARTIFACT_PANEL_DEFAULT_WIDTH}
      fillHeight={isArtifactPaneOpen}
      hideHeader={isArtifactPaneOpen}
      maxWidth={ARTIFACT_PANEL_MAX_WIDTH}
      minWidth={ARTIFACT_PANEL_MIN_WIDTH}
      mobileSide="right"
      onClose={() => void closePane()}
      open={isArtifactPaneOpen}
      resizable={isArtifactPaneOpen}
      storageKey={
        isArtifactPaneOpen ? ARTIFACT_PANEL_WIDTH_STORAGE_KEY : undefined
      }
      waiting={threadId ? <ConversationApprovals threadId={threadId} /> : null}
      detail={
        isArtifactPaneOpen ? (
          <ArtifactPane
            activeTab={
              activeArtifactId
                ? { kind: "artifact", artifactId: activeArtifactId }
                : isWatching
                  ? { kind: activeComputerTab }
                  : { kind: "launcher" }
            }
            agentId={agentId}
            channelId={currentChannelId ?? ""}
            channelName={name}
            onClose={() => void closePane()}
            onSelectArtifact={(id) => void openArtifact(id)}
            onSelectBrowser={() => void showComputer(true, "browser")}
            onSelectLauncher={() => void openLauncher()}
            onSelectTerminal={() => void showComputer(true, "terminal")}
            pinnedArtifacts={pinnedArtifacts}
            sendToChannel={sendToCurrentChannel}
          />
        ) : null
      }
    >
      <div className="flex h-full min-h-0 flex-col">
        <ConversationHeader
          actions={
            <>
              {pinnedArtifacts.length > 0 ? (
                <SecondaryGlassButton
                  aria-label={
                    isArtifactPaneOpen
                      ? "Close Artifact Pane"
                      : `Open Artifact Pane (${pinnedArtifacts.length})`
                  }
                  aria-pressed={isArtifactPaneOpen}
                  className="h-8 gap-1.5 px-2.5 text-xs tabular-nums"
                  onClick={() => {
                    if (isArtifactPaneOpen) {
                      void closePane();
                    } else {
                      const first = pinnedArtifacts[0];
                      if (first) void openArtifact(first.id);
                      else void openLauncher();
                    }
                  }}
                  size="sm"
                >
                  <IconStack2
                    aria-hidden="true"
                    className="size-3.5"
                    stroke={1.75}
                  />
                  <span>{pinnedArtifacts.length}</span>
                </SecondaryGlassButton>
              ) : (
                <GlassIconButton
                  aria-label={
                    isArtifactPaneOpen
                      ? "Close Artifact Pane"
                      : "Open Artifact Pane"
                  }
                  aria-pressed={isArtifactPaneOpen}
                  className="inline-flex max-md:relative max-md:after:absolute max-md:after:-inset-1.5"
                  icon={<IconStack2 className="size-4" stroke={1.75} />}
                  onClick={() => {
                    if (isArtifactPaneOpen) {
                      void closePane();
                    } else {
                      void openLauncher();
                    }
                  }}
                />
              )}
              <ComputerChatControls
                computerId={agentId}
                noComputers={noComputers}
                open={isWatching}
                onOpenChange={(next) => void showComputer(next, view)}
              />
              <GlassIconButton
                aria-label="New chat"
                className="md:hidden max-md:relative max-md:after:absolute max-md:after:-inset-1.5"
                icon={<IconPlus className="size-4" stroke={1.75} />}
                onClick={handleStartNew}
              />
              <Button
                className="hidden md:inline-flex"
                onClick={handleStartNew}
                size="sm"
                variant="secondary"
              >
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
          {channel ? (
            <ChannelChat
              channel={channel}
              key={`${agentId}:${channel.id}`}
              onArtifactCreated={(id) => void openArtifact(id)}
              onOpenArtifact={(id) => void openArtifact(id)}
              onRegisterSend={registerChannelSend}
              runtimeAgentId={agentId}
            />
          ) : error ? (
            <div className="mx-auto w-full max-w-3xl px-4 pt-4">
              <InlineNotice onRetry={handleStartNew} retrying={retrying}>
                {error}
              </InlineNotice>
            </div>
          ) : (
            // The direct channel is still being found or opened: the chat's own frame, not a blank pane.
            <TranscriptSkeleton />
          )}
        </div>
      </div>
    </DetailPanel>
  );
}
