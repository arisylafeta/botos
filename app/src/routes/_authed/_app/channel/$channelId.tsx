import { IconListDetails, IconSettings } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import { z } from "zod";
import { AgentProfile } from "@/components/agents/agent-profile";
import { ConversationApprovals } from "@/components/approvals/inline-approval";
import { BotPausedBanner } from "@/components/bot-profile/pause-banner";
import { ChannelAvatar } from "@/components/channels/avatar";
import { ChannelChat } from "@/components/channels/channel-chat";
import { ConversationActions } from "@/components/channels/conversation-actions";
import {
  ConversationHeader,
  HEADER_GLASS,
} from "@/components/channels/conversation-header";
import { InlineNotice } from "@/components/channels/inline-notice";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { useAutoWatchScreen } from "@/components/computer/use-auto-watch-screen";
import { DetailPanel } from "@/components/layout/detail-panel";
import { GlassIconButton } from "@/components/liquid";
import { TaskDetails } from "@/components/tasks/task-details";
import { conversationLoadFailure } from "@/lib/channels/load-failure";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import {
  type AgentChannel,
  channelQueryOptions,
  listedChannel,
} from "@/lib/channels/queries";
import { ClientError } from "@/lib/client";
import { useOpenComputerOnRequest } from "@/lib/computers/panel-view";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { useConnectionLost } from "@/lib/desktop/connection-lost";
import { EASE_OUT } from "@/lib/motion";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import { taskListQueryOptions } from "@/lib/tasks/queries";
import { cn } from "@/lib/utils";

const chatSearchSchema = z.object({
  settings: z.boolean().optional(),
  /** Opens the Bot's screen in the shared detail pane. */
  watch: z.boolean().optional(),
  /** Opens a task's details (who ran it, what it read and made) in the shared detail pane. */
  details: z.boolean().optional(),
});

const HEADING_ENTRANCE_SECONDS = 0.18;
const HEADING_ENTRANCE_OFFSET = "translateY(4px)";

/**
 * Shared detail pane width for the live screen view. A glimpse, not a place to read the page: it shows that the Bot is
 * browsing and roughly what, and the full-size view (one click on the picture) is where the page is read.
 */
const SCREEN_PANEL_WIDTH = 360;

export const Route = createFileRoute("/_authed/_app/channel/$channelId")({
  validateSearch: chatSearchSchema,
  component: RouteComponent,
});

function RouteComponent() {
  const { channelId } = Route.useParams();
  const { settings, watch, details } = Route.useSearch();
  const channel = useQuery(channelQueryOptions(channelId));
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
  // A task's own conversation: its details open beside it.
  const { data: task } = useQuery({
    ...taskListQueryOptions(),
    select: (tasks) => tasks.find((one) => one.channelId === channelId),
  });
  const isShowingDetails = details === true && task !== undefined;
  /** Channel routing currently supports one coworker. */
  const agentId = channel.data?.agentIds[0];
  const noComputers = useNoBotComputers() === true;

  useMarkOpenChannelRead(channelId);

  // Browser activity may auto-open the screen once per run unless this run was dismissed.
  const autoWatch = useAutoWatchScreen({
    botId: agentId,
    watching: isWatching,
    busy: isSettingsOpen,
    open: () =>
      navigate({
        search: (previous) => ({
          ...previous,
          settings: undefined,
          watch: true,
        }),
      }),
    close: () =>
      navigate({ search: (previous) => ({ ...previous, watch: undefined }) }),
  });

  // A command in the chat clicked opens the Computer on its terminal.
  useOpenComputerOnRequest(agentId, () => show("watch"));

  // Settings, watch and a task's details share one pane; opening one clears the others' URL flags.
  const show = (next: "settings" | "watch" | "details" | null) => {
    // Dismissal applies only to the current browser-activity run.
    if (next !== "watch" && isWatching) autoWatch.dismiss();
    return navigate({
      search: (previous) => ({
        ...previous,
        settings: next === "settings" ? true : undefined,
        watch: next === "watch" ? true : undefined,
        details: next === "details" ? true : undefined,
      }),
    });
  };

  return (
    <DetailPanel
      onClose={() => show(null)}
      open={
        (isSettingsOpen || isWatching || isShowingDetails) &&
        agentId !== undefined
      }
      detailWidth={isWatching ? SCREEN_PANEL_WIDTH : undefined}
      title={
        isWatching ? "Computer" : isShowingDetails ? "Task details" : undefined
      }
      waiting={
        channel.data ? (
          <ConversationApprovals threadId={channel.data.threadId} />
        ) : null
      }
      detail={
        agentId === undefined ? null : isShowingDetails && task ? (
          <TaskDetails task={task} />
        ) : isWatching ? (
          // Manual watch remains active even when there is no current browser action.
          <ComputerViewPanel agentId={agentId} name={channel?.data?.name} />
        ) : (
          <AgentProfile
            agentId={agentId}
            footer={
              channel.data ? (
                <ConversationActions
                  channelId={channelId}
                  leave={() => navigate({ to: "/" })}
                />
              ) : null
            }
          />
        )
      }
    >
      <ConversationHeader
        actions={
          <>
            {task ? (
              <GlassIconButton
                aria-label="Task details"
                aria-pressed={isShowingDetails}
                className={cn(
                  HEADER_GLASS,
                  isShowingDetails && "text-foreground",
                )}
                material="tinted"
                icon={<IconListDetails className="size-4.5" stroke={1.75} />}
                onClick={() => show(isShowingDetails ? null : "details")}
              />
            ) : null}
            <ComputerChatControls
              computerId={agentId}
              noComputers={noComputers}
              open={isWatching}
              onOpenChange={(open) => show(open ? "watch" : null)}
            />
            <GlassIconButton
              aria-label="This conversation's Bot"
              aria-pressed={isSettingsOpen}
              // Tinted, not clear: the panel behind the header is one flat colour, so there is
              // nothing for clear glass to bend, and clear glass pictures the page on every frame.
              className={cn(HEADER_GLASS, isSettingsOpen && "text-foreground")}
              material="tinted"
              disabled={agentId === undefined}
              icon={<IconSettings className="size-4.5" stroke={1.75} />}
              onClick={() => show(isSettingsOpen ? null : "settings")}
            />
          </>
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
          <ChannelAvatar participantIds={named?.agentIds ?? []} size={24} />
        </motion.div>
        <motion.span
          animate={
            prefersReducedMotion
              ? { opacity: 1 }
              : { opacity: 1, transform: "translateY(0px)" }
          }
          className="min-w-0 truncate font-medium text-sm tracking-[-0.01em]"
          initial={
            prefersReducedMotion
              ? { opacity: 0 }
              : { opacity: 0, transform: HEADING_ENTRANCE_OFFSET }
          }
          key={`name:${named?.name ?? channelId}`}
          transition={{
            duration: HEADING_ENTRANCE_SECONDS,
            ease: EASE_OUT,
          }}
        >
          {/* Nothing while it loads, unless the list names it; one that could not load is still a conversation. */}
          {named?.name ?? (channel.error ? "Conversation" : null)}
        </motion.span>
      </ConversationHeader>
      {agentId && channel.data?.agentIds.length === 1 ? (
        <BotPausedBanner agentId={agentId} />
      ) : null}
      <ChannelBody
        channel={channel.data}
        isPending={channel.isPending}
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
  channel,
  isPending,
  waitingForOpenBot,
  failure,
  onRetry,
  retrying,
}: {
  channel: AgentChannel | undefined;
  isPending: boolean;
  /** The connection line shows: the read waits for OpenBot, however long that takes. */
  waitingForOpenBot: boolean;
  /** What to say when there is no conversation to draw (`conversationLoadFailure`). */
  failure: string | null;
  /** Asks again; not given where asking again cannot help. */
  onRetry?: () => void;
  retrying: boolean;
}) {
  if (isPending) {
    // Nothing while the channel loads: a placeholder inside a local round-trip is a flicker. While
    // OpenBot can't be reached the wait has no end in sight, and the line above already says why.
    return waitingForOpenBot ? (
      <p className="p-8 text-sm text-muted-foreground">
        This conversation will show here when OpenBot answers.
      </p>
    ) : null;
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
      runtimeAgentId={runtimeAgentId}
    />
  );
}
