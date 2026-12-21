import { IconArrowUp, IconPlayerStopFilled } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ConversationAllowances } from "@/components/approvals/conversation-allowances";
import { BotWorkingStripSlot } from "@/components/channels/bot-working-strip";
import { ChannelWorkRows } from "@/components/channels/channel-work";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { ConversationIntro } from "@/components/channels/conversation-intro";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import { VoiceCallWidget } from "@/components/channels/voice-call-widget";
import {
  deriveLiveWorkingLabel,
  MessageList,
} from "@/components/chat/message-list";
import { IconWaveform } from "@/components/icons/waveform";
import { GlassIconButton } from "@/components/liquid";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useBotModelChoice } from "@/lib/bot-agents/queries";
import {
  recordChannelActivityMutationOptions,
  setChannelBusy,
} from "@/lib/channels/mutations";
import type { AgentChannel } from "@/lib/channels/queries";
import { useChannelChat } from "@/lib/chat/use-channel-chat";
import { useChannelVoice } from "@/lib/chat/use-channel-voice";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { requestFor } from "@/lib/models/effort";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { useConversationModel } from "@/lib/models/run-model";
import { cn } from "@/lib/utils";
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
    async (text: string) => {
      if (!channel.active) return;
      await runModelRef.current.beforeSend();
      await chat.send(text);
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
  const firstRef = useRef<{ text: string } | null | undefined>(undefined);
  if (firstRef.current === undefined) {
    const pending = takeFirstMessage(channel.id);
    firstRef.current = pending ? { text: pending.text } : null;
  }
  const sendTextRef = useRef(sendText);
  sendTextRef.current = sendText;
  useEffect(() => {
    const pending = firstRef.current;
    if (!pending) return;
    firstRef.current = null;
    if (!pending.text.trim()) return;
    void sendTextRef.current(pending.text).catch(() => undefined);
  }, []);

  const [draft, setDraft] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const canSend =
    channel.active && !chat.isStreaming && draft.trim().length > 0;

  const resizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, []);

  const submitDraft = useCallback(async () => {
    const text = draft.trim();
    if (!text || !channel.active || chat.isStreaming) return;
    setDraft("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
    try {
      await sendText(text);
    } catch {
      setDraft(text);
    }
  }, [draft, channel.active, chat.isStreaming, sendText]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitDraft();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void submitDraft();
    }
  };

  /** What the working bar over the composer says; null once the turn is over. */
  const workingLabel = deriveLiveWorkingLabel(chat.messages, chat.isStreaming);

  const showStarterSuggestions =
    channel.agentIds.length === 1 &&
    channel.active &&
    !chat.loading &&
    chat.messages.length === 0 &&
    !chat.isStreaming;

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

        <div className="relative z-10 shrink-0 px-3 pt-1 pb-3 md:px-6 md:pb-5">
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
              <form
                className="chat-glass chat-glass-focus flex w-full flex-col gap-1.5 rounded-[26px] px-3 py-2"
                onSubmit={handleSubmit}
              >
                <textarea
                  aria-label={`Message ${botName}`}
                  className={cn(
                    "max-h-[180px] min-h-9 w-full resize-none bg-transparent px-2 py-1.5 text-foreground text-sm leading-relaxed placeholder:text-muted-foreground focus:outline-none disabled:opacity-60",
                  )}
                  disabled={!channel.active}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    resizeTextarea();
                  }}
                  onKeyDown={handleKeyDown}
                  placeholder={
                    chat.isStreaming
                      ? "Reply is streaming…"
                      : `Message ${botName}…`
                  }
                  ref={textareaRef}
                  rows={1}
                  value={draft}
                />

                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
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
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {voice.call.available ? (
                      <GlassIconButton
                        aria-label={
                          voice.call.active
                            ? "Voice call active"
                            : "Start voice call"
                        }
                        disabled={
                          !channel.active ||
                          !voice.call.supported ||
                          voice.call.active
                        }
                        onClick={voice.call.open}
                        size="sm"
                        title={
                          voice.call.supported
                            ? "Voice call"
                            : "Voice calls aren't supported in this browser"
                        }
                      >
                        <IconWaveform className="size-4" />
                      </GlassIconButton>
                    ) : null}

                    {chat.isStreaming ? (
                      <GlassIconButton
                        aria-label="Stop reply"
                        onClick={handleStop}
                        size="sm"
                        title="Stop"
                        tone="primary"
                      >
                        <IconPlayerStopFilled className="size-3.5" />
                      </GlassIconButton>
                    ) : (
                      <GlassIconButton
                        aria-label="Send message"
                        disabled={!canSend}
                        size="sm"
                        title="Send"
                        tone="primary"
                        type="submit"
                      >
                        <IconArrowUp className="size-4" stroke={2.2} />
                      </GlassIconButton>
                    )}
                  </div>
                </div>
              </form>
            </div>
          </div>
        </div>
      </div>
    </ConversationProvider>
  );
}
