import { handedOffBy } from "@openbot/shared/handoff-markers";
import type { ClassifiedRunError } from "@openbot/shared/run-error";
import {
  type InfiniteData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { ConversationAllowances } from "@/components/approvals/conversation-allowances";
import {
  createdArtifactFromToolPart,
  editedArtifactFromToolPart,
} from "@/components/artifacts/artifact-chat-card";
import { BotWorkingStripSlot } from "@/components/channels/bot-working-strip";
import { ChannelWorkRows } from "@/components/channels/channel-work";
import { Composer, type ComposerDraft } from "@/components/channels/composer";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { ConversationIntro } from "@/components/channels/conversation-intro";
import { PromptDock } from "@/components/channels/prompt-dock/prompt-dock";
import type { QueuedMessageItem } from "@/components/channels/prompt-dock/queue-list";
import { SubagentGroup } from "@/components/channels/prompt-dock/subagent-group";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import { VoiceCallWidget } from "@/components/channels/voice-call-widget";
import {
  deriveLiveWorkingLabel,
  MessageList,
} from "@/components/chat/message-list";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { artifactKeys } from "@/lib/artifacts";
import { useBotModelChoice } from "@/lib/bot-agents/queries";
import { useBotDock } from "@/lib/bot-dock";
import {
  recordChannelActivityMutationOptions,
  setChannelBusy,
} from "@/lib/channels/mutations";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { reportChatRunError, steerChatRun } from "@/lib/chat/transport";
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
  /** Opens or focuses a workspace artifact in the Artifact Pane. */
  onOpenArtifact?: (artifactId: string) => void;
  /** Called once when a live `artifact_create` finishes so the Artifact Pane can auto-open. */
  onArtifactCreated?: (artifactId: string) => void;
  /** Registers this open channel's message sender for channel-bound `supabots.send()`. */
  onRegisterSend?: (sendFn: ((text: string) => Promise<void>) | null) => void;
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
export function ChannelChat({
  channel,
  runtimeAgentId,
  onOpenArtifact,
  onArtifactCreated,
  onRegisterSend,
}: ChannelChatProps) {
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

  const dock = useBotDock(runtimeAgentId);

  const chat = useChannelChat({
    threadId: channel.threadId,
    channelId: channel.id,
    botId: runtimeAgentId,
    onDataPart: dock.handleDataPart,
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

  const directAgentId =
    channel.agentIds.length === 1 ? runtimeAgentId : undefined;
  useEffect(() => {
    if (!chat.isStreaming) return;
    void setChannelBusy({
      channelId: channel.id,
      busy: true,
      queryClient,
      agentId: directAgentId,
    });
    return () => {
      void setChannelBusy({
        channelId: channel.id,
        busy: false,
        queryClient,
        agentId: directAgentId,
      });
    };
  }, [channel.id, directAgentId, chat.isStreaming, queryClient]);

  const [retrying, setRetrying] = useState(false);
  const [goalCommandError, setGoalCommandError] = useState<string | null>(null);
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessageItem[]>([]);
  const queuedMessagesRef = useRef(queuedMessages);
  queuedMessagesRef.current = queuedMessages;
  const stoppedByUserRef = useRef(false);

  // Clear slash-goal errors when switching Bots, and reset local message queue on channel switch.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset goal command error on bot switch
  useEffect(() => {
    setGoalCommandError(null);
  }, [runtimeAgentId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset queued messages on channel switch
  useEffect(() => {
    setQueuedMessages([]);
    stoppedByUserRef.current = false;
  }, [channel.id]);

  const sendText = useCallback(
    async (text: string, files?: readonly ChatFile[]) => {
      if (!channel.active) return;
      stoppedByUserRef.current = false;
      setGoalCommandError(null);
      try {
        const slash = await dock.handleSlashGoal(text);
        if (slash.handled) {
          if (slash.sendText) {
            dock.onTurnStart();
            await runModelRef.current.beforeSend();
            await chat.send(slash.sendText, files);
          }
          return;
        }
      } catch (err) {
        setGoalCommandError(
          err instanceof Error ? err.message : "Goal command failed.",
        );
        return;
      }
      dock.onTurnStart();
      await runModelRef.current.beforeSend();
      await chat.send(text, files);
    },
    [channel.active, chat, dock],
  );

  const wasStreamingRef = useRef(chat.isStreaming);
  useEffect(() => {
    if (wasStreamingRef.current && !chat.isStreaming) {
      dock.onStreamEnd();
      const wasStopped = stoppedByUserRef.current;
      stoppedByUserRef.current = false;
      const remaining = queuedMessagesRef.current.filter(
        (item) => item.mode !== "steered",
      );
      if (!wasStopped && remaining.length > 0 && channel.active) {
        const [next, ...rest] = remaining;
        setQueuedMessages(rest);
        if (next) {
          void sendText(next.text, next.files).catch(() => undefined);
        }
      } else if (remaining.length !== queuedMessagesRef.current.length) {
        setQueuedMessages(remaining);
      }
    }
    wasStreamingRef.current = chat.isStreaming;
  }, [chat.isStreaming, dock, channel.active, sendText]);

  const handleRetry = useCallback(async () => {
    if (!channel.active || retrying || chat.isStreaming) return;
    setRetrying(true);
    try {
      await runModelRef.current.beforeSend();
      await chat.retry();
    } finally {
      setRetrying(false);
    }
  }, [channel.active, retrying, chat]);

  const handleLogError = useCallback(
    async (details: ClassifiedRunError) => {
      await reportChatRunError(channel.threadId, {
        botId: runtimeAgentId,
        rawMessage: details.sanitizedMessage,
      });
    },
    [channel.threadId, runtimeAgentId],
  );

  // Bind this open channel's sender strictly for live `supabots.send()` calls while mounted,
  // failing explicitly if the channel is inactive or currently streaming a Bot reply.
  const sendAvailabilityRef = useRef({
    active: channel.active,
    streaming: chat.isStreaming,
  });
  sendAvailabilityRef.current = {
    active: channel.active,
    streaming: chat.isStreaming,
  };

  useEffect(() => {
    if (!onRegisterSend) return;
    onRegisterSend(async (text) => {
      if (!sendAvailabilityRef.current.active) {
        throw new Error(
          "This conversation is inactive and cannot receive widget messages.",
        );
      }
      if (sendAvailabilityRef.current.streaming) {
        throw new Error(
          "The Bot is currently replying. Wait for it to finish before sending.",
        );
      }
      await sendText(text);
    });
    return () => {
      onRegisterSend(null);
    };
  }, [onRegisterSend, sendText]);

  // Auto-open the Artifact Pane once per newly finished live `artifact_create` call
  // (never auto-opening historical artifacts loaded on mount), and refresh channel pins.
  const artifactHistorySeededRef = useRef(false);
  const handledArtifactCreateRef = useRef(new Set<string>());
  const handledArtifactEditRef = useRef(new Set<string>());
  const onArtifactCreatedRef = useRef(onArtifactCreated);
  onArtifactCreatedRef.current = onArtifactCreated;

  useEffect(() => {
    if (chat.loading) return;

    if (!artifactHistorySeededRef.current) {
      artifactHistorySeededRef.current = true;
      for (const message of chat.messages) {
        if (message.role !== "assistant") continue;
        for (const part of message.parts) {
          if (
            !(part.type.startsWith("tool-") || part.type === "dynamic-tool") ||
            !("toolCallId" in part)
          ) {
            continue;
          }
          const created = createdArtifactFromToolPart(part);
          if (created) handledArtifactCreateRef.current.add(part.toolCallId);
          const edited = editedArtifactFromToolPart(part);
          if (edited) handledArtifactEditRef.current.add(part.toolCallId);
        }
      }
      return;
    }

    let newlyCreatedId: string | null = null;
    const editedIds: string[] = [];

    for (const message of chat.messages) {
      if (message.role !== "assistant") continue;
      for (const part of message.parts) {
        if (
          !(part.type.startsWith("tool-") || part.type === "dynamic-tool") ||
          !("toolCallId" in part)
        ) {
          continue;
        }
        const created = createdArtifactFromToolPart(part);
        if (created && !handledArtifactCreateRef.current.has(part.toolCallId)) {
          handledArtifactCreateRef.current.add(part.toolCallId);
          newlyCreatedId = created.id;
        }
        const edited = editedArtifactFromToolPart(part);
        if (edited && !handledArtifactEditRef.current.has(part.toolCallId)) {
          handledArtifactEditRef.current.add(part.toolCallId);
          editedIds.push(edited.artifactId);
        }
      }
    }

    if (newlyCreatedId) {
      void queryClient.invalidateQueries({
        queryKey: artifactKeys.channelPins(channel.id),
      });
      onArtifactCreatedRef.current?.(newlyCreatedId);
    }

    if (editedIds.length > 0) {
      void queryClient.invalidateQueries({
        queryKey: artifactKeys.channelPins(channel.id),
      });
      for (const id of new Set(editedIds)) {
        void queryClient.invalidateQueries({
          queryKey: artifactKeys.detail(id),
        });
      }
    }
  }, [channel.id, chat.loading, chat.messages, queryClient]);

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
    stoppedByUserRef.current = true;
    voice.stopEpochRef.current += 1;
    dock.onStreamEnd();
    void chat.stop();
  }, [voice.stopEpochRef, dock, chat]);

  const handleQueueDraft = useCallback((draft: ComposerDraft) => {
    const files = chatFilesOf(draft.attachments);
    const trimmed = draft.text.trim();
    if (!trimmed && files.length === 0) return;
    setQueuedMessages((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        text: trimmed,
        ...(files.length > 0 ? { files } : {}),
        mode: "queued",
      },
    ]);
  }, []);

  const handleSteerDraft = useCallback(
    (draft: ComposerDraft) => {
      const files = chatFilesOf(draft.attachments);
      const trimmed = draft.text.trim();
      if (!trimmed && files.length === 0) return;
      const id = crypto.randomUUID();
      setGoalCommandError(null);
      setQueuedMessages((prev) => [
        ...prev,
        {
          id,
          text: trimmed,
          ...(files.length > 0 ? { files } : {}),
          mode: "queued",
        },
      ]);
      if (!trimmed) return;
      void steerChatRun(channel.threadId, trimmed)
        .then((res) => {
          if (res.steered) {
            setQueuedMessages((prev) =>
              prev.map((item) =>
                item.id === id ? { ...item, mode: "steered" } : item,
              ),
            );
          }
        })
        .catch((err) => {
          setGoalCommandError(
            err instanceof Error ? err.message : "Couldn't steer this reply.",
          );
        });
    },
    [channel.threadId],
  );

  const handleSteerQueued = useCallback(
    async (id: string) => {
      const target = queuedMessagesRef.current.find((item) => item.id === id);
      if (!target || !target.text.trim()) return;
      setGoalCommandError(null);
      try {
        const res = await steerChatRun(channel.threadId, target.text);
        if (res.steered) {
          setQueuedMessages((prev) =>
            prev.map((item) =>
              item.id === id ? { ...item, mode: "steered" } : item,
            ),
          );
        }
      } catch (err) {
        setGoalCommandError(
          err instanceof Error ? err.message : "Couldn't steer this reply.",
        );
      }
    },
    [channel.threadId],
  );

  const handleRemoveQueued = useCallback((id: string) => {
    setQueuedMessages((prev) => prev.filter((item) => item.id !== id));
  }, []);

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

  const handleRetryMessage = useCallback(
    (assistantMessageId: string) => {
      if (!channel.active || chat.isStreaming) return;
      const idx = chat.messages.findIndex((m) => m.id === assistantMessageId);
      if (idx <= 0) return;
      for (let i = idx - 1; i >= 0; i -= 1) {
        const candidate = chat.messages[i];
        if (candidate?.role !== "user") continue;
        if (handedOffBy(candidate.id)) continue;
        const prompt = candidate.parts
          .map((p) => (p.type === "text" ? p.text.trim() : ""))
          .filter(Boolean)
          .join("\n");
        if (prompt) {
          void sendText(prompt).catch(() => undefined);
          return;
        }
      }
    },
    [channel.active, chat.isStreaming, chat.messages, sendText],
  );

  return (
    <ConversationProvider ask={askFromComponent} threadId={channel.threadId}>
      <div
        className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col"
        data-slot="channel-chat"
      >
        <VoiceCallWidget
          avatarDesign={botProfile?.avatarDesign}
          avatarSeed={botSeed}
          botId={runtimeAgentId}
          call={voice.call}
          name={botName}
          taskRunning={chat.isStreaming}
        />

        <MessageList
          activeRunId={chat.activeRun?.id}
          agentId={runtimeAgentId}
          botName={botName}
          botOf={findPeerBot}
          botSeed={botSeed}
          computerId={runtimeAgentId}
          error={chat.runError}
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
          noticeError={chat.noticeError}
          onDismissNoticeError={chat.clearNoticeError}
          onLogError={handleLogError}
          onOpenArtifact={onOpenArtifact}
          onRetry={channel.active ? handleRetry : undefined}
          onRetryMessage={channel.active ? handleRetryMessage : undefined}
          onSubmitToolOutput={chat.submitToolOutput}
          retrying={retrying || chat.isStreaming}
          workingExtra={
            <ChannelWorkRows
              botOf={(botId) =>
                agentProfiles?.find((profile) => profile.id === botId)
              }
              work={channel.work}
            />
          }
        />

        <div className="relative z-10 shrink-0 px-3 pt-1 pb-[max(0.75rem,calc(env(safe-area-inset-bottom,0px)*0.6))] [[data-keyboard-open]_&]:pb-2 md:px-6 md:pb-5">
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
                avatarDesign={botProfile?.avatarDesign}
                avatarSeed={botSeed}
                botId={runtimeAgentId}
                name={botName}
                step={
                  workingLabel
                    ? { status: "working", label: workingLabel }
                    : null
                }
              />
              {dock.subagents.length > 0 ? (
                <SubagentGroup
                  botAvatarDesign={botProfile?.avatarDesign}
                  botId={runtimeAgentId}
                  botSeed={botSeed}
                  inline
                  items={dock.subagents}
                />
              ) : null}
              <Composer
                autoFocus={
                  typeof window !== "undefined" &&
                  window.matchMedia("(pointer: fine)").matches
                }
                channelId={channel.id}
                className="relative w-full"
                compact
                disabled={!channel.active}
                dock={
                  <PromptDock
                    busy={chat.isStreaming}
                    error={goalCommandError ?? dock.dockError}
                    goal={dock.goal}
                    onGoalControl={dock.controlGoal}
                    onRemoveQueue={handleRemoveQueued}
                    onSteerQueue={handleSteerQueued}
                    queue={queuedMessages}
                    readOnly={!channel.active}
                    todos={dock.todos}
                  />
                }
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
                onQueue={channel.active ? handleQueueDraft : undefined}
                onSteer={channel.active ? handleSteerDraft : undefined}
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
