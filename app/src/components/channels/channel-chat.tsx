import {
  type InfiniteData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { ConversationAllowances } from "@/components/approvals/conversation-allowances";
import { BotWorkingStripSlot } from "@/components/channels/bot-working-strip";
import { ChannelWorkRows } from "@/components/channels/channel-work";
import { Composer, type ComposerDraft } from "@/components/channels/composer";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { ConversationIntro } from "@/components/channels/conversation-intro";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import { VoiceCallWidget } from "@/components/channels/voice-call-widget";
import {
  deriveLiveWorkingLabel,
  MessageList,
} from "@/components/chat/message-list";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useBotModelChoice } from "@/lib/bot-agents/queries";
import {
  recordChannelActivityMutationOptions,
  setChannelBusy,
} from "@/lib/channels/mutations";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import {
  type ChatFile,
  chatFilesOf,
  useChannelChat,
} from "@/lib/chat/use-channel-chat";
import { useChannelVoice } from "@/lib/chat/use-channel-voice";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { requestFor } from "@/lib/models/effort";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { useConversationModel } from "@/lib/models/run-model";
import "./chat-liquid.css";

export type ChannelChatProps = {
  channel: AgentChannel;
  runtimeAgentId: string;
};

/**
 * One channel's conversation with one Bot, powered directly by Vercel AI SDK `useChat`
 * over BotOS's `/api/chat/:threadId*` endpoints (Pi + Postgres + `StreamBus`).
 *
 * Replaces the legacy 2,198-LOC CopilotKit `ChannelChat` with a clean, modular shell:
 * - `useChannelChat` (history load, `resumeStream`, send, stop, reload-safe toolOutput CAS)
 * - `useChannelVoice` (`useVoiceCall` + `thread_persisted` mid-call refresh)
 * - `MessageList` + `ToolPartRenderer` + `<SandboxedHtmlFrame>`
 * - Calm Liquid Glass pill composer (`DESIGN.md`).
 */
export function ChannelChat({ channel, runtimeAgentId }: ChannelChatProps) {
  const queryClient = useQueryClient();
  const { data: agentProfiles, isPending: agentsPending } = useQuery(
    agentListQueryOptions(),
  );
  const botProfile = agentProfiles?.find(
    (profile) => profile.id === runtimeAgentId,
  );
  const botName = botProfile?.name ?? channel.name;
  const botSeed = botProfile?.avatarSeed ?? runtimeAgentId;

  const modelChoice = useBotModelChoice(botProfile);
  const picksModel = modelChoice.takes;
  const models = useQuery({
    ...modelCatalogueQueryOptions(),
    enabled: channel.active && picksModel,
  });
  const runModel = useConversationModel(
    channel.id,
    picksModel ? models.data : undefined,
  );
  const runModelRef = useRef(runModel);
  runModelRef.current = runModel;
  const modelsDataRef = useRef(models.data);
  modelsDataRef.current = models.data;

  const recordActivity = useMutation(recordChannelActivityMutationOptions());
  const recordActivityRef = useRef(recordActivity);
  recordActivityRef.current = recordActivity;

  const chat = useChannelChat({
    threadId: channel.threadId,
    channelId: channel.id,
    getTurnOptions: () => {
      const pick = runModelRef.current.value;
      const resolved = pick
        ? requestFor(pick, modelsDataRef.current)
        : undefined;
      return {
        ...(resolved?.model ? { modelOverride: resolved.model } : {}),
        ...(resolved?.effort ? { effort: resolved.effort } : {}),
      };
    },
    onFinish: (lastAssistantText) => {
      if (lastAssistantText) {
        void recordActivityRef.current
          .mutateAsync({
            channelId: channel.id,
            text: lastAssistantText,
            agentId: runtimeAgentId,
            at: new Date().toISOString(),
          })
          .catch(() => undefined);
      }
      void queryClient.invalidateQueries({ queryKey: ["channels"] });
    },
  });

  useEffect(() => {
    void setChannelBusy({ channelId: channel.id, busy: chat.isStreaming });
    return () => {
      void setChannelBusy({ channelId: channel.id, busy: false });
    };
  }, [channel.id, chat.isStreaming]);

  const sendText = useCallback(
    async (text: string, files?: readonly ChatFile[]) => {
      if (!channel.active) return;
      await runModelRef.current.beforeSend();
      await chat.send(text, files);
    },
    [channel.active, chat],
  );

  const voice = useChannelVoice({
    channelId: channel.id,
    botId: runtimeAgentId,
    botName,
    botSeed,
    disabled: !channel.active,
    messages: chat.messages,
    isStreaming: chat.isStreaming,
    sendMessage: sendText,
    refetchMessages: chat.refetchMessages,
  });

  const handleStop = useCallback(() => {
    voice.stopEpochRef.current += 1;
    void chat.stop();
  }, [voice.stopEpochRef, chat]);

  const askFromComponent = useCallback(
    (text: string) => {
      void sendText(text).catch(() => undefined);
    },
    [sendText],
  );

  // Send the create-channel seed message once on initial navigation.
  const firstRef = useRef<
    { text: string; files: ChatFile[] } | null | undefined
  >(undefined);
  if (firstRef.current === undefined) {
    const pending = takeFirstMessage(channel.id);
    // The files Home or `/channel/new` uploaded for the first message ride it, not just its words.
    firstRef.current = pending
      ? { text: pending.text, files: chatFilesOf(pending.attachments) }
      : null;
  }
  const sendTextRef = useRef(sendText);
  sendTextRef.current = sendText;
  useEffect(() => {
    const pending = firstRef.current;
    if (!pending) return;
    firstRef.current = null;
    if (!pending.text.trim() && pending.files.length === 0) return;
    void sendTextRef
      .current(pending.text, pending.files)
      .catch(() => undefined);
  }, []);

  /**
   * The composer has already uploaded every picked, pasted or dropped file to this channel
   * (`channelId` below), so the draft carries stored attachments and they ride the message as
   * `file` parts. A screenshot with no words is a message too. Throwing hands the words and chips
   * back to the box.
   */
  const submitDraft = useCallback(
    async (draft: ComposerDraft) => {
      await sendText(draft.text, chatFilesOf(draft.attachments));
    },
    [sendText],
  );

  /** What the working bar over the composer says; null once the turn is over. */
  const workingLabel = deriveLiveWorkingLabel(chat.messages, chat.isStreaming);

  const showStarterSuggestions =
    channel.agentIds.length === 1 &&
    channel.active &&
    !chat.loading &&
    chat.messages.length === 0 &&
    !chat.isStreaming;

  const findPeerBot = useCallback(
    (botIdOrName: string) => {
      const needle = botIdOrName.trim().toLowerCase();
      const profile = agentProfiles?.find(
        (candidate) =>
          candidate.id.toLowerCase() === needle ||
          candidate.name.toLowerCase() === needle,
      );
      if (!profile) return undefined;
      const listCache = queryClient.getQueryData<InfiniteData<ChannelPage>>(
        channelKeys.list(),
      );
      const directChannel = listCache?.pages
        .flatMap((page) => page.channels)
        .find(
          (entry) =>
            entry.agentIds.length === 1 && entry.agentIds[0] === profile.id,
        );
      return {
        id: profile.id,
        name: profile.name,
        avatarSeed: profile.avatarSeed,
        ...(directChannel ? { href: `/channel/${directChannel.id}` } : {}),
      };
    },
    [agentProfiles, queryClient],
  );

  return (
    <ConversationProvider ask={askFromComponent} threadId={channel.threadId}>
      <div
        className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col"
        data-slot="channel-chat"
      >
        <VoiceCallWidget
          avatarSeed={botSeed}
          call={voice.call}
          name={botName}
          taskRunning={chat.isStreaming}
        />

        <MessageList
          activeRunId={chat.activeRun?.id}
          botName={botName}
          botOf={findPeerBot}
          botSeed={botSeed}
          computerId={runtimeAgentId}
          error={chat.error}
          intro={
            botProfile ? <ConversationIntro agent={botProfile} /> : undefined
          }
          isStreaming={chat.isStreaming}
          liveVoiceTurns={voice.liveVoiceTurns}
          loading={chat.loading}
          messages={chat.messages}
          notice={
            <>
              {channel.active ? (
                <ConversationAllowances threadId={channel.threadId} />
              ) : null}
              {runModel.notice && channel.active ? (
                <p className="pb-2 text-muted-foreground text-sm" role="status">
                  {runModel.notice}
                </p>
              ) : null}
              {channel.active ? null : (
                <p className="pb-2 text-muted-foreground text-sm" role="status">
                  This Bot was deleted. You can still read this conversation,
                  but the Bot can't reply.
                </p>
              )}
            </>
          }
          onSubmitToolOutput={chat.submitToolOutput}
          workingExtra={
            <ChannelWorkRows
              botOf={(botId) =>
                agentProfiles?.find((profile) => profile.id === botId)
              }
              work={channel.work}
            />
          }
        />

        <div className="relative z-10 shrink-0 px-3 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] [[data-keyboard-open]_&]:pb-2 md:px-6 md:pb-5">
          <div className="mx-auto flex w-full max-w-3xl flex-col items-center">
            {showStarterSuggestions ? (
              <StarterSuggestions
                bot={botProfile}
                channelId={channel.id}
                disabled={
                  chat.isStreaming || voice.call.active || runModel.saving
                }
                onSelect={async (text) => {
                  await sendText(text).catch(() => undefined);
                }}
              />
            ) : null}

            <div className="relative w-full">
              <BotWorkingStripSlot
                avatarSeed={botSeed}
                name={botName}
                step={
                  workingLabel
                    ? { status: "working", label: workingLabel }
                    : null
                }
              />
              <Composer
                autoFocus={
                  typeof window !== "undefined" &&
                  window.matchMedia("(pointer: fine)").matches
                }
                channelId={channel.id}
                className="relative w-full"
                compact
                disabled={!channel.active}
                modelPicker={
                  <ModelPicker
                    catalogue={picksModel ? models.data : undefined}
                    disabled={!channel.active}
                    // Hold the pill's room until it is known whether, and on what, this Bot runs.
                    loading={
                      agentsPending ||
                      modelChoice.deciding ||
                      (picksModel && (models.isPending || runModel.loading))
                    }
                    onChange={runModel.choose}
                    saving={runModel.saving}
                    value={runModel.value}
                  />
                }
                onStop={chat.isStreaming ? handleStop : undefined}
                onSubmit={submitDraft}
                pending={chat.isStreaming || runModel.saving}
                placeholder={`Message ${botName}…`}
                stoppable={chat.isStreaming}
                voiceCall={
                  voice.call.available && channel.active
                    ? {
                        active: voice.call.active,
                        supported: voice.call.supported,
                        onStart: voice.call.open,
                      }
                    : undefined
                }
              />
            </div>
          </div>
        </div>
      </div>
    </ConversationProvider>
  );
}
