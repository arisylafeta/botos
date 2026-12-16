import {
  CopilotChat,
  CopilotChatMessageView,
  type CopilotChatMessageViewProps,
} from "@copilotkit/react-core/v2";
import { IconArrowUpRight, IconPlus, IconRobot } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useMemo } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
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
import { Loading, ShimmerBar } from "@/components/liquid";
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
import { tryClient } from "@/lib/client";
import { useOpenComputerOnRequest } from "@/lib/computers/panel-view";
import { useActiveBot } from "@/lib/copilot/active-bot";
import { useBotActivity } from "@/lib/copilot/bot-activity";
import { useBotThread } from "@/lib/copilot/bot-thread";
import { useStoppedTurn } from "@/lib/copilot/stopped-turn";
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

function isAgentEnvelope(body: unknown): body is { agent: AgentProfile } {
  if (body === null || typeof body !== "object") return false;
  const agent = (body as { agent?: unknown }).agent;
  return (
    agent !== null &&
    typeof agent === "object" &&
    typeof (agent as { id?: unknown }).id === "string" &&
    typeof (agent as { name?: unknown }).name === "string"
  );
}

async function loadExplicitBot(agentId: string): Promise<BotDetailLookup> {
  const response = await tryClient(
    `/api/agents/${encodeURIComponent(agentId)}`,
  );
  if (response.status === 404) return { status: "missing" };
  if (!response.ok) throw new Error("Couldn't load this Bot.");

  const body: unknown = await response.json().catch(() => null);
  if (!isAgentEnvelope(body)) throw new Error("Couldn't load this Bot.");
  return { bot: body.agent, status: "found" };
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

/** While the Bots load: the header band and the welcome's outline in glass shimmers, not a blank. */
function BotScreenLoading() {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ConversationHeader>
        <ShimmerBar h={24} round w={24} />
        <ShimmerBar h={12} w={140} />
      </ConversationHeader>
      <Loading className="mx-auto flex w-full max-w-3xl flex-1 flex-col items-center justify-center gap-3 px-4">
        <ShimmerBar h={64} round w={64} />
        <ShimmerBar h={20} w={180} />
        <ShimmerBar h={12} w={260} />
      </Loading>
    </div>
  );
}

/** What to ask a Bot that works in a browser, offered before the first message. */
const STARTER_PROMPTS = [
  "Open news.ycombinator.com and list the five top stories",
  "Find the opening hours of the nearest public library",
  "Compare the pricing pages of Notion and Coda",
];

/**
 * Puts a starter prompt in the packaged chat's box and focuses it, ready to send or change. The box
 * is the package's own controlled textarea, so the text goes in the way typing does: through the
 * element's value setter and an input event, which React reads as a change.
 */
function fillComposer(from: HTMLElement, text: string) {
  const box = from
    .closest('[data-slot="bot-chat"]')
    ?.querySelector<HTMLTextAreaElement>(
      '[data-testid="copilot-chat-textarea"]',
    );
  if (!box) return;
  Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set?.call(box, text);
  box.dispatchEvent(new Event("input", { bubbles: true }));
  box.focus();
}

/**
 * The Bot's screen before anything is said: its orb, its name, what it does, and three things to
 * ask, in the reading column above the composer. The packaged chat's own welcome never shows here
 * (a chat given its thread skips it), and an empty transcript was a blank canvas.
 */
function BotWelcome({ agentId, name }: { agentId: string; name: string }) {
  return (
    <div className="mx-auto flex min-h-[min(60vh,28rem)] w-full max-w-3xl flex-col items-center justify-center gap-5 px-4 py-8 text-center">
      <BotOrb name={name} seed={agentId} size={64} />
      <div className="flex flex-col gap-1.5">
        <h2 className="text-balance font-semibold text-2xl tracking-[-0.018em]">
          What should {name} do?
        </h2>
        <p className="text-pretty text-muted-foreground">
          It opens pages in its own browser while you watch, and tells you
          what it found.
        </p>
      </div>
      <ul aria-label="Things to ask" className="flex w-full flex-col gap-2">
        {STARTER_PROMPTS.map((prompt) => (
          <li key={prompt}>
            <button
              className="liquid-card liquid-card-interactive liquid-press group/prompt flex min-h-11 w-full items-center gap-3 rounded-card px-4 py-2.5 text-left text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
              onClick={(event) => fillComposer(event.currentTarget, prompt)}
              type="button"
            >
              <span className="min-w-0 flex-1">{prompt}</span>
              <IconArrowUpRight
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground transition-colors group-hover/prompt:text-foreground"
              />
            </button>
          </li>
        ))}
      </ul>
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

  if (isPending || (shouldLoadExplicitBot && isDetailPending))
    return <BotScreenLoading />;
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
  const { threadId, history, startNew } = useBotThread(agentId);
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
  /*
   * The transcript, or the welcome while there is nothing in it. Made once per Bot (this component
   * is keyed on it), so the packaged chat never sees a new component and remounts its list.
   */
  const messageView = useMemo(
    () =>
      function BotMessages(props: CopilotChatMessageViewProps) {
        if (!props.messages?.length && !props.isRunning)
          return <BotWelcome agentId={agentId} name={name} />;
        return (
          <CopilotChatMessageView
            {...props}
            assistantMessage={TelemetryAssistantMessage}
          />
        );
      },
    [agentId, name],
  );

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
          <ChannelAvatar participantIds={[agentId]} size={24} />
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
          {threadId ? (
            <CopilotChat
              agentId={agentId}
              /*
               * The box focused on arrival, named for the Bot, and without the package's "AI can
               * make mistakes" line, which sat under it in another face.
               */
              input={{ autoFocus: true, showDisclaimer: false }}
              key={`${agentId}:${threadId}`}
              labels={{ chatInputPlaceholder: `Message ${name}` }}
              messageView={messageView}
              threadId={threadId}
            />
          ) : null}
        </div>
      </div>
    </DetailPanel>
  );
}
