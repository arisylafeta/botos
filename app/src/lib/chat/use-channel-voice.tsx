import { useEffect, useMemo, useRef } from "react";
import { LiveVoiceTurns } from "@/components/channels/live-voice-turns";
import { loadVoiceArchive, voiceArchiveContext } from "@/lib/voice/archive";
import { visibleLiveTurns } from "@/lib/voice/live-turns";
import { useVoiceCall } from "@/lib/voice/use-voice-call";
import { type BotChatMessage, messagePlainText } from "./types";

function formatVoiceContext(messages: readonly BotChatMessage[]): string {
  return messages
    .slice(-16)
    .map((msg) => {
      const text = messagePlainText(msg).trim();
      if (!text) return "";
      const speaker = msg.role === "user" ? "User" : "Assistant";
      return `${speaker}: ${text}`;
    })
    .filter(Boolean)
    .join("\n\n");
}

function toVisibleComparableMessages(messages: readonly BotChatMessage[]) {
  return messages.slice(-12).map((msg) => ({
    id: msg.id,
    role: msg.role,
    content: messagePlainText(msg),
  }));
}

export type UseChannelVoiceOptions = {
  channelId: string;
  botId: string;
  botName: string;
  botSeed: string;
  disabled: boolean;
  messages: readonly BotChatMessage[];
  isStreaming: boolean;
  sendMessage: (text: string) => Promise<void>;
  refetchMessages: () => Promise<unknown>;
};

/**
 * Bridges `useVoiceCall` to the AI SDK `useChannelChat` store:
 * - Refetches `/api/chat/:threadId/messages` immediately whenever a live voice delegation
 *   emits `thread_persisted`, so mid-call gallery cards (`showTable`, `showBarChart`, etc.)
 *   appear inside the transcript right away.
 * - Filters live delegation bubbles once persisted messages arrive (`visibleLiveTurns`).
 */
export function useChannelVoice({
  channelId,
  botId,
  botName,
  botSeed,
  disabled,
  messages,
  isStreaming,
  sendMessage,
  refetchMessages,
}: UseChannelVoiceOptions) {
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const isStreamingRef = useRef(isStreaming);
  isStreamingRef.current = isStreaming;
  const sendRef = useRef(sendMessage);
  sendRef.current = sendMessage;
  const refetchRef = useRef(refetchMessages);
  refetchRef.current = refetchMessages;
  const stopEpochRef = useRef(0);

  const call = useVoiceCall({
    channelId,
    botId,
    disabled,
    context: async () =>
      [
        voiceArchiveContext(await loadVoiceArchive(channelId)).slice(-6000),
        formatVoiceContext(messagesRef.current).slice(-6000),
      ]
        .filter(Boolean)
        .join("\n\n"),
    anchorMessageId: () => messagesRef.current.at(-1)?.id ?? null,
    askAgent: async (request, signal) => {
      const started = stopEpochRef.current;
      if (signal.aborted) {
        throw new Error("Voice request aborted.");
      }
      if (isStreamingRef.current) {
        throw new Error("The assistant is still finishing the previous turn.");
      }
      await sendRef.current(request);
      if (started !== stopEpochRef.current) {
        throw new Error("The user stopped this task before it completed.");
      }
      const lastAssistant = [...messagesRef.current]
        .reverse()
        .find((m) => m.role === "assistant");
      return lastAssistant ? messagePlainText(lastAssistant) : "";
    },
  });

  const threadSyncVersion = call.state.threadSyncVersion ?? 0;
  const callConnected = call.state.phase === "connected";
  const syncedVersionRef = useRef(threadSyncVersion);

  useEffect(() => {
    if (threadSyncVersion === syncedVersionRef.current) return;
    syncedVersionRef.current = threadSyncVersion;
    if (callConnected) {
      void refetchRef.current();
    }
  }, [threadSyncVersion, callConnected]);

  const liveTurns = useMemo(
    () =>
      call.state.liveTurns
        ? visibleLiveTurns(
            call.state.liveTurns,
            toVisibleComparableMessages(messages) as never,
          )
        : [],
    [call.state.liveTurns, messages],
  );

  const liveVoiceTurns =
    liveTurns.length > 0 ? (
      <LiveVoiceTurns
        accentSeed={botSeed}
        botName={botName}
        turns={liveTurns}
      />
    ) : null;

  return {
    call,
    liveTurns,
    liveVoiceTurns,
    stopEpochRef,
  };
}
