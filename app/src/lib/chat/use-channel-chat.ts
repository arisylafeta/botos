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
/** Retry delay when the device just woke up and Wi-Fi/cellular is still re-establishing. */
const RESUME_RETRY_DELAY_MS = 800;
/** Cap consecutive automatic reconnects so a failing `/stream` endpoint cannot loop forever. */
const MAX_RECONNECT_ATTEMPTS = 3;

const BROWSER_TYPE_ERROR_RE =
  /load failed|failed to fetch|networkerror|network error|bodystreambuffer was aborted/i;
const BROWSER_DISCONNECT_MESSAGE_RE =
  /load failed|network connection was lost|internet connection appears to be offline|bodystreambuffer was aborted/i;

/**
 * Returns true only for genuine browser/OS fetch-stream interruptions (such as iOS WebKit
 * suspending the PWA and aborting the active stream with `TypeError: Load failed`), never
 * for server-reported model or upstream provider failures.
 */
export function isTransientStreamDisconnectError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError") return true;
  if (error instanceof TypeError && BROWSER_TYPE_ERROR_RE.test(error.message)) {
    return true;
  }
  return BROWSER_DISCONNECT_MESSAGE_RE.test(error.message);
}

function lastLocalUserMessage(
  localMessages: readonly BotChatMessage[],
): BotChatMessage | undefined {
  for (let i = localMessages.length - 1; i >= 0; i -= 1) {
    if (localMessages[i]?.role === "user") {
      return localMessages[i];
    }
  }
  return undefined;
}

/**
 * Confirms that Postgres persisted the local user's latest turn AND a completed assistant reply
 * after it. Prevents an offline send failure in a multi-turn conversation from being mistaken for
 * a completed turn (which would overwrite the unsent user message and swallow 1-click Retry).
 */
function hasConfirmedNewCompletedReply(
  localMessages: readonly BotChatMessage[],
  serverMessages: readonly BotChatMessage[],
): boolean {
  const lastLocalUser = lastLocalUserMessage(localMessages);
  if (!lastLocalUser) return false;

  const serverUserIdx = serverMessages.findIndex(
    (msg) => msg.id === lastLocalUser.id,
  );
  if (serverUserIdx === -1) return false;

  return serverMessages.slice(serverUserIdx + 1).some((msg) => {
    if (msg.role !== "assistant" || msg.parts.length === 0) return false;
    return msg.parts.some(
      (part) =>
        (part.type === "text" && part.text.trim().length > 0) ||
        part.type.startsWith("tool-"),
    );
  });
}

type RecoveryController = {
  generation: number;
  phase: "idle" | "pending_visible" | "fetching" | "waiting_retry";
  abortController: AbortController | null;
  retryTimer: ReturnType<typeof setTimeout> | undefined;
  attempts: number;
  pendingOnError: boolean;
};

/**
 * Single hook powering `ChannelChat` over `/api/chat/:threadId*`:
 * - Loads persisted `channel_messages` + `activeRun` on mount / thread switch
 * - Resumes mid-flight runs automatically via `resumeStream()` when `activeRun.status === "running"`
 * - Silently recovers transient mobile PWA / WebKit stream drops on backgrounding & resume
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
  const mountedThreadRef = useRef<string | null>(threadId);
  mountedThreadRef.current = threadId;
  const wasHiddenRef = useRef(false);

  const recoveryRef = useRef<RecoveryController>({
    generation: 0,
    phase: "idle",
    abortController: null,
    retryTimer: undefined,
    attempts: 0,
    pendingOnError: false,
  });

  const cancelRecovery = useCallback((clearUi = true) => {
    const rec = recoveryRef.current;
    rec.generation += 1;
    rec.phase = "idle";
    rec.pendingOnError = false;
    if (rec.retryTimer !== undefined) {
      clearTimeout(rec.retryTimer);
      rec.retryTimer = undefined;
    }
    if (rec.abortController) {
      rec.abortController.abort();
      rec.abortController = null;
    }
    if (clearUi) {
      setRecoveringStream(false);
    }
  }, []);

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
  const recoverFromDisconnectRef = useRef<
    (options: { mode: "error_recovery" | "foreground_sync" }) => Promise<void>
  >(async () => {});

  const chat = useChat<BotChatMessage>({
    id: threadId,
    transport,
    onData: (part) => {
      recoveryRef.current.attempts = 0;
      if (part.type === "data-truncated") {
        void refetchRef.current();
      }
      onDataPartRef.current?.(part as { type: string; data?: unknown });
    },
    onError: (error) => {
      // Clear stale optimistic activeRun so Retry is never stuck disabled on error.
      setActiveRun(null);

      if (!isTransientStreamDisconnectError(error)) {
        cancelRecovery(true);
        return;
      }

      if (recoveryRef.current.attempts >= MAX_RECONNECT_ATTEMPTS) {
        cancelRecovery(true);
        return;
      }

      const isHidden =
        typeof document !== "undefined" &&
        document.visibilityState === "hidden";

      if (isHidden) {
        // Mobile OS (e.g. iOS PWA) suspends network sockets while backgrounded.
        // Suppress the synthetic disconnect error and reattach once the app returns to foreground.
        cancelRecovery(false);
        recoveryRef.current.phase = "pending_visible";
        setRecoveringStream(true);
        return;
      }

      // Note: @ai-sdk/react invokes onError synchronously before chat.status commits to "error",
      // so we trigger recovery immediately in error_recovery mode (bypassing active-status checks)
      // and also flag pendingOnError for the status effect.
      recoveryRef.current.pendingOnError = true;
      setRecoveringStream(true);
      void recoverFromDisconnectRef.current({ mode: "error_recovery" });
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
      recoveryRef.current.attempts = 0;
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

  const chatStatusRef = useRef(chat.status);
  chatStatusRef.current = chat.status;
  const chatErrorRef = useRef(chat.error);
  chatErrorRef.current = chat.error;
  const messagesRef = useRef(chat.messages);
  messagesRef.current = chat.messages;

  const safeResumeStream = useCallback(
    (targetThread: string) => {
      const gen = recoveryRef.current.generation;
      void resumeStream()
        .then(async () => {
          if (
            mountedThreadRef.current !== targetThread ||
            recoveryRef.current.generation !== gen
          ) {
            return;
          }
          // If `/stream` returned 204 because the run finished between GET /messages and
          // GET /stream, AI SDK resolves with status "ready" without firing onFinish/onError.
          // Pull the completed server state once so activeRun doesn't stay stuck "running".
          if (chatStatusRef.current === "ready") {
            try {
              const data = await fetchChatMessages(targetThread);
              if (
                mountedThreadRef.current !== targetThread ||
                recoveryRef.current.generation !== gen
              ) {
                return;
              }
              setMessages(data.messages.map(toBotChatMessage));
              setActiveRun(data.activeRun);
              setLoadError(null);
            } catch {
              if (mountedThreadRef.current === targetThread) {
                setActiveRun(null);
              }
            }
          }
        })
        .catch(() => {
          if (mountedThreadRef.current === targetThread) {
            setActiveRun(null);
          }
        });
    },
    [resumeStream, setMessages],
  );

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

  const recoverFromDisconnect = useCallback(
    async ({
      mode,
      retried = false,
    }: {
      mode: "error_recovery" | "foreground_sync";
      retried?: boolean;
    }) => {
      const targetThread = threadId;
      if (mountedThreadRef.current !== targetThread) return;

      // Never interfere with a brand-new outgoing send or overwrite an error state on routine refocus.
      if (
        mode === "foreground_sync" &&
        (chatStatusRef.current === "submitted" ||
          chatStatusRef.current === "error")
      ) {
        return;
      }

      if (mode === "error_recovery") {
        if (recoveryRef.current.attempts >= MAX_RECONNECT_ATTEMPTS) {
          cancelRecovery(true);
          return;
        }
      }

      // Cancel any superseded recovery timer/fetch before starting this generation.
      cancelRecovery(false);
      const rec = recoveryRef.current;
      const gen = rec.generation;
      const controller = new AbortController();
      rec.abortController = controller;
      rec.phase = "fetching";

      if (mode === "error_recovery") {
        if (!retried) {
          rec.attempts += 1;
        }
        setRecoveringStream(true);
      }

      try {
        const data = await fetchChatMessages(targetThread, controller.signal);
        if (
          mountedThreadRef.current !== targetThread ||
          rec.generation !== gen ||
          controller.signal.aborted
        ) {
          return;
        }

        const nextMessages = data.messages.map(toBotChatMessage);

        if (mode === "foreground_sync") {
          if (
            chatStatusRef.current === "submitted" ||
            chatStatusRef.current === "error"
          ) {
            return;
          }
          if (chatStatusRef.current === "streaming") {
            // Only intervene on a potentially frozen iOS socket if the server confirms the run
            // is no longer running AND has a completed reply for the current turn.
            if (
              data.activeRun?.status !== "running" &&
              hasConfirmedNewCompletedReply(messagesRef.current, nextMessages)
            ) {
              await stopLocal().catch(() => {});
              if (
                mountedThreadRef.current !== targetThread ||
                rec.generation !== gen
              ) {
                return;
              }
              setMessages(nextMessages);
              setActiveRun(data.activeRun);
              setLoadError(null);
            }
            return;
          }

          setMessages(nextMessages);
          setActiveRun(data.activeRun);
          setLoadError(null);
          if (data.activeRun?.status === "running") {
            safeResumeStream(targetThread);
          }
          return;
        }

        // mode === "error_recovery"
        const lastLocalUser = lastLocalUserMessage(messagesRef.current);
        const turnPersisted =
          !lastLocalUser ||
          nextMessages.some((msg) => msg.id === lastLocalUser.id);
        if (!turnPersisted) {
          // Local user message never reached Postgres (e.g. offline send while an older run was
          // waiting_input): keep local messages and surface the error so 1-click Retry stays intact.
          setActiveRun(data.activeRun);
          setRecoveringStream(false);
          rec.phase = "idle";
          return;
        }

        if (data.activeRun?.status === "running") {
          setMessages(nextMessages);
          setActiveRun(data.activeRun);
          setLoadError(null);
          clearChatError();
          setRecoveringStream(false);
          rec.phase = "idle";
          safeResumeStream(targetThread);
          return;
        }

        if (data.activeRun?.status === "waiting_input") {
          setMessages(nextMessages);
          setActiveRun(data.activeRun);
          setLoadError(null);
          clearChatError();
          setRecoveringStream(false);
          rec.phase = "idle";
          return;
        }

        if (hasConfirmedNewCompletedReply(messagesRef.current, nextMessages)) {
          setMessages(nextMessages);
          setActiveRun(data.activeRun);
          setLoadError(null);
          clearChatError();
          setRecoveringStream(false);
          rec.phase = "idle";
          return;
        }

        // Server does not have an active run or a new completed reply for this turn:
        // preserve local messages and surface the error so 1-click Retry stays intact.
        setActiveRun(data.activeRun);
        setRecoveringStream(false);
        rec.phase = "idle";
      } catch {
        if (
          mountedThreadRef.current !== targetThread ||
          rec.generation !== gen ||
          controller.signal.aborted
        ) {
          return;
        }
        const isVisible =
          typeof document === "undefined" ||
          document.visibilityState === "visible";

        if (mode === "error_recovery" && !retried && isVisible) {
          rec.phase = "waiting_retry";
          rec.retryTimer = setTimeout(() => {
            if (
              mountedThreadRef.current !== targetThread ||
              rec.generation !== gen
            ) {
              return;
            }
            rec.retryTimer = undefined;
            void recoverFromDisconnect({
              mode: "error_recovery",
              retried: true,
            });
          }, RESUME_RETRY_DELAY_MS);
          return;
        }

        rec.phase = "idle";
        if (mode === "error_recovery") {
          setRecoveringStream(false);
        }
      } finally {
        if (rec.abortController === controller) {
          rec.abortController = null;
        }
        if (rec.generation === gen && rec.phase === "fetching") {
          rec.phase = "idle";
          if (mode === "error_recovery") {
            setRecoveringStream(false);
          }
        }
      }
    },
    [
      cancelRecovery,
      clearChatError,
      safeResumeStream,
      setMessages,
      stopLocal,
      threadId,
    ],
  );

  recoverFromDisconnectRef.current = recoverFromDisconnect;

  // Catch any error_recovery flagged in onError if chat.status commits to "error" after an earlier abort.
  useEffect(() => {
    if (chat.status !== "error" || !recoveryRef.current.pendingOnError) return;
    recoveryRef.current.pendingOnError = false;
    if (recoveryRef.current.phase === "idle") {
      void recoverFromDisconnect({ mode: "error_recovery" });
    }
  }, [chat.status, recoverFromDisconnect]);

  useEffect(() => {
    const controller = new AbortController();
    mountedThreadRef.current = threadId;
    wasHiddenRef.current = false;
    recoveryRef.current.attempts = 0;
    cancelRecovery(true);
    setLoading(true);
    setLoadError(null);
    setActionError(null);
    setActiveRun(null);

    void (async () => {
      const current = await refetchMessages(controller.signal);
      if (controller.signal.aborted) return;
      setLoading(false);
      if (current?.status === "running") {
        safeResumeStream(threadId);
      }
    })();

    return () => {
      controller.abort();
      cancelRecovery(true);
      if (mountedThreadRef.current === threadId) {
        mountedThreadRef.current = null;
      }
    };
  }, [cancelRecovery, refetchMessages, safeResumeStream, threadId]);

  // Reattach to background runs or silently sync when returning from app background / bfcache / offline.
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") {
      return;
    }

    const handleResume = () => {
      const rec = recoveryRef.current;
      // Ignore duplicate iOS wake bursts (visibilitychange + pageshow + online) while a fetch is already in flight.
      if (rec.phase === "fetching") return;

      // Reset reconnect attempt cap on a genuine hidden -> visible foreground transition.
      if (wasHiddenRef.current) {
        rec.attempts = 0;
      }

      const needsErrorRecovery =
        rec.phase === "pending_visible" ||
        rec.phase === "waiting_retry" ||
        (chatErrorRef.current !== null &&
          isTransientStreamDisconnectError(chatErrorRef.current));

      if (needsErrorRecovery) {
        wasHiddenRef.current = false;
        void recoverFromDisconnect({ mode: "error_recovery" });
        return;
      }

      if (!wasHiddenRef.current) return;
      wasHiddenRef.current = false;
      void recoverFromDisconnect({ mode: "foreground_sync" });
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
      const rec = recoveryRef.current;
      if (rec.phase === "fetching") return;
      if (
        rec.phase === "pending_visible" ||
        rec.phase === "waiting_retry" ||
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
  }, [recoverFromDisconnect]);

  const send = useCallback(
    async (text: string, files?: readonly ChatFile[]) => {
      setActionError(null);
      recoveryRef.current.attempts = 0;
      cancelRecovery(true);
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
    [cancelRecovery, sendMessage],
  );

  const retry = useCallback(async () => {
    if (chat.messages.length === 0) return;
    recoveryRef.current.attempts = 0;
    cancelRecovery(true);
    clearChatError();

    const turn = turnOptionsRef.current?.() ?? {};
    await regenerate({
      body: {
        retry: true,
        ...(turn.modelOverride ? { modelOverride: turn.modelOverride } : {}),
        ...(turn.effort ? { effort: turn.effort } : {}),
      },
    });
  }, [cancelRecovery, clearChatError, chat.messages.length, regenerate]);

  const stop = useCallback(async () => {
    setActionError(null);
    recoveryRef.current.attempts = 0;
    cancelRecovery(true);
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
  }, [cancelRecovery, stopLocal, threadId, refetchMessages]);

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
      safeResumeStream(threadId);
      return { ok: true };
    },
    [threadId, refetchMessages, safeResumeStream],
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
          safeResumeStream(threadId);
        })();
      }, WAKEUP_COALESCE_MS);
    });

    return () => {
      disposed = true;
      if (wakeupTimer !== undefined) clearTimeout(wakeupTimer);
      unsubscribe();
    };
  }, [channelId, queryClient, safeResumeStream, threadId]);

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
      recoveryRef.current.attempts = 0;
      cancelRecovery(true);
      clearChatError();
    }, [cancelRecovery, clearChatError]),
    send,
    retry,
    stop,
    submitToolOutput,
    refetchMessages,
    setMessages,
  };
}
