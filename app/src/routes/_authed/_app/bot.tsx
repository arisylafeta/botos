import { CopilotChat } from "@copilotkit/react-core/v2";
import { IconPlus, IconRobot } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ConversationApprovals } from "@/components/approvals/inline-approval";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  ConversationHeader,
  ConversationNotice,
} from "@/components/channels/conversation-header";
import { InlineNotice } from "@/components/channels/inline-notice";
import { PACKAGED_CHAT_SKIN } from "@/components/channels/packaged-chat-skin";
import { TelemetryAssistantMessage } from "@/components/channels/telemetry-assistant-message";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { DetailPanel } from "@/components/layout/detail-panel";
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
import { ClientError } from "@/lib/client";
import { useOpenComputerOnRequest } from "@/lib/computers/panel-view";
import { useActiveBot } from "@/lib/copilot/active-bot";
import { useBotActivity } from "@/lib/copilot/bot-activity";
import { useBotThread } from "@/lib/copilot/bot-thread";
import { LiveThreadUpdates } from "@/lib/copilot/live-thread-updates";
import { useStoppedTurn } from "@/lib/copilot/stopped-turn";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { searchTextEntry } from "@/lib/search-text";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authed/_app/bot")({
  component: RouteComponent,
  /*
   * `?agent=` is read as text whatever the router parsed it into (`searchText`), because search
   * values are JSON-parsed and a Bot id made of digits would otherwise arrive as a number and open
   * this deployment's default Bot rather than the named one. `?watch=` is a flag and is read as the
   * boolean it is parsed into: anything else is not the flag being set.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { agent?: string; watch?: boolean } => ({
    ...searchTextEntry("agent", search.agent),
    ...(search.watch === true ? { watch: true } : {}),
  }),
});

/**
 * Which Bot this screen is for.
 *
 * WHATEVER THIS DEPLOYMENT ACTUALLY HAS. The default used to be a hardcoded `risk-analyst`, a name
 * from a tenant package this one is not: on a clone that ships anything else, opening this screen
 * without naming a Bot took the whole page down to an unstyled error boundary, because the chat
 * throws when asked for an agent the runtime never synced. OpenBot exists to be forked, so a Bot
 * name written into a route is a defect on every fork but the one it came from.
 *
 * A named Bot that this deployment does not have is answered in a sentence rather than thrown,
 * for the same reason: a mistyped link is not a crash.
 */
type BotDetailLookup =
  | { bot: AgentProfile; status: "found" }
  | { status: "missing" };

/** One Bot, read through the API (`getBot`): found, or not here at all (404). */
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

/**
 * The screen when there is no chat to draw: the same header band as the chat, so the sidebar
 * toggle stays put, and the message in the reading column under it. Fills the panel, not the
 * window: the panel is inset, and `h-screen` here ran past its rounded frame.
 */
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

  if (isPending || (shouldLoadExplicitBot && isDetailPending)) return null;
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

  /*
   * Keyed on the Bot, so the hooks below never see it change under them. They cannot be called
   * conditionally, and the guards above return before any of them run.
   */
  return <BotChat agentId={agentId} key={agentId} name={bot.name} />;
}

function BotChat({ agentId, name }: { agentId: string; name: string }) {
  // Tool calls here act on this Bot's own computer.
  useActiveBot(agentId);
  /*
   * Minted by this deployment rather than by the chat. `history` reports whether Intelligence
   * still recognised the thread this browser remembered from a previous visit; when it did not,
   * `useBotThread` has already swapped in a fresh id on its own; this flag exists only so the
   * page can say so instead of letting the Bot answer as if nothing were missing. `startNew`
   * mints another fresh thread on demand for the New chat control below.
   */
  const { threadId, liveThreadId, history, startNew } = useBotThread(agentId);
  /*
   * A turn that ends without an answer has to be said out loud here, because the packaged chat says
   * nothing. It reports a failed run to an `onError` prop and otherwise carries on as though the
   * turn simply finished: the composer unlocks, the spinner goes, and the transcript keeps the
   * person's own message with nothing under it. The banner that would have explained it belongs to
   * a provider this app does not mount.
   */
  const stopped = useStoppedTurn(agentId);
  // What the Bot did on its computer in this conversation, for the Activity pane beside its screen.
  useBotActivity(agentId);
  const { watch } = Route.useSearch();
  const navigate = Route.useNavigate();
  const showComputer = (open: boolean) =>
    navigate({
      search: (previous) => ({ ...previous, watch: open ? true : undefined }),
    });
  // A command in the chat clicked opens the Computer on its terminal.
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
              {/*
               * Labelled rather than the bare icon button the sidebar uses for its own "start
               * something new" control: that one opens an empty screen, but this one throws away
               * whatever conversation is currently on screen, and a click with that consequence
               * deserves a word, not just a glyph.
               */}
              <Button onClick={startNew} size="sm" variant="secondary">
                <IconPlus data-icon="inline-start" />
                New chat
              </Button>
            </>
          }
        >
          <ChannelAvatar participantIds={[agentId]} size={32} />
          {/*
           * The Bot this screen is actually showing. A name written into the markup is wrong on
           * every deployment whose package did not happen to use it, which is the same defect the
           * route default above was fixed for: this screen called whichever Bot you opened
           * "Browser Bot", including the one named something else two lines of state away.
           */}
          <h1 className="min-w-0 truncate font-medium text-sm tracking-[-0.01em]">
            {name}
          </h1>
          <span className="hidden min-w-0 truncate text-muted-foreground text-sm lg:inline">
            Ask it to open a page and watch it work.
          </span>
        </ConversationHeader>
        {/*
         * Both notices render as plain siblings in this fixed order, never one nested inside the
         * other, so either can appear alone or both together without the layout jumping around
         * depending on which conditions are true.
         */}
        {history === "unavailable" ? (
          <ConversationNotice
            data-testid="bot-chat-history-unavailable"
            role="alert"
          >
            Couldn't load earlier messages. The Bot is answering without them.
          </ConversationNotice>
        ) : null}
        {/*
         * Under the header rather than at the end of the transcript, which is where the missing answer
         * was going to be and where the channel draws its own version of this. The packaged chat owns
         * that list and virtualises it, so reaching into it means replacing the whole message view and
         * taking on its scrolling. The cost of putting the sentence here instead is that it is not
         * beside the gap it explains; what it buys is that it is always on screen, whatever the
         * transcript has been scrolled to, and that it survives the next release of the chat.
         */}
        {stopped ? (
          <ConversationNotice data-testid="bot-chat-stopped" role="alert">
            {stopped}
          </ConversationNotice>
        ) : null}
        {/*
         * The ask to star OpenBot on GitHub, when the server says it is due: this is the screen where
         * a Bot's answer can be copied, which is one of the wins it follows (`StarPrompt`). Under the
         * header with the banners, for the same reason as them: the packaged chat owns the space
         * above its message box. Never while this chat shows an error. As wide as the chat's own
         * column, with the conversation's composer column's gutters, so it lines up with the message
         * box under it.
         */}
        {stopped || history === "unavailable" ? null : (
          <div className="mx-auto w-full max-w-[calc(var(--container-3xl)+2rem)] px-4 pt-3 empty:hidden">
            <StarPrompt />
          </div>
        )}
        <div
          className={cn("min-h-0 flex-1", PACKAGED_CHAT_SKIN)}
          data-slot="bot-chat"
        >
          {/*
           * Keyed on the thread as well as the agent. Switching agents was already handled by
           * `agentId`, but `startNew` changes only the thread while the agent stays put, and the
           * packaged chat's own `startNewThread`/`setActiveThreadId` are proven no-ops once
           * `threadId` is a controlled prop (node_modules/@copilotkit/react-core/dist/copilotkit-
           * C4RqjAba.mjs:226-254): asking it to start over does nothing while it still holds the
           * old id. A key that omits the thread would leave the previous conversation on screen
           * under a composer that silently posts to the new one.
           */}
          {/*
           * A run started elsewhere on this thread is picked up live. Live updates name the thread
           * by its live id, which the chat is helped to hear only where that is not the id it has.
           */}
          {threadId && liveThreadId && liveThreadId !== threadId ? (
            <LiveThreadUpdates
              agentId={agentId}
              key={`${agentId}:${threadId}`}
              liveThreadId={liveThreadId}
              threadId={threadId}
            />
          ) : null}
          {threadId ? (
            <CopilotChat
              agentId={agentId}
              messageView={{ assistantMessage: TelemetryAssistantMessage }}
              key={`${agentId}:${threadId}`}
              threadId={threadId}
            />
          ) : null}
        </div>
      </div>
    </DetailPanel>
  );
}
