import { IconStack2 } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { z } from "zod";
import { AgentProfile } from "@/components/agents/agent-profile";
import { ConversationApprovals } from "@/components/approvals/inline-approval";
import {
  ARTIFACT_PANEL_DEFAULT_WIDTH,
  ARTIFACT_PANEL_MAX_WIDTH,
  ARTIFACT_PANEL_MIN_WIDTH,
  ARTIFACT_PANEL_WIDTH_STORAGE_KEY,
  ArtifactPane,
} from "@/components/artifacts/artifact-pane";
import type { SendToChannelFn } from "@/components/artifacts/widget-bridge";
import { BotPausedBanner } from "@/components/bot-profile/pause-banner";
import { ChannelAvatar } from "@/components/channels/avatar";
import { ChannelChat } from "@/components/channels/channel-chat";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { ConversationHeader } from "@/components/channels/conversation-header";
import { InlineNotice } from "@/components/channels/inline-notice";
import { useAutoWatchScreen } from "@/components/computer/use-auto-watch-screen";
import { DetailPanel } from "@/components/layout/detail-panel";
import {
  GlassIconButton,
  SecondaryGlassButton,
  ShimmerBar,
} from "@/components/liquid";
import { TranscriptSkeleton } from "@/components/skeletons";
import { TaskDetails } from "@/components/tasks/task-details";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { channelArtifactsQueryOptions } from "@/lib/artifacts";
import { useBotModelChoice } from "@/lib/bot-agents/queries";
import { saveLastBotChat } from "@/lib/channels/last-bot-chat";
import { conversationLoadFailure } from "@/lib/channels/load-failure";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import {
  type AgentChannel,
  channelQueryOptions,
  listedChannel,
} from "@/lib/channels/queries";
import { ClientError } from "@/lib/client";
import {
  followedView,
  subscribeToViews,
  useOpenComputerOnRequest,
} from "@/lib/computers/panel-view";
import { useConnectionLost } from "@/lib/desktop/connection-lost";
import { EASE_OUT } from "@/lib/motion";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import { taskListQueryOptions } from "@/lib/tasks/queries";
import { cn } from "@/lib/utils";

const chatSearchSchema = z.object({
  settings: z.boolean().optional(),
  /** Opens the Bot's live browser/terminal in the shared detail pane. */
  watch: z.boolean().optional(),
  /** Selects between the Browser and Terminal tabs when watching the Bot's computer. */
  view: z.enum(["browser", "terminal"]).optional(),
  /** Opens a task's details (who ran it, what it read and made) in the shared detail pane. */
  details: z.boolean().optional(),
  /** Opens a workspace artifact tab in the unified Artifact Pane. */
  artifact: z.string().min(1).optional(),
  /** Opens the unified Artifact Pane in its empty launcher state when no tab is open yet. */
  pane: z.enum(["artifacts"]).optional(),
});

const HEADING_ENTRANCE_SECONDS = 0.14;

export const Route = createFileRoute("/_authed/_app/channel/$channelId")({
  validateSearch: chatSearchSchema,
  component: RouteComponent,
});

function RouteComponent() {
  const { channelId } = Route.useParams();
  const { settings, watch, view, details, artifact, pane } = Route.useSearch();
  const channel = useQuery(channelQueryOptions(channelId));
  const pinnedArtifactsQuery = useQuery(
    channelArtifactsQueryOptions(channelId),
  );
  const pinnedArtifacts = pinnedArtifactsQuery.data ?? [];
  /*
   * While the conversation's own read is on its way, it is named from the sidebar's list when the
   * list has it: for as long as OpenBot can't be reached that read waits, and the header stayed bare.
   */
  const listed = listedChannel(useQueryClient(), channelId);
  const named = channel.data ?? listed;
  // The connection line says why nothing loads; the pane says only that the conversation will show.
  const { lost } = useConnectionLost();
  // Named in a failure only for somebody with another organization the conversation could be in.
  const organizations = useOrganizationChoices();
  const organization =
    organizations && organizations.organizations.length > 1
      ? organizations.organizations.find(
          (one) => one.id === organizations.currentId,
        )?.name
      : undefined;
  const navigate = Route.useNavigate();
  const isSettingsOpen = settings === true;
  const prefersReducedMotion = useReducedMotion();
  const isWatching = watch === true;
  const activeArtifactId = artifact ?? null;
  const isArtifactOpen = activeArtifactId !== null;
  const isLauncherOpen = pane === "artifacts" && !isArtifactOpen && !isWatching;
  const isArtifactPaneOpen = isArtifactOpen || isWatching || isLauncherOpen;
  // A task's own conversation: its details open beside it.
  const { data: task } = useQuery({
    ...taskListQueryOptions(),
    select: (tasks) => tasks.find((one) => one.channelId === channelId),
  });
  const isShowingDetails = details === true && task !== undefined;
  /** Channel routing currently supports one coworker. */
  const agentId = channel.data?.agentIds[0];
  const followed = useSyncExternalStore(
    subscribeToViews,
    () => (agentId ? followedView(agentId) : undefined),
    () => (agentId ? followedView(agentId) : undefined),
  );
  const activeComputerTab: "browser" | "terminal" =
    view ?? (followed === "terminal" ? "terminal" : "browser");

  // Channel-bound sender for `supabots.send()` — strictly tied to this open channel's live chat.
  const channelSendRef = useRef<{
    channelId: string;
    send: (text: string) => Promise<void>;
  } | null>(null);
  const registerChannelSend = useCallback(
    (sendFn: ((text: string) => Promise<void>) | null) => {
      channelSendRef.current = sendFn ? { channelId, send: sendFn } : null;
    },
    [channelId],
  );
  const sendToCurrentChannel = useCallback<SendToChannelFn>(
    async (targetChannelId, formattedMessage) => {
      const bound = channelSendRef.current;
      if (
        !bound ||
        bound.channelId !== channelId ||
        targetChannelId !== channelId
      ) {
        throw new Error(
          "supabots.send() is only available inside an open channel.",
        );
      }
      await bound.send(formattedMessage);
    },
    [channelId],
  );

  useMarkOpenChannelRead(channelId);

  const isDirectChannel =
    named?.active &&
    named.agentIds.length === 1 &&
    listed?.task !== true &&
    task === undefined;
  const directAgentId = isDirectChannel ? named.agentIds[0] : undefined;
  useEffect(() => {
    if (!directAgentId) return;
    saveLastBotChat({ kind: "channel", channelId, agentId: directAgentId });
  }, [channelId, directAgentId]);

  // Browser activity may auto-open the screen once per run unless this run was dismissed or an artifact/settings pane is open.
  const autoWatch = useAutoWatchScreen({
    botId: agentId,
    watching: isWatching,
    busy: isSettingsOpen || isArtifactOpen || isLauncherOpen,
    open: () =>
      navigate({
        search: (previous) => ({
          ...previous,
          settings: undefined,
          details: undefined,
          artifact: undefined,
          pane: undefined,
          watch: true,
          view: "browser",
        }),
      }),
    close: () =>
      navigate({
        search: (previous) => ({
          ...previous,
          watch: undefined,
          view: undefined,
        }),
      }),
  });

  // A command in the chat clicked opens the Terminal tab directly.
  useOpenComputerOnRequest(agentId, (requestedView) =>
    show(requestedView === "terminal" ? "terminal" : "browser"),
  );

  // Settings, browser, terminal, task details, and artifacts share one pane; opening one clears the others' URL flags.
  const show = useCallback(
    (
      next:
        | "settings"
        | "watch"
        | "browser"
        | "terminal"
        | "details"
        | "launcher"
        | null,
    ) => {
      const openingComputer =
        next === "watch" || next === "browser" || next === "terminal";
      // Dismissal applies only to the current browser-activity run.
      if (!openingComputer && isWatching) autoWatch.dismiss();
      return navigate({
        search: (previous) => ({
          ...previous,
          settings: next === "settings" ? true : undefined,
          watch: openingComputer ? true : undefined,
          view: next === "browser" || next === "terminal" ? next : undefined,
          details: next === "details" ? true : undefined,
          artifact: undefined,
          pane: next === "launcher" ? "artifacts" : undefined,
        }),
      });
    },
    [autoWatch, isWatching, navigate],
  );

  const openArtifact = useCallback(
    (artifactId: string) => {
      if (isWatching) autoWatch.dismiss();
      return navigate({
        search: (previous) => ({
          ...previous,
          settings: undefined,
          watch: undefined,
          view: undefined,
          details: undefined,
          pane: undefined,
          artifact: artifactId,
        }),
      });
    },
    [autoWatch, isWatching, navigate],
  );

  const canOpenPane =
    isArtifactOpen || isLauncherOpen
      ? true
      : (isSettingsOpen || isWatching || isShowingDetails) &&
        agentId !== undefined;

  return (
    <DetailPanel
      accessibleTitle={
        isArtifactOpen || isLauncherOpen
          ? "Artifacts"
          : activeComputerTab === "terminal"
            ? "Terminal"
            : "Browser"
      }
      detailWidth={
        isArtifactPaneOpen ? ARTIFACT_PANEL_DEFAULT_WIDTH : undefined
      }
      fillHeight={isArtifactPaneOpen}
      hideHeader={isArtifactPaneOpen}
      maxWidth={ARTIFACT_PANEL_MAX_WIDTH}
      minWidth={ARTIFACT_PANEL_MIN_WIDTH}
      mobileSide={isArtifactPaneOpen ? "right" : "bottom"}
      onClose={() => show(null)}
      open={canOpenPane}
      resizable={isArtifactPaneOpen}
      storageKey={
        isArtifactPaneOpen ? ARTIFACT_PANEL_WIDTH_STORAGE_KEY : undefined
      }
      title={isShowingDetails ? "Task details" : undefined}
      waiting={
        channel.data ? (
          <ConversationApprovals threadId={channel.data.threadId} />
        ) : null
      }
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
            channelId={channelId}
            channelName={channel.data?.name}
            onClose={() => show(null)}
            onSelectArtifact={openArtifact}
            onSelectBrowser={() => show("browser")}
            onSelectLauncher={() => show("launcher")}
            onSelectTerminal={() => show("terminal")}
            pinnedArtifacts={pinnedArtifacts}
            sendToChannel={sendToCurrentChannel}
          />
        ) : agentId === undefined ? null : isShowingDetails && task ? (
          <TaskDetails task={task} />
        ) : (
          <AgentProfile
            agentId={agentId}
            channelId={channelId}
            onDeleted={() => void navigate({ to: "/" })}
            onDuplicated={(copyId) =>
              void navigate({
                search: { agent: copyId, settings: true },
                to: "/channel/new",
              })
            }
            onHidden={() => void navigate({ to: "/" })}
          />
        )
      }
    >
      <ConversationHeader
        onPillClick={
          agentId !== undefined
            ? () => show(isSettingsOpen ? null : "settings")
            : undefined
        }
        // Pending, not just unclickable: the pill keeps the button's shape while the read is on its way.
        pillPending={channel.isPending}
        pillLabel={
          named?.name ? `Open ${named.name} details` : "Open Bot details"
        }
        pillPressed={isSettingsOpen}
        actions={
          pinnedArtifacts.length > 0 ? (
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
                  void show(null);
                } else {
                  const first = pinnedArtifacts[0];
                  if (first) void openArtifact(first.id);
                  else void show("launcher");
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
                  void show(null);
                } else {
                  void show("launcher");
                }
              }}
            />
          )
        }
      >
        {/* Keyed on the displayed name so cold channel loads animate the resolved name, not the id. */}
        <motion.div
          animate={{ opacity: 1 }}
          // The avatar's room is kept while the conversation loads, so the name does not move when
          // it arrives; a conversation that could not be loaded has no avatar to wait for.
          className={cn(
            "shrink-0",
            channel.isError && !named ? "hidden" : null,
          )}
          initial={{ opacity: 0 }}
          key={`avatar:${named?.name ?? channelId}`}
          transition={{
            duration: HEADING_ENTRANCE_SECONDS,
            ease: EASE_OUT,
          }}
        >
          <ChannelAvatar participantIds={named?.agentIds ?? []} size={32} />
        </motion.div>
        <motion.span
          animate={{ opacity: 1 }}
          className="min-w-0 truncate font-medium text-sm tracking-[-0.01em]"
          initial={prefersReducedMotion ? false : { opacity: 0 }}
          key={`name:${named?.name ?? channelId}`}
          transition={{
            duration: HEADING_ENTRANCE_SECONDS,
            ease: EASE_OUT,
          }}
        >
          {/* Shimmer while it loads unless the list names it; one that could not load is still a conversation. */}
          {named?.name ??
            (channel.isPending ? (
              <ShimmerBar h={13} round w={108} />
            ) : channel.error ? (
              "Conversation"
            ) : null)}
        </motion.span>
      </ConversationHeader>
      {agentId && channel.data?.agentIds.length === 1 ? (
        <BotPausedBanner agentId={agentId} />
      ) : null}
      <ChannelBody
        channel={channel.data}
        channelId={channelId}
        listedAgentId={named?.agentIds[0]}
        isPending={channel.isPending}
        onArtifactCreated={openArtifact}
        onOpenArtifact={openArtifact}
        onRegisterSend={registerChannelSend}
        waitingForOpenBot={lost}
        failure={
          channel.error
            ? conversationLoadFailure(channel.error, organization)
            : null
        }
        // A conversation that is not there does not come back by asking again.
        onRetry={
          channel.error instanceof ClientError && channel.error.status === 404
            ? undefined
            : () => void channel.refetch()
        }
        retrying={channel.isFetching}
      />
    </DetailPanel>
  );
}

/**
 * A channel with exactly one coworker is its CopilotKit chat. One with several is a group, which
 * redirects to its shared transcript at `/group/$channelId`.
 */
function ChannelBody({
  channelId,
  channel,
  listedAgentId,
  isPending,
  waitingForOpenBot,
  failure,
  onRetry,
  retrying,
  onOpenArtifact,
  onArtifactCreated,
  onRegisterSend,
}: {
  /** The conversation's id from the URL, known before its read lands. */
  channelId: string;
  channel: AgentChannel | undefined;
  /** The conversation's Bot as the sidebar's list names it, while its own read is on the way. */
  listedAgentId: string | undefined;
  isPending: boolean;
  /** The connection line shows: the read waits for OpenBot, however long that takes. */
  waitingForOpenBot: boolean;
  /** What to say when there is no conversation to draw (`conversationLoadFailure`). */
  failure: string | null;
  /** Asks again; not given where asking again cannot help. */
  onRetry?: () => void;
  retrying: boolean;
  onOpenArtifact?: (artifactId: string) => void;
  onArtifactCreated?: (artifactId: string) => void;
  onRegisterSend?: (sendFn: ((text: string) => Promise<void>) | null) => void;
}) {
  if (isPending) {
    // While OpenBot can't be reached the wait has no end in sight, and the line above already says why.
    return waitingForOpenBot ? (
      <p className="p-8 text-sm text-muted-foreground">
        This conversation will show here when Supabots answers.
      </p>
    ) : (
      <PendingChannelShell agentId={listedAgentId} channelId={channelId} />
    );
  }
  if (failure || !channel) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 pt-4">
        <InlineNotice onRetry={onRetry} retrying={retrying}>
          {failure ?? conversationLoadFailure(undefined)}
        </InlineNotice>
      </div>
    );
  }

  const runtimeAgentId =
    channel.agentIds.length === 1 ? channel.agentIds[0] : undefined;
  // Two or more Bots is a group conversation, with its own shared transcript. Every link to a
  // channel lands here, so this is the one redirect they all need.
  if (!runtimeAgentId) {
    return (
      <Navigate
        params={{ channelId: channel.id }}
        replace
        to="/group/$channelId"
      />
    );
  }

  // Remount on channel changes so CopilotKit agent/thread state cannot leak between channels.
  return (
    <ChannelChat
      channel={channel}
      key={channel.id}
      onArtifactCreated={onArtifactCreated}
      onOpenArtifact={onOpenArtifact}
      onRegisterSend={onRegisterSend}
      runtimeAgentId={runtimeAgentId}
    />
  );
}

/**
 * THE CONVERSATION'S OWN LAYOUT WHILE ITS READ IS ON THE WAY: `TranscriptSkeleton`, the same
 * `ConversationView` the chat draws, restoring its transcript and with its composer docked at the
 * bottom, so nothing moves when `ChannelChat` takes over. It used to be the placeholder transcript alone, filling the pane, and
 * the composer arriving under it pushed everything up.
 *
 * The composer is disabled rather than open: the chat mounts its own box, and words typed into this
 * one would be lost with it. The model pill's room is held as the chat holds it, unless the Bot is
 * already known to take no pick.
 */
function PendingChannelShell({
  agentId,
  channelId,
}: {
  agentId: string | undefined;
  /** So the `+` holds its place from the first frame, disabled until `ChannelChat` takes over. */
  channelId: string;
}) {
  const agents = useQuery(agentListQueryOptions());
  const bot = agentId
    ? agents.data?.find((profile) => profile.id === agentId)
    : undefined;
  const choice = useBotModelChoice(bot);
  const holdsModel = bot === undefined || choice.deciding || choice.takes;
  return (
    <TranscriptSkeleton
      channelId={channelId}
      modelPicker={
        <ModelPicker
          catalogue={undefined}
          loading={holdsModel}
          onChange={ignorePick}
          value={undefined}
        />
      }
    />
  );
}

const ignorePick = () => undefined;
