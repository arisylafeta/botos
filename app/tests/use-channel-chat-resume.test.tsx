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
import * as transport from "@/lib/chat/transport";
import {
  isTransientStreamDisconnectError,
  useChannelChat,
} from "@/lib/chat/use-channel-chat";

let latestUseChatOpts: {
  onError?: (err: Error) => void;
} = {};
let mockChatState = {
  messages: [] as unknown[],
  status: "ready" as "ready" | "submitted" | "streaming" | "error",
  error: undefined as Error | undefined,
};
const mockResumeStream = mock(async () => {});
const mockClearError = mock(() => {
  mockChatState.error = undefined;
  mockChatState.status = "ready";
});
const mockSetMessages = mock((next: unknown[]) => {
  mockChatState.messages = next;
});
const mockStopLocal = mock(async () => {});

mock.module("@ai-sdk/react", () => ({
  useChat: (opts: { onError?: (err: Error) => void }) => {
    latestUseChatOpts = opts;
    return {
      messages: mockChatState.messages,
      status: mockChatState.status,
      error: mockChatState.error,
      setMessages: mockSetMessages,
      resumeStream: mockResumeStream,
      sendMessage: mock(async () => {}),
      regenerate: mock(async () => {}),
      clearError: mockClearError,
      stop: mockStopLocal,
    };
  },
}));

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
  mockChatState = { messages: [], status: "ready", error: undefined };
  mockResumeStream.mockClear();
  mockClearError.mockClear();
  mockSetMessages.mockClear();
  mockStopLocal.mockClear();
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
      data-streaming={String(state.isStreaming)}
    />
  );
}

function renderHarness(threadId: string) {
  let latest: ReturnType<typeof useChannelChat> | null = null;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <HookHarness
        onState={(s) => {
          latest = s;
        }}
        threadId={threadId}
      />
    </QueryClientProvider>,
  );
  return { view, getLatest: () => latest };
}

describe("useChannelChat mobile background stream resume", () => {
  it("classifies iOS WebKit / browser stream drops as transient disconnects", () => {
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
    expect(
      isTransientStreamDisconnectError(new Error("503 Service Unavailable")),
    ).toBe(false);
  });

  it("suppresses iOS Load failed while backgrounded, then clears error and resumes live stream on visibilitychange", async () => {
    let fetchCount = 0;
    const fetchSpy = spyOn(transport, "fetchChatMessages").mockImplementation(
      async () => {
        fetchCount++;
        if (fetchCount === 1) {
          return { messages: [], activeRun: null };
        }
        return {
          messages: [
            {
              id: "m1",
              threadId: "t-ios",
              runId: "run-1",
              seq: 1,
              role: "user",
              parts: [{ type: "text", text: "Check server" }],
              createdAt: "2026-12-26T15:00:00Z",
            },
          ],
          activeRun: { id: "run-1", status: "running" },
        };
      },
    );

    try {
      const { view } = renderHarness("t-ios");
      await waitFor(() => expect(fetchCount).toBe(1));

      // Simulate iOS PWA backgrounding -> WebKit aborts stream with "Load failed"
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        const err = new TypeError("Load failed");
        mockChatState.status = "error";
        mockChatState.error = err;
        latestUseChatOpts.onError?.(err);
      });

      // Fake RunErrorCard must NOT flash while hidden/recovering
      expect(
        view.container
          .querySelector("[data-error]")
          ?.getAttribute("data-error"),
      ).toBe("");

      // User returns to the app -> visibilitychange visible triggers silent recovery + resumeStream
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });

      await waitFor(() => {
        expect(fetchCount).toBe(2);
        expect(mockClearError).toHaveBeenCalledTimes(1);
        expect(mockResumeStream).toHaveBeenCalledTimes(1);
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("clears transient Load failed error when the run already completed cleanly while backgrounded", async () => {
    let fetchCount = 0;
    const fetchSpy = spyOn(transport, "fetchChatMessages").mockImplementation(
      async () => {
        fetchCount++;
        if (fetchCount === 1) {
          return { messages: [], activeRun: null };
        }
        return {
          messages: [
            {
              id: "m1",
              threadId: "t-done",
              runId: "run-2",
              seq: 1,
              role: "user",
              parts: [{ type: "text", text: "Start antigravity" }],
              createdAt: "2026-12-26T15:00:00Z",
            },
            {
              id: "m2",
              threadId: "t-done",
              runId: "run-2",
              seq: 2,
              role: "assistant",
              parts: [{ type: "text", text: "It's up and signed in." }],
              createdAt: "2026-12-26T15:01:00Z",
            },
          ],
          activeRun: null,
        };
      },
    );

    try {
      renderHarness("t-done");
      await waitFor(() => expect(fetchCount).toBe(1));

      // Stream disconnects while visible with "Load failed" right as server finishes
      act(() => {
        const err = new TypeError("Load failed");
        mockChatState.status = "error";
        mockChatState.error = err;
        latestUseChatOpts.onError?.(err);
      });

      await waitFor(() => {
        expect(fetchCount).toBe(2);
        expect(mockClearError).toHaveBeenCalledTimes(1);
        expect(mockResumeStream).toHaveBeenCalledTimes(0);
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
