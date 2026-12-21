import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { LiveVoiceConfig } from "../src/lib/voice/live";
import { LiveVoiceWidgetSession } from "../src/lib/voice/live-session";
import { useVoiceCall } from "../src/lib/voice/use-voice-call";
import { queryClient } from "../src/query-client";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
  mock.restore();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function hookOptions(botId?: string) {
  return {
    channelId: "channel-1",
    botId,
    disabled: false,
    askAgent: async () => "legacy",
    context: () => "",
    anchorMessageId: () => null,
  };
}

function spyFetch(handler: (url: string) => Promise<Response>): {
  urls: string[];
} {
  const urls: string[] = [];
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (input: RequestInfo | URL) => {
        const url = String(input);
        urls.push(url);
        return handler(url);
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  return { urls };
}

test("stays inert and never falls back to legacy voice while live config is loading", async () => {
  const { urls } = spyFetch(() => new Promise<Response>(() => {}));

  const { result } = renderHook(() => useVoiceCall(hookOptions("bot-1")));

  expect(result.current.available).toBe(false);
  expect(result.current.active).toBe(false);
  expect(result.current.state.phase).toBe("idle");
  expect(result.current.session).not.toBeInstanceOf(LiveVoiceWidgetSession);

  await act(async () => {
    await result.current.session.start();
    result.current.open();
  });

  expect(result.current.state.phase).toBe("idle");
  expect(result.current.active).toBe(false);
  expect(urls.some((url) => url.includes("/voice/config"))).toBe(false);
  expect(urls.some((url) => url.includes("/voice/session"))).toBe(false);
});

test("stays inert when live config fails or is disabled", async () => {
  const { urls } = spyFetch(async (url) => {
    if (url.includes("/api/voice/live/config")) {
      return new Response("Unavailable", { status: 503 });
    }
    return new Response("Not found", { status: 404 });
  });

  const { result } = renderHook(() => useVoiceCall(hookOptions("bot-1")));

  await act(async () => {
    await result.current.session.start();
  });

  expect(result.current.available).toBe(false);
  expect(result.current.state.phase).toBe("idle");
  expect(urls.some((url) => url.includes("/voice/config"))).toBe(false);
  expect(urls.some((url) => url.includes("/voice/session"))).toBe(false);
});

test("stays inert when live config is enabled without a botId", async () => {
  const { urls } = spyFetch(async (url) => {
    if (url.includes("/api/voice/live/config")) {
      return Response.json({ enabled: true, model: "gpt-live-1.2" });
    }
    return new Response("Not found", { status: 404 });
  });

  const { result } = renderHook(() => useVoiceCall(hookOptions(undefined)));

  await waitFor(() =>
    expect(
      queryClient.getQueryData<LiveVoiceConfig>(["voice", "live", "config"]),
    ).toEqual({
      enabled: true,
      model: "gpt-live-1.2",
    }),
  );

  expect(result.current.available).toBe(false);
  expect(result.current.state.phase).toBe("idle");
  await act(async () => {
    await result.current.session.start();
  });
  expect(result.current.state.phase).toBe("idle");
  expect(urls.some((url) => url.includes("/voice/config"))).toBe(false);
});

test("uses LiveVoiceWidgetSession once live config is enabled and botId is present", async () => {
  spyFetch(async (url) => {
    if (url.includes("/api/voice/live/config")) {
      return Response.json({ enabled: true, model: "gpt-live-1.2" });
    }
    return new Response("Not found", { status: 404 });
  });

  const { result } = renderHook(() => useVoiceCall(hookOptions("bot-1")));

  await waitFor(() => expect(result.current.available).toBe(true));
  expect(result.current.session).toBeInstanceOf(LiveVoiceWidgetSession);
  expect(result.current.state.phase).toBe("idle");
});
