import { IconSettings } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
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
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import { useOpenComputerOnRequest } from "@/lib/computers/panel-view";
import { EASE_OUT } from "@/lib/motion";
import { cn } from "@/lib/utils";

const chatSearchSchema = z.object({
  settings: z.boolean().optional(),
  /** Opens the Bot's screen in the shared detail pane. */
  watch: z.boolean().optional(),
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
  const { settings, watch } = Route.useSearch();
  const channel = useQuery(channelQueryOptions(channelId));
  const navigate = Route.useNavigate();
  const isSettingsOpen = settings === true;
  const prefersReducedMotion = useReducedMotion();
  const isWatching = watch === true;
  /** Channel routing currently supports one coworker. */
  const agentId = channel.data?.agentIds[0];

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

  // Settings and watch share one pane; opening either clears the other URL flag.
  const show = (next: "settings" | "watch" | null) => {
    // Dismissal applies only to the current browser-activity run.
    if (next !== "watch" && isWatching) autoWatch.dismiss();
    return navigate({
      search: (previous) => ({
        ...previous,
        settings: next === "settings" ? true : undefined,
        watch: next === "watch" ? true : undefined,
      }),
    });
  };

  return (
    <DetailPanel
      onClose={() => show(null)}
      open={(isSettingsOpen || isWatching) && agentId !== undefined}
      detailWidth={isWatching ? SCREEN_PANEL_WIDTH : undefined}
      title={isWatching ? "Computer" : undefined}
      waiting={
        channel.data ? (
          <ConversationApprovals threadId={channel.data.threadId} />
        ) : null
      }
      detail={
        agentId === undefined ? null : isWatching ? (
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
            <ComputerChatControls
              computerId={agentId}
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
            channel.isError && !channel.data ? "hidden" : null,
          )}
          initial={{ opacity: 0 }}
          key={`avatar:${channel.data?.name ?? channelId}`}
          transition={{
            duration: HEADING_ENTRANCE_SECONDS,
            ease: EASE_OUT,
          }}
        >
          <ChannelAvatar
            participantIds={channel.data?.agentIds ?? []}
            size={24}
          />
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
          key={`name:${channel.data?.name ?? channelId}`}
          transition={{
            duration: HEADING_ENTRANCE_SECONDS,
            ease: EASE_OUT,
          }}
        >
          {channel.data?.name ?? "Conversation"}
        </motion.span>
      </ConversationHeader>
      {agentId && channel.data?.agentIds.length === 1 ? (
        <BotPausedBanner agentId={agentId} />
      ) : null}
      <ChannelBody
        channel={channel.data}
        isPending={channel.isPending}
        hasError={Boolean(channel.error)}
        onRetry={() => void channel.refetch()}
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
  hasError,
  onRetry,
  retrying,
}: {
  channel: AgentChannel | undefined;
  isPending: boolean;
  hasError: boolean;
  onRetry: () => void;
  retrying: boolean;
}) {
  // Nothing while the channel loads: a placeholder inside a local round-trip is a flicker.
  if (isPending) return null;
  if (hasError || !channel) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 pt-4">
        <InlineNotice onRetry={onRetry} retrying={retrying}>
          Couldn't load this conversation.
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
