import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  type VoiceCall,
  VoiceCallDetail,
} from "@/components/voice/voice-call-detail";
import { queryClient } from "@/query-client";
import { conversationPath } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

const NativeResponse = globalThis.Response;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function makeCall(overrides: Partial<VoiceCall> = {}): VoiceCall {
  return {
    id: "voice-1",
    channelId: "channel-1",
    anchorMessageId: "msg-42",
    startedAt: "2026-12-20T10:00:00.000Z",
    endedAt: "2026-12-20T10:01:25.000Z",
    durationSeconds: 85,
    transcript: [
      { id: "t1", role: "user", text: "Let's review the launch checklist." },
      {
        id: "t2",
        role: "assistant",
        text: "All four release gates are green.",
      },
      { id: "t3", role: "user", text: "Great, ship it this afternoon." },
      { id: "t4", role: "assistant", text: "Scheduled for 2pm." },
    ],
    summary: "Reviewed the launch checklist and approved a 2pm release.",
    summaryStatus: "ready",
    botId: "bot-1",
    botName: "Ada",
    botAvatarSeed: null,
    channelTitle: "Release",
    ...overrides,
  };
}

function renderDetail(call: VoiceCall, query = "") {
  const localClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={localClient}>
          <VoiceCallDetail call={call} query={query} />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

test("renders summary, transcript, and Open chat link without dead anchor hash", async () => {
  const view = renderDetail(makeCall());

  await waitFor(() => {
    expect(
      view.getByText(
        "Reviewed the launch checklist and approved a 2pm release.",
      ),
    ).toBeTruthy();
  });

  expect(view.getByText("01:25")).toBeTruthy();
  expect(view.getByText("All four release gates are green.")).toBeTruthy();

  const openChat = view.getByRole("link", { name: /Open chat/i });
  expect(openChat.getAttribute("href")).toBe("/channel/channel-1");
});

test("shows Retry summary on failed status and retries without polluting uncached channel history", async () => {
  const call = makeCall({
    summary: null,
    summaryStatus: "failed",
  });
  const postedUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (
      init?.method === "POST" &&
      url.endsWith(conversationPath("channel-1", "/voice-sessions"))
    ) {
      postedUrls.push(url);
      return NativeResponse.json({
        session: {
          id: call.id,
          conversationId: call.channelId,
          anchorMessageId: call.anchorMessageId,
          startedAt: call.startedAt,
          endedAt: call.endedAt,
          durationSeconds: call.durationSeconds,
          transcript: call.transcript,
          summary: "Generated summary after retry.",
          summaryStatus: "ready",
        },
      });
    }
    return new NativeResponse("Not found", { status: 404 });
  }) as typeof fetch;

  const view = renderDetail(call);
  const retryButton = await view.findByRole("button", {
    name: /Retry summary/i,
  });
  expect(view.getByText("Summary failed")).toBeTruthy();

  fireEvent.click(retryButton);

  await waitFor(() => {
    expect(postedUrls).toHaveLength(1);
  });

  // Uncached channel history must not be populated with a partial 1-element list.
  expect(queryClient.getQueryData(["voice-sessions", "channel-1"])).toBe(
    undefined,
  );
});

test("TurnCadenceScrubber uses roving tabIndex with ArrowLeft, ArrowRight, Home, and End navigation", async () => {
  const view = renderDetail(makeCall());

  const scrubber = await view.findByRole("toolbar", {
    name: "Turn cadence waveform scrubber",
  });
  expect(scrubber.className).toContain("min-w-0");
  expect(scrubber.className).toContain("overflow-x-auto");

  const bars = Array.from(scrubber.querySelectorAll("button"));
  expect(bars).toHaveLength(4);
  expect(bars.map((b) => b.tabIndex)).toEqual([0, -1, -1, -1]);

  bars[0]?.focus();
  expect(document.activeElement).toBe(bars[0]);

  fireEvent.keyDown(bars[0] as HTMLElement, { key: "ArrowRight" });
  expect(document.activeElement).toBe(bars[1]);
  expect(bars.map((b) => b.tabIndex)).toEqual([-1, 0, -1, -1]);

  fireEvent.keyDown(bars[1] as HTMLElement, { key: "End" });
  expect(document.activeElement).toBe(bars[3]);
  expect(bars.map((b) => b.tabIndex)).toEqual([-1, -1, -1, 0]);

  fireEvent.keyDown(bars[3] as HTMLElement, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(bars[2]);
  expect(bars.map((b) => b.tabIndex)).toEqual([-1, -1, 0, -1]);

  fireEvent.keyDown(bars[2] as HTMLElement, { key: "Home" });
  expect(document.activeElement).toBe(bars[0]);
  expect(bars.map((b) => b.tabIndex)).toEqual([0, -1, -1, -1]);
});
