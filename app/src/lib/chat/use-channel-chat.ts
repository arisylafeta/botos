import { useChat } from "@ai-sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { botDockKeys } from "@/lib/bot-dock/use-bot-dock";
import { subscribeChannelActivity } from "@/lib/channels/use-channel-events";
import type { Attachment } from "./attachment-types";
import {
  createBotChatTransport,
  fetchChatMessages,
  postToolOutput,
  stopChatRun,
} from "./transport";
import {
  type ActiveRunInfo,
  type BotChatMessage,
  type SubmitToolOutputPayload,
  type SubmitToolOutputResult,
  toBotChatMessage,
} from "./types";

/** A file riding a user message, as `send` takes it and the transcript's `file` part stores it. */
export type ChatFile = { url: string; mediaType: string; filename?: string };

/**
 * The files a composer draft carries, as `send` takes them.
 *
 * Only attachments the server already holds (`source.type === "url"`): their `value` is the stored
 * `/api/attachments/<id>` form, which is what a sent message keeps and what the server resolves.
 * It is NOT run through `attachmentAddress` here; `SentFileCard` does that when it draws the file.
 * A held (`data`) attachment never reaches this from a composer that has a `channelId`.
 */
export function chatFilesOf(
  attachments: readonly Attachment[] | undefined,
): ChatFile[] {
  const files: ChatFile[] = [];
  for (const attachment of attachments ?? []) {
    if (attachment.source.type !== "url") continue;
    const metadata = attachment.metadata as { filename?: unknown } | undefined;
    const filename =
      attachment.filename ??
      (typeof metadata?.filename === "string" ? metadata.filename : undefined);
    files.push({
      url: attachment.source.value,
      mediaType: attachment.source.mimeType ?? "application/octet-stream",
      ...(filename ? { filename } : {}),
    });
  }
  return files;
}

export type UseChannelChatOptions = {
  threadId: string;
  /** Optional channel id used to subscribe to live `CHANNEL_ACTIVITY_TOPIC` wakeups. */
  channelId?: string;
  /** Optional active Bot id so post-turn and channel-activity goal updates immediately refresh the Bot Dock. */
  botId?: string;
  getTurnOptions?: () => { modelOverride?: string; effort?: string };
  onFinish?: (lastAssistantText?: string) => void;
  /** Receives transient `data-*` AG-UI custom event chunks (`data-subagent.*`, `data-todos.updated`, `data-goal.updated`). */
  onDataPart?: (part: { type: string; data?: unknown }) => void;
};

/** Coalesce rapid `CHANNEL_ACTIVITY_TOPIC` bursts so idle tabs don't thrash `refetchMessages()`. */
const WAKEUP_COALESCE_MS = 120;
/** Brief retry delay when the device just woke up and Wi-Fi/cellular is still re-establishing. */
const RESUME_RETRY_DELAY_MS = 800;

const TRANSIENT_STREAM_ERROR_RE =
  /load failed|failed to fetch|networkerror|network error|network connection was lost|internet connection appears to be offline|bodystreambuffer was aborted|err_network|econnreset|socket hang up|unexpected eof|terminated/i;

/**
 * Returns true when an error thrown by the AI SDK chat stream matches a transient browser/OS
 * network drop (such as iOS WebKit suspending the PWA and aborting the active fetch body with
 * `TypeError: Load failed`) rather than a server-reported model failure.
 */
export function isTransientStreamDisconnectError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof Error) {
    if (error.name === "AbortError") return true;
    return TRANSIENT_STREAM_ERROR_RE.test(error.message);
  }
  if (typeof error === "string") {
    return TRANSIENT_STREAM_ERROR_RE.test(error);
  }
  return false;
}

/**
 * Single hook powering `ChannelChat` over `/api/chat/:threadId*`:
 * - Loads persisted `channel_messages` + `activeRun` on mount / thread switch
 * - Resumes mid-flight runs automatically via `resumeStream()` when `activeRun.status === "running"`
 * - Wakes up idle tabs on `CHANNEL_ACTIVITY_TOPIC` (handoffs/relays) without thrashing active streams
 * - Sends user messages through AI SDK `useChat` + `DefaultChatTransport` (`tryClient`)
 * - Submits reload-safe human-wait / decision outputs (`askApproval`, `askChoice`, `askForm`,
 *   `computer_request_*`) via one-shot Postgres CAS and resumes streaming
 * - Exposes `refetchMessages()` for voice `thread_persisted` mid-call sync.
 */
export function useChannelChat({
  threadId,
  channelId,
  botId,
  getTurnOptions,
  onFinish,
  onDataPart,
}: UseChannelChatOptions) {
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeRun, setActiveRun] = useState<ActiveRunInfo | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [recoveringStream, setRecoveringStream] = useState(false);
  const botIdRef = useRef(botId);
  botIdRef.current = botId;
  const turnOptionsRef = useRef(getTurnOptions);
  turnOptionsRef.current = getTurnOptions;
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  const onDataPartRef = useRef(onDataPart);
  onDataPartRef.current = onDataPart;
  const mountedThreadRef = useRef(threadId);
  mountedThreadRef.current = threadId;
  const recoveringRef = useRef(false);
  const pendingVisibilityRecoverRef = useRef(false);
  const wasHiddenRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const recoverFromDisconnectRef = useRef<
    (options?: { allowCompletedClear?: boolean }) => Promise<void>
  >(async () => {});

  const transport = useMemo(
    () =>
      createBotChatTransport(threadId, {
        getTurnOptions: () => turnOptionsRef.current?.() ?? {},
      }),
    [threadId],
  );

  const refetchRef = useRef<() => Promise<ActiveRunInfo | null>>(
    async () => null,
  );

  const chat = useChat<BotChatMessage>({
    id: threadId,
    transport,
    onData: (part) => {
      if (part.type === "data-truncated") {
        void refetchRef.current();
      }
      onDataPartRef.current?.(part as { type: string; data?: unknown });
    },
    onError: (error) => {
      const isHidden =
        typeof document !== "undefined" &&
        document.visibilityState === "hidden";
      if (!isHidden && !isTransientStreamDisconnectError(error)) {
        return;
      }
      if (isHidden) {
        // Mobile OS (e.g. iOS PWA) suspends network sockets on backgrounding.
        // Suppress the synthetic disconnect error and reattach as soon as the app resumes.
        pendingVisibilityRecoverRef.current = true;
        setRecoveringStream(true);
        return;
      }
      void recoverFromDisconnectRef.current({ allowCompletedClear: true });
    },
    onFinish: ({ message, isError }) => {
      if (botIdRef.current) {
        void queryClient.invalidateQueries({
          queryKey: botDockKeys.bot(botIdRef.current),
        });
      }
      // Never overwrite optimistic local messages with server history on error:
      // if the request failed before Postgres persisted the user message,
      // keeping the local user message allows 1-click Retry to resend it cleanly.
      if (isError) return;
      void refetchRef.current();
      const text = message.parts
        .map((part) => (part.type === "text" ? part.text : ""))
        .filter(Boolean)
        .join("\n")
        .trim();
      onFinishRef.current?.(text || undefined);
    },
  });

  const {
    setMessages,
    resumeStream,
    sendMessage,
    regenerate,
    clearError: clearChatError,
    stop: stopLocal,
  } = chat;

  const refetchMessages = useCallback(
    async (signal?: AbortSignal): Promise<ActiveRunInfo | null> => {
      const targetThread = threadId;
      try {
        const data = await fetchChatMessages(targetThread, signal);
        if (mountedThreadRef.current !== targetThread || signal?.aborted) {
          return null;
        }
        setMessages(data.messages.map(toBotChatMessage));
        setActiveRun(data.activeRun);
        setLoadError(null);
        return data.activeRun;
      } catch (error) {
        if (signal?.aborted || mountedThreadRef.current !== targetThread) {
          return null;
        }
        setLoadError(
          error instanceof Error
            ? error.message
            : "Couldn't load this conversation.",
        );
        return null;
      }
    },
    [threadId, setMessages],
  );

  refetchRef.current = () => refetchMessages();

  const chatStatusRef = useRef(chat.status);
  chatStatusRef.current = chat.status;
  const chatErrorRef = useRef(chat.error);
  chatErrorRef.current = chat.error;
  const messagesCountRef = useRef(chat.messages.length);
  messagesCountRef.current = chat.messages.length;

  const recoverFromDisconnect = useCallback(
    async (
      options: { allowCompletedClear?: boolean; retried?: boolean } = {},
    ) => {
      const targetThread = threadId;
      if (recoveringRef.current) return;
      if (
        chatStatusRef.current === "submitted" ||
        chatStatusRef.current === "streaming"
      ) {
        return;
      }
      recoveringRef.current = true;
      setRecoveringStream(true);
      try {
        const data = await fetchChatMessages(targetThread);
        if (mountedThreadRef.current !== targetThread) return;

        const nextMessages = data.messages.map(toBotChatMessage);
        const lastMessage = nextMessages.at(-1);
        const serverHasCompletedReply =
          data.activeRun?.status !== "failed" &&
          (lastMessage?.role === "assistant" ||
            nextMessages.length > messagesCountRef.current);

        if (data.activeRun?.status === "running") {
          setMessages(nextMessages);
          setActiveRun(data.activeRun);
          setLoadError(null);
          clearChatError();
          void resumeStream();
          return;
        }

        if (data.activeRun?.status === "waiting_input") {
          setMessages(nextMessages);
          setActiveRun(data.activeRun);
          setLoadError(null);
          clearChatError();
          return;
        }

        if (options.allowCompletedClear && serverHasCompletedReply) {
          setMessages(nextMessages);
          setActiveRun(data.activeRun);
          setLoadError(null);
          clearChatError();
          return;
        }

        // If there's no error to preserve (routine foreground sync), refresh messages cleanly.
        if (!chatErrorRef.current) {
          setMessages(nextMessages);
          setActiveRun(data.activeRun);
          setLoadError(null);
        }
      } catch {
        if (mountedThreadRef.current !== targetThread) return;
        const isVisible =
          typeof document === "undefined" ||
          document.visibilityState === "visible";
        if (!options.retried && isVisible) {
          if (retryTimerRef.current !== undefined) {
            clearTimeout(retryTimerRef.current);
          }
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = undefined;
            void recoverFromDisconnect({
              allowCompletedClear: options.allowCompletedClear,
              retried: true,
            });
          }, RESUME_RETRY_DELAY_MS);
          return;
        }
      } finally {
        recoveringRef.current = false;
        if (
          mountedThreadRef.current === targetThread &&
          retryTimerRef.current === undefined
        ) {
          setRecoveringStream(false);
        }
      }
    },
    [clearChatError, resumeStream, setMessages, threadId],
  );

  recoverFromDisconnectRef.current = recoverFromDisconnect;

  useEffect(() => {
    const controller = new AbortController();
    pendingVisibilityRecoverRef.current = false;
    wasHiddenRef.current = false;
    if (retryTimerRef.current !== undefined) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = undefined;
    }
    setRecoveringStream(false);
    setLoading(true);
    setLoadError(null);
    setActionError(null);
    setActiveRun(null);

    void (async () => {
      const current = await refetchMessages(controller.signal);
      if (controller.signal.aborted) return;
      setLoading(false);
      if (current?.status === "running") {
        void resumeStream();
      }
    })();

    return () => {
      controller.abort();
      if (retryTimerRef.current !== undefined) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = undefined;
      }
    };
  }, [refetchMessages, resumeStream]);

  // Reattach to background runs or pull completed turns when returning from app background / bfcache / offline.
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") {
      return;
    }

    const handleResume = () => {
      const needsErrorRecovery =
        pendingVisibilityRecoverRef.current ||
        (chatErrorRef.current !== null &&
          isTransientStreamDisconnectError(chatErrorRef.current));
      pendingVisibilityRecoverRef.current = false;

      if (needsErrorRecovery) {
        void recoverFromDisconnect({ allowCompletedClear: true });
        return;
      }

      if (!wasHiddenRef.current) return;
      wasHiddenRef.current = false;

      if (
        chatStatusRef.current === "submitted" ||
        chatStatusRef.current === "streaming"
      ) {
        // Check whether the run already finished while iOS suspended the socket without firing onError.
        void (async () => {
          const targetThread = threadId;
          try {
            const data = await fetchChatMessages(targetThread);
            if (mountedThreadRef.current !== targetThread) return;
            if (data.activeRun?.status !== "running") {
              await stopLocal().catch(() => {});
              setMessages(data.messages.map(toBotChatMessage));
              setActiveRun(data.activeRun);
              setLoadError(null);
            }
          } catch {
            // Keep existing stream if the check fails.
          }
        })();
        return;
      }

      void recoverFromDisconnect({ allowCompletedClear: false });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        wasHiddenRef.current = true;
        return;
      }
      if (document.visibilityState === "visible") {
        handleResume();
      }
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        wasHiddenRef.current = true;
        handleResume();
      }
    };

    const handleOnline = () => {
      if (
        pendingVisibilityRecoverRef.current ||
        (chatErrorRef.current !== null &&
          isTransientStreamDisconnectError(chatErrorRef.current))
      ) {
        handleResume();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener("online", handleOnline);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener("online", handleOnline);
    };
  }, [recoverFromDisconnect, setMessages, stopLocal, threadId]);

  const send = useCallback(
    async (text: string, files?: readonly ChatFile[]) => {
      setActionError(null);
      pendingVisibilityRecoverRef.current = false;
      setRecoveringStream(false);
      const trimmed = text.trim();
      const fileParts = (files ?? []).map((file) => ({
        type: "file" as const,
        url: file.url,
        mediaType: file.mediaType,
        ...(file.filename ? { filename: file.filename } : {}),
      }));
      if (!trimmed && fileParts.length === 0) return;

      const parts: BotChatMessage["parts"] = [
        ...fileParts,
        ...(trimmed ? [{ type: "text" as const, text: trimmed }] : []),
      ];
      const turn = turnOptionsRef.current?.() ?? {};
      await sendMessage(
        { parts },
        {
          body: {
            ...(turn.modelOverride
              ? { modelOverride: turn.modelOverride }
              : {}),
            ...(turn.effort ? { effort: turn.effort } : {}),
          },
        },
      );
    },
    [sendMessage],
  );

  const retry = useCallback(async () => {
    if (chat.messages.length === 0) return;
    pendingVisibilityRecoverRef.current = false;
    setRecoveringStream(false);
    clearChatError();

    const turn = turnOptionsRef.current?.() ?? {};
    await regenerate({
      body: {
        retry: true,
        ...(turn.modelOverride ? { modelOverride: turn.modelOverride } : {}),
        ...(turn.effort ? { effort: turn.effort } : {}),
      },
    });
  }, [clearChatError, chat.messages.length, regenerate]);

  const stop = useCallback(async () => {
    setActionError(null);
    pendingVisibilityRecoverRef.current = false;
    setRecoveringStream(false);
    try {
      await stopLocal();
    } catch {
      // Always follow through to server-side CAS stop below.
    }
    try {
      await stopChatRun(threadId);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Couldn't stop this reply.",
      );
    } finally {
      await refetchMessages();
    }
  }, [stopLocal, threadId, refetchMessages]);

  const submitToolOutput = useCallback(
    async (
      payload: SubmitToolOutputPayload,
    ): Promise<SubmitToolOutputResult> => {
      setActionError(null);
      const turn = turnOptionsRef.current?.() ?? {};
      let response: Response;
      try {
        response = await postToolOutput(threadId, payload, turn);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Couldn't send your answer.";
        setActionError(message);
        return { ok: false, status: 0, error: message };
      }

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: unknown;
        } | null;
        const message =
          typeof body?.error === "string"
            ? body.error
            : "This request could not be completed.";
        setActionError(message);
        if (response.status === 409) {
          void refetchMessages();
        }
        return { ok: false, status: response.status, error: message };
      }

      // Close the POST response body cleanly after the server launches the continuation run
      // decoupled from HTTP, then refresh local messages and tail the live SSE stream via useChat.
      void response.body?.cancel().catch(() => {});
      await refetchMessages();
      void resumeStream();
      return { ok: true };
    },
    [threadId, refetchMessages, resumeStream],
  );

  const isStreaming =
    chat.status === "submitted" ||
    chat.status === "streaming" ||
    activeRun?.status === "running" ||
    recoveringStream;

  const isStreamingRef = useRef(isStreaming);
  isStreamingRef.current = isStreaming;

  useEffect(() => {
    if (!channelId) return;
    let wakeupTimer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const unsubscribe = subscribeChannelActivity(channelId, () => {
      if (botIdRef.current) {
        void queryClient.invalidateQueries({
          queryKey: botDockKeys.bot(botIdRef.current),
        });
      }
      // Never thrash an active stream with refetches or duplicate resumeStream calls.
      if (isStreamingRef.current) return;
      if (wakeupTimer !== undefined) return;
      wakeupTimer = setTimeout(() => {
        wakeupTimer = undefined;
        if (disposed || isStreamingRef.current) return;
        void (async () => {
          const active = await refetchRef.current();
          if (
            disposed ||
            isStreamingRef.current ||
            active?.status !== "running"
          ) {
            return;
          }
          void resumeStream();
        })();
      }, WAKEUP_COALESCE_MS);
    });

    return () => {
      disposed = true;
      if (wakeupTimer !== undefined) clearTimeout(wakeupTimer);
      unsubscribe();
    };
  }, [channelId, queryClient, resumeStream]);

  const runError = recoveringStream ? null : (chat.error?.message ?? null);
  const noticeError = actionError ?? loadError ?? null;
  const errorMessage = noticeError ?? runError;
  const clearNoticeError = useCallback(() => {
    setActionError(null);
    setLoadError(null);
  }, []);

  return {
    messages: chat.messages,
    status: chat.status,
    isStreaming,
    loading,
    activeRun,
    /** Turn execution error from the AI SDK chat stream (eligible for `<RunErrorCard>` + Retry). */
    runError,
    /** Non-run UI/transport notice (stop failure, approval/tool conflict, history load error). */
    noticeError,
    error: errorMessage,
    clearNoticeError,
    clearError: useCallback(() => {
      setActionError(null);
      setLoadError(null);
      pendingVisibilityRecoverRef.current = false;
      setRecoveringStream(false);
      clearChatError();
    }, [clearChatError]),
    send,
    retry,
    stop,
    submitToolOutput,
    refetchMessages,
    setMessages,
  };
}
