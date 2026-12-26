import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useCallback, useState } from "react";
import * as transport from "@/lib/chat/transport";
import type { BotChatMessage } from "@/lib/chat/types";
import {
  isTransientStreamDisconnectError,
  useChannelChat,
} from "@/lib/chat/use-channel-chat";

type ChatStatus = "ready" | "submitted" | "streaming" | "error";

type HarnessDriver = {
  setStatus: (status: ChatStatus) => void;
  setMessages: (messages: BotChatMessage[]) => void;
  /** Simulates @ai-sdk/react firing onError BEFORE status commits to "error". */
  triggerStreamError: (err: Error, priorStatus?: ChatStatus) => void;
};

let driver: HarnessDriver | null = null;
const mockResumeStream = mock(async () => {});
const mockStopLocal = mock(async () => {});
const mockSendMessage = mock(async () => {});
const mockClearErrorSpy = mock(() => {});

mock.module("@ai-sdk/react", () => ({
  useChat: (opts: { onError?: (err: Error) => void }) => {
    const [messages, setMessagesState] = useState<BotChatMessage[]>([]);
    const [status, setStatus] = useState<ChatStatus>("ready");
    const [error, setError] = useState<Error | undefined>(undefined);

    const clearError = useCallback(() => {
      mockClearErrorSpy();
      setError(undefined);
      setStatus("ready");
    }, []);

    driver = {
      setStatus,
      setMessages: setMessagesState,
      triggerStreamError: (
        err: Error,
        priorStatus: ChatStatus = "streaming",
      ) => {
        setStatus(priorStatus);
        // Fire onError BEFORE status commits to "error", matching real @ai-sdk/react order
        opts.onError?.(err);
        setError(err);
        setStatus("error");
      },
    };

    return {
      messages,
      status,
      error,
      setMessages: setMessagesState,
      resumeStream: mockResumeStream,
      sendMessage: mockSendMessage,
      regenerate: mock(async () => {}),
      clearError,
      stop: mockStopLocal,
    };
  },
}));

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
  driver = null;
  mockResumeStream.mockClear();
  mockStopLocal.mockClear();
  mockSendMessage.mockClear();
  mockClearErrorSpy.mockClear();
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

function HookHarness({
  threadId,
  onState,
}: {
  threadId: string;
  onState: (state: ReturnType<typeof useChannelChat>) => void;
}) {
  const state = useChannelChat({ threadId });
  onState(state);
  return (
    <div
      data-error={state.runError ?? ""}
      data-msg-count={String(state.messages.length)}
      data-streaming={String(state.isStreaming)}
    />
  );
}

function renderHarness(threadId: string) {
  let latest: ReturnType<typeof useChannelChat> | null = null;
  const streamingTransitions: boolean[] = [];
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const handleState = (s: ReturnType<typeof useChannelChat>) => {
    latest = s;
    streamingTransitions.push(s.isStreaming);
  };
  const view = render(
    <QueryClientProvider client={qc}>
      <HookHarness onState={handleState} threadId={threadId} />
    </QueryClientProvider>,
  );
  return {
    view,
    rerenderThread: (nextThreadId: string) =>
      view.rerender(
        <QueryClientProvider client={qc}>
          <HookHarness onState={handleState} threadId={nextThreadId} />
        </QueryClientProvider>,
      ),
    getLatest: () => latest,
    streamingTransitions,
  };
}

describe("useChannelChat mobile background stream resume", () => {
  it("classifies only genuine browser/OS disconnects as transient (never server errors)", () => {
    expect(isTransientStreamDisconnectError(new TypeError("Load failed"))).toBe(
      true,
    );
    expect(
      isTransientStreamDisconnectError(new TypeError("Failed to fetch")),
    ).toBe(true);
    expect(
      isTransientStreamDisconnectError(
        new Error("The network connection was lost."),
      ),
    ).toBe(true);
    const abortErr = new Error("aborted");
    abortErr.name = "AbortError";
    expect(isTransientStreamDisconnectError(abortErr)).toBe(true);

    // Server / upstream provider errors must NOT be misclassified as browser socket drops
    expect(
      isTransientStreamDisconnectError(new Error("503 Service Unavailable")),
    ).toBe(false);
    expect(
      isTransientStreamDisconnectError(new Error("ECONNRESET from upstream")),
    ).toBe(false);
    expect(isTransientStreamDisconnectError(new Error("socket hang up"))).toBe(
      false,
    );
    expect(isTransientStreamDisconnectError(new Error("terminated"))).toBe(
      false,
    );
  });

  it("recovers from a visible mid-stream Load failed even when onError fires before status commits to error", async () => {
    let fetchCount = 0;
    const fetchSpy = spyOn(transport, "fetchChatMessages").mockImplementation(
      async () => {
        fetchCount++;
        if (fetchCount === 1) return { messages: [], activeRun: null };
        return {
          messages: [
            {
              id: "u1",
              threadId: "t-vis",
              runId: "run-1",
              seq: 1,
              role: "user",
              parts: [{ type: "text", text: "Deploy check" }],
              createdAt: "2026-12-26T15:00:00Z",
            },
          ],
          activeRun: { id: "run-1", status: "running" },
        };
      },
    );

    try {
      const { view } = renderHarness("t-vis");
      await waitFor(() => expect(fetchCount).toBe(1));

      act(() => {
        driver?.setStatus("streaming");
      });
      act(() => {
        driver?.triggerStreamError(new TypeError("Load failed"), "streaming");
      });

      await waitFor(() => {
        expect(fetchCount).toBe(2);
        expect(mockClearErrorSpy).toHaveBeenCalledTimes(1);
        expect(mockResumeStream).toHaveBeenCalledTimes(1);
        expect(
          view.container
            .querySelector("[data-error]")
            ?.getAttribute("data-error"),
        ).toBe("");
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("suppresses iOS Load failed while backgrounded, then resumes live stream on visibilitychange", async () => {
    let fetchCount = 0;
    const fetchSpy = spyOn(transport, "fetchChatMessages").mockImplementation(
      async () => {
        fetchCount++;
        if (fetchCount === 1) return { messages: [], activeRun: null };
        return {
          messages: [],
          activeRun: { id: "run-bg", status: "running" },
        };
      },
    );

    try {
      const { view } = renderHarness("t-ios");
      await waitFor(() => expect(fetchCount).toBe(1));

      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        driver?.triggerStreamError(new TypeError("Load failed"), "streaming");
      });

      expect(
        view.container
          .querySelector("[data-error]")
          ?.getAttribute("data-error"),
      ).toBe("");

      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });

      await waitFor(() => {
        expect(fetchCount).toBe(2);
        expect(mockClearErrorSpy).toHaveBeenCalledTimes(1);
        expect(mockResumeStream).toHaveBeenCalledTimes(1);
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("preserves unsent Turn 2 user message and runError when offline in a multi-turn chat", async () => {
    const turn1Messages = [
      {
        id: "u1",
        threadId: "t-multi",
        runId: "r1",
        seq: 1,
        role: "user" as const,
        parts: [{ type: "text" as const, text: "First question" }],
        createdAt: "2026-12-26T15:00:00Z",
      },
      {
        id: "a1",
        threadId: "t-multi",
        runId: "r1",
        seq: 2,
        role: "assistant" as const,
        parts: [{ type: "text" as const, text: "First answer" }],
        createdAt: "2026-12-26T15:00:05Z",
      },
    ];
    let fetchCount = 0;
    const fetchSpy = spyOn(transport, "fetchChatMessages").mockImplementation(
      async () => {
        fetchCount++;
        return { messages: turn1Messages, activeRun: null };
      },
    );

    try {
      const { view, getLatest } = renderHarness("t-multi");
      await waitFor(() => expect(fetchCount).toBe(1));

      // User locally sends Turn 2 (u2), which fails offline before reaching Postgres
      act(() => {
        driver?.setMessages([
          ...(getLatest()?.messages ?? []),
          {
            id: "u2-unsent",
            role: "user",
            parts: [{ type: "text", text: "Second question while offline" }],
          },
        ]);
      });
      act(() => {
        driver?.triggerStreamError(
          new TypeError("Failed to fetch"),
          "submitted",
        );
      });

      await waitFor(() => {
        expect(fetchCount).toBe(2);
        // Must NOT overwrite u2-unsent or clear the error
        expect(mockClearErrorSpy).toHaveBeenCalledTimes(0);
        expect(getLatest()?.messages.map((m) => m.id)).toContain("u2-unsent");
        expect(
          view.container
            .querySelector("[data-error]")
            ?.getAttribute("data-error"),
        ).toBe("Failed to fetch");
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("recovers cleanly when online fires during retry window without sticking recoveringStream true", async () => {
    let fetchCount = 0;
    const fetchSpy = spyOn(transport, "fetchChatMessages").mockImplementation(
      async () => {
        fetchCount++;
        if (fetchCount === 1) return { messages: [], activeRun: null };
        if (fetchCount === 2) throw new TypeError("Failed to fetch");
        return { messages: [], activeRun: { id: "r-rec", status: "running" } };
      },
    );

    try {
      const { view } = renderHarness("t-online");
      await waitFor(() => expect(fetchCount).toBe(1));

      act(() => {
        driver?.triggerStreamError(new TypeError("Load failed"), "streaming");
      });
      await waitFor(() => expect(fetchCount).toBe(2));

      // Online fires before the 800ms retry timer
      act(() => {
        window.dispatchEvent(new Event("online"));
      });

      await waitFor(() => {
        expect(fetchCount).toBe(3);
        expect(mockClearErrorSpy).toHaveBeenCalledTimes(1);
        expect(mockResumeStream).toHaveBeenCalledTimes(1);
        expect(
          view.container
            .querySelector("[data-error]")
            ?.getAttribute("data-error"),
        ).toBe("");
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("does not abort an outgoing submitted send on foreground refocus and does not toggle isStreaming on routine refocus", async () => {
    let fetchCount = 0;
    const fetchSpy = spyOn(transport, "fetchChatMessages").mockImplementation(
      async () => {
        fetchCount++;
        return { messages: [], activeRun: null };
      },
    );

    try {
      const { streamingTransitions } = renderHarness("t-refocus");
      await waitFor(() => expect(fetchCount).toBe(1));

      // Routine refocus (ready, no error): must NOT toggle isStreaming to true
      streamingTransitions.length = 0;
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await waitFor(() => expect(fetchCount).toBe(2));
      expect(streamingTransitions.every((v) => v === false)).toBe(true);

      // Foregrounding while status === "submitted" must NOT call stopLocal()
      act(() => {
        driver?.setStatus("submitted");
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(mockStopLocal).toHaveBeenCalledTimes(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("preserves non-transient server errors even when hidden, and cancels in-flight recovery on thread switch", async () => {
    let aborted = false;
    let fetchCount = 0;
    const fetchSpy = spyOn(transport, "fetchChatMessages").mockImplementation(
      async (_threadId, signal) => {
        fetchCount++;
        if (fetchCount === 1) return { messages: [], activeRun: null };
        if (fetchCount === 2) {
          return new Promise((_, reject) => {
            signal?.addEventListener("abort", () => {
              aborted = true;
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        return { messages: [], activeRun: null };
      },
    );

    try {
      const { view, rerenderThread } = renderHarness("t-cancel-1");
      await waitFor(() => expect(fetchCount).toBe(1));

      // Real server error while hidden must stay visible (never swallowed)
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        driver?.triggerStreamError(
          new Error("503 Service Unavailable"),
          "streaming",
        );
      });
      expect(
        view.container
          .querySelector("[data-error]")
          ?.getAttribute("data-error"),
      ).toBe("503 Service Unavailable");

      // Transient drop starts recovery fetch #2, then switching thread aborts it cleanly
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      act(() => {
        driver?.triggerStreamError(new TypeError("Load failed"), "streaming");
      });
      await waitFor(() => expect(fetchCount).toBe(2));

      rerenderThread("t-cancel-2");
      await waitFor(() => {
        expect(aborted).toBe(true);
        expect(fetchCount).toBe(3);
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("preserves unsent u2 when an older waiting_input run exists, skips foreground_sync on non-transient error, and ignores wake bursts while fetching", async () => {
    let fetchCount = 0;
    let resolveSlowFetch:
      | ((val: {
          messages: never[];
          activeRun: { id: string; status: "running" };
        }) => void)
      | null = null;
    const fetchSpy = spyOn(transport, "fetchChatMessages").mockImplementation(
      async (tid) => {
        fetchCount++;
        if (tid === "t-wait") {
          return {
            messages: [
              {
                id: "u1",
                threadId: "t-wait",
                runId: "r-wait",
                seq: 1,
                role: "user",
                parts: [{ type: "text", text: "Old turn" }],
                createdAt: "2026-12-26T15:00:00Z",
              },
            ],
            activeRun: { id: "r-wait", status: "waiting_input" },
          };
        }
        if (tid === "t-burst" && fetchCount === 5) {
          return new Promise((resolve) => {
            resolveSlowFetch = resolve;
          });
        }
        return { messages: [], activeRun: null };
      },
    );

    try {
      // 1. Unsent u2 while older waiting_input run exists -> must NOT wipe u2 or clear error
      const waitHarness = renderHarness("t-wait");
      await waitFor(() => expect(fetchCount).toBe(1));

      act(() => {
        driver?.setMessages([
          ...(waitHarness.getLatest()?.messages ?? []),
          {
            id: "u2-offline",
            role: "user",
            parts: [{ type: "text", text: "Offline follow-up" }],
          },
        ]);
      });
      act(() => {
        driver?.triggerStreamError(
          new TypeError("Failed to fetch"),
          "submitted",
        );
      });
      await waitFor(() => {
        expect(fetchCount).toBe(2);
        expect(mockClearErrorSpy).toHaveBeenCalledTimes(0);
        expect(waitHarness.getLatest()?.messages.map((m) => m.id)).toContain(
          "u2-offline",
        );
      });

      // 2. Non-transient error + tab refocus must NOT run foreground_sync or wipe u2-offline
      act(() => {
        driver?.triggerStreamError(new Error("502 Bad Gateway"), "submitted");
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(fetchCount).toBe(2);
      expect(waitHarness.getLatest()?.messages.map((m) => m.id)).toContain(
        "u2-offline",
      );
      waitHarness.view.unmount();

      // 3. Wake burst (visibilitychange + online) while recovery fetch is already in-flight must NOT start duplicate fetches
      const burstHarness = renderHarness("t-burst");
      await waitFor(() => expect(fetchCount).toBe(3));
      // One extra fetch for initial settle if needed; drive slow fetch on next recovery
      fetchCount = 4;
      act(() => {
        driver?.triggerStreamError(new TypeError("Load failed"), "streaming");
      });
      await waitFor(() => expect(fetchCount).toBe(5));

      act(() => {
        window.dispatchEvent(new Event("online"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      // Still only 1 in-flight recovery fetch (fetchCount remains 5)
      expect(fetchCount).toBe(5);

      resolveSlowFetch?.({
        messages: [],
        activeRun: { id: "r-burst", status: "running" },
      });
      await waitFor(() => {
        expect(mockClearErrorSpy).toHaveBeenCalledTimes(1);
        expect(mockResumeStream).toHaveBeenCalledTimes(1);
      });
      burstHarness.view.unmount();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
