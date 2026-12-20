import { expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { WebSocketServer } from "ws";
import type { AgentProfile } from "../src/agents/profile-types";
import type { AppVariables } from "../src/auth/guards";
import type { AgentChannel, ChannelStore } from "../src/channels/routes";
import type { VoiceConfig } from "../src/voice/config";
import { createOpenAiLiveProvider } from "../src/voice/live-provider";
import {
  LiveSidebandRegistry,
  LiveSidebandSession,
  type LiveSidebandSessionOptions,
} from "../src/voice/live-sideband";
import {
  type VoiceConnection,
  VoiceError,
  type VoiceProvider,
} from "../src/voice/provider";
import {
  type LiveVoiceRouteDeps,
  createVoiceRoutes as voiceRoutes,
} from "../src/voice/routes";

const profile: AgentProfile = {
  id: "agent-1",
  name: "Actual agent name",
  title: "Researcher",
  roleDescription: "Investigate carefully.",
  avatarSeed: "a",
  visibility: "public",
  ownerUserId: null,
  systemOwned: false,
  hidden: false,
  pinned: false,
  deletedAt: null,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
};
function createVoiceRoutes(...args: Parameters<typeof voiceRoutes>) {
  return voiceRoutes(
    args[0],
    args[1],
    args[2],
    args[3] ?? { get: async () => profile },
    args[4],
  );
}

const actor = {
  id: "user-1",
  email: "user@example.com",
  role: "user",
} as const;
const user: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", actor);
  await next();
};
const sdp = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
const connection: VoiceConnection = { transport: "webrtc", sdp };
const channel: AgentChannel = {
  id: "channel-1",
  name: "Research",
  agentIds: ["agent-1"],
  threadId: "thread-1",
  active: true,
  lastMessageAt: null,
};
const channels: Pick<ChannelStore, "get"> = { get: async () => channel };
function request(body: unknown = { channelId: channel.id, sdp }): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", "x-openbot-voice": "1" },
    body: JSON.stringify(body),
  };
}

test("authentication, CSRF header, membership, and active single-agent channel precede provider access", async () => {
  let calls = 0;
  const provider: VoiceProvider = {
    transport: "webrtc",
    connect: async () => {
      calls++;
      return connection;
    },
  };
  const unauthorized = createVoiceRoutes(
    (context) => context.json({ error: "Unauthorized" }, 401),
    provider,
    channels,
  );
  expect((await unauthorized.request("/calls", request())).status).toBe(401);
  const app = createVoiceRoutes(user, provider, channels);
  expect(
    (
      await app.request("/calls", {
        ...request(),
        headers: { "content-type": "application/json" },
      })
    ).status,
  ).toBe(403);
  const inaccessible: Array<[AgentChannel | null, number]> = [
    [null, 404],
    [{ ...channel, active: false }, 409],
    [{ ...channel, agentIds: ["a", "b"] }, 400],
  ];
  for (const [result, status] of inaccessible) {
    const routes = createVoiceRoutes(user, provider, {
      get: async (receivedActor, id) => {
        expect(receivedActor).toEqual(actor);
        expect(id).toBe(channel.id);
        return result;
      },
    });
    expect((await routes.request("/calls", request())).status).toBe(status);
  }
  expect(calls).toBe(0);
});

test("disabled service returns 503 and successful handshakes return uncached connection details", async () => {
  expect(
    (
      await createVoiceRoutes(user, undefined, channels).request(
        "/calls",
        request(),
      )
    ).status,
  ).toBe(503);
  const app = createVoiceRoutes(
    user,
    {
      transport: "webrtc",
      connect: async (input) => {
        expect(input).toMatchObject({
          sdp,
          agentName: profile.name,
          userId: actor.id,
        });
        expect(input.signal).toBeInstanceOf(AbortSignal);
        return connection;
      },
    },
    channels,
  );
  const response = await app.request("/calls", request());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(await response.json()).toEqual(connection);
});

test("transport configuration is authenticated and Grok connects without an SDP offer", async () => {
  let calls = 0;
  const websocket: VoiceConnection = {
    transport: "websocket",
    url: "wss://api.x.ai/v1/realtime?model=grok-voice-latest",
    clientSecret: "ephemeral",
    session: {},
  };
  const provider: VoiceProvider = {
    transport: "websocket",
    connect: async (input) => {
      expect(input.sdp).toBeUndefined();
      expect(input.agentName).toBe(profile.name);
      calls++;
      return websocket;
    },
  };
  const unauthorized = createVoiceRoutes(
    (context) => context.json({ error: "Unauthorized" }, 401),
    provider,
    channels,
  );
  expect((await unauthorized.request("/config")).status).toBe(401);
  expect(
    (await unauthorized.request("/calls", request({ channelId: channel.id })))
      .status,
  ).toBe(401);
  const notMember = createVoiceRoutes(user, provider, {
    get: async () => null,
  });
  expect(
    (await notMember.request("/calls", request({ channelId: channel.id })))
      .status,
  ).toBe(404);
  const app = createVoiceRoutes(user, provider, channels);
  const configResponse = await app.request("/config");
  expect(configResponse.headers.get("cache-control")).toBe("no-store");
  expect(await configResponse.json()).toEqual({ transport: "websocket" });
  expect(calls).toBe(0);
  const result = await app.request(
    "/calls",
    request({ channelId: channel.id }),
  );
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(await result.json()).toEqual(websocket);
  expect(calls).toBe(1);
  expect(
    (await createVoiceRoutes(user, undefined, channels).request("/config"))
      .status,
  ).toBe(503);
  expect(
    (
      await createVoiceRoutes(user, provider, undefined).request(
        "/calls",
        request(),
      )
    ).status,
  ).toBe(503);
});

test("times out even if a provider ignores cancellation and releases the handshake slot", async () => {
  let calls = 0;
  let upstreamSignal: AbortSignal | undefined;
  const app = createVoiceRoutes(
    user,
    {
      transport: "webrtc",
      connect: async ({ signal }) => {
        upstreamSignal = signal;
        calls++;
        if (calls === 1) return new Promise<VoiceConnection>(() => {});
        return connection;
      },
    },
    channels,
  );
  const response = await app.request("/calls", request());
  expect(response.status).toBe(504);
  expect(upstreamSignal?.aborted).toBe(true);
  expect((await app.request("/calls", request())).status).toBe(200);
}, 25_000);

test("rejects malformed, non-SDP, and oversized request bodies before provider access", async () => {
  let calls = 0;
  const provider: VoiceProvider = {
    transport: "webrtc",
    connect: async () => {
      calls++;
      return connection;
    },
  };
  for (const body of [
    null,
    {},
    { channelId: "", sdp },
    { channelId: channel.id, sdp: "not sdp" },
    { channelId: channel.id, sdp: `${sdp}${"x".repeat(128 * 1024)}` },
  ]) {
    const response = await createVoiceRoutes(user, provider, channels).request(
      "/calls",
      request(body),
    );
    expect([400, 413]).toContain(response.status);
  }
  const response = await createVoiceRoutes(user, provider, channels).request(
    "/calls",
    { ...request(), body: "{" },
  );
  expect(response.status).toBe(400);
  expect(calls).toBe(0);
});

test("provider errors do not leak secrets; attempts are bounded", async () => {
  const app = createVoiceRoutes(
    user,
    {
      transport: "webrtc",
      connect: async () => {
        throw new Error("secret-key");
      },
    },
    channels,
  );
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await app.request("/calls", request());
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("secret-key");
  }
  expect((await app.request("/calls", request())).status).toBe(429);
});

test("a caller is told what the voice service said when it gave a safe reason", async () => {
  const app = createVoiceRoutes(
    user,
    {
      transport: "webrtc",
      connect: async () => {
        throw new VoiceError(
          "The voice service is busy. Please retry shortly.",
        );
      },
    },
    channels,
  );
  const response = await app.request("/calls", request());
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({
    error: "The voice service is busy. Please retry shortly.",
  });
});

test("allows one handshake per user, propagates cancellation, and releases its slot", async () => {
  const started = Promise.withResolvers<void>();
  const controller = new AbortController();
  let upstreamSignal: AbortSignal | undefined;
  let calls = 0;
  const app = createVoiceRoutes(
    user,
    {
      transport: "webrtc",
      connect: async ({ signal }) => {
        calls++;
        if (calls > 1) return connection;
        upstreamSignal = signal;
        started.resolve();
        return new Promise<VoiceConnection>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        );
      },
    },
    channels,
  );
  const first = app.request("/calls", {
    ...request(),
    signal: controller.signal,
  });
  await started.promise;
  expect((await app.request("/calls", request())).status).toBe(429);
  controller.abort();
  expect((await first).status).toBe(504);
  expect(upstreamSignal?.aborted).toBe(true);
  expect((await app.request("/calls", request())).status).toBe(200);
});

test("voice identity comes from the authorized profile and unavailable profiles never reach the provider", async () => {
  let calls = 0;
  const provider: VoiceProvider = {
    transport: "webrtc",
    connect: async (input) => {
      calls++;
      expect(input).toMatchObject({
        agentName: profile.name,
        agentTitle: profile.title,
        agentRole: profile.roleDescription,
      });
      return connection;
    },
  };
  const app = createVoiceRoutes(user, provider, channels, {
    get: async (receivedActor, id) => {
      expect(receivedActor.id).toBe(actor.id);
      expect(id).toBe(channel.agentIds[0]);
      return profile;
    },
  });
  expect((await app.request("/calls", request())).status).toBe(200);
  for (const missing of [null, { ...profile, deletedAt: new Date() }]) {
    expect(
      (
        await createVoiceRoutes(user, provider, channels, {
          get: async () => missing,
        }).request("/calls", request())
      ).status,
    ).toBe(404);
  }
  const failing = createVoiceRoutes(user, provider, channels, {
    get: async () => {
      throw new Error("database-secret");
    },
  });
  const response = await failing.request("/calls", request());
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("database-secret");
  expect(calls).toBe(1);
});

test("voice resolves Learning for its authorized selected Bot before creating the session", async () => {
  const selected: string[] = [];
  const app = voiceRoutes(
    user,
    {
      transport: "webrtc",
      connect: async (input) => {
        expect(input.learningEnabled).toBe(true);
        return connection;
      },
    },
    channels,
    { get: async () => profile },
    undefined,
    async (agentId) => {
      selected.push(agentId);
      return true;
    },
  );
  expect((await app.request("/calls", request())).status).toBe(200);
  expect(selected).toEqual(["agent-1"]);
});

const liveVoiceConfig: VoiceConfig = {
  provider: "openai-live",
  model: "gpt-live-1.2",
  apiKey: "sk-live-secret",
  voice: "marin",
};

async function startMockSidebandServer() {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => {
    wss.once("listening", () => resolve());
  });
  const address = wss.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to bind mock WebSocketServer");
  }
  const sockets: Array<import("ws").WebSocket> = [];
  wss.on("connection", (ws) => {
    sockets.push(ws);
  });
  return {
    wsBaseUrl: `ws://127.0.0.1:${address.port}`,
    sockets,
    async close() {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // Ignore close errors in test teardown.
        }
      }
      for (const socket of sockets) {
        try {
          socket.terminate();
        } catch {
          // Ignore close errors in test teardown.
        }
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 250);
        wss.close(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

function liveRequest(
  body: unknown = { botId: profile.id, sdp },
  extraHeaders: Record<string, string> = {},
): RequestInit {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-openbot-voice": "1",
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  };
}

test("GET /live/config reports disabled when unconfigured and model metadata when configured", async () => {
  const disabledApp = voiceRoutes(user, undefined, channels, {
    get: async () => profile,
  });
  const disabledRes = await disabledApp.request("/live/config");
  expect(disabledRes.status).toBe(200);
  expect(disabledRes.headers.get("cache-control")).toBe("no-store");
  expect(await disabledRes.json()).toEqual({ enabled: false });

  const enabledApp = voiceRoutes(
    user,
    undefined,
    channels,
    { get: async () => profile },
    undefined,
    undefined,
    {
      config: liveVoiceConfig,
      brainModel: "google/gemini-2.5-flash",
      createBrainRunner: () => async () => "ok",
    },
  );
  const enabledRes = await enabledApp.request("/live/config");
  expect(enabledRes.status).toBe(200);
  expect(enabledRes.headers.get("cache-control")).toBe("no-store");
  expect(await enabledRes.json()).toEqual({
    enabled: true,
    model: "gpt-live-1.2",
    brainModel: "google/gemini-2.5-flash",
  });
});

test("POST /live/calls connects, never leaks sessionId, rejects missing bot with 404, and guards concurrent handshakes with 409", async () => {
  const server = await startMockSidebandServer();
  const registry = new LiveSidebandRegistry();
  const firstStarted = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  let connectCount = 0;

  const liveProvider: VoiceProvider = {
    transport: "webrtc",
    connect: async (input) => {
      connectCount += 1;
      expect(input.sdp).toBe(sdp);
      expect(input.agentName).toBe(profile.name);
      if (connectCount === 1) {
        firstStarted.resolve();
        await releaseFirst.promise;
      }
      return {
        transport: "webrtc",
        sdp,
        sessionId: `upstream-secret-session-${connectCount}`,
      };
    },
  };

  const liveDeps: LiveVoiceRouteDeps = {
    config: liveVoiceConfig,
    provider: liveProvider,
    registry,
    wsBaseUrl: server.wsBaseUrl,
    createBrainRunner: () => async () => "Done.",
  };

  try {
    // Missing bot returns 404 before touching provider.
    const missingBotApp = voiceRoutes(
      user,
      undefined,
      channels,
      { get: async () => null },
      undefined,
      undefined,
      liveDeps,
    );
    expect(
      (await missingBotApp.request("/live/calls", liveRequest())).status,
    ).toBe(404);
    expect(connectCount).toBe(0);

    const app = voiceRoutes(
      user,
      undefined,
      channels,
      { get: async () => profile },
      undefined,
      undefined,
      liveDeps,
    );

    const firstCallPromise = app.request("/live/calls", liveRequest());
    await firstStarted.promise;

    // Second concurrent handshake for the same user gets 409.
    const concurrentRes = await app.request("/live/calls", liveRequest());
    expect(concurrentRes.status).toBe(409);

    releaseFirst.resolve();
    const firstRes = await firstCallPromise;
    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get("cache-control")).toBe("no-store");
    const rawText = await firstRes.text();
    expect(rawText).not.toContain("upstream-secret-session");
    const body = JSON.parse(rawText) as {
      transport: string;
      sdp: string;
      callId: string;
    };
    expect(body.transport).toBe("webrtc");
    expect(body.sdp).toBe(sdp);
    expect(typeof body.callId).toBe("string");
    expect(body.callId.length).toBeGreaterThan(0);

    // After the first handshake finishes, the slot is released.
    const secondRes = await app.request("/live/calls", liveRequest());
    expect(secondRes.status).toBe(200);
    expect(registry.size).toBe(1);
  } finally {
    registry.closeAll();
    await server.close();
  }
});

test("POST /live/calls hands the voice model recent 1-on-1 chat, and a failing or empty history never blocks the call", async () => {
  const server = await startMockSidebandServer();
  const registry = new LiveSidebandRegistry();
  const seen: Parameters<VoiceProvider["connect"]>[0][] = [];
  const liveProvider: VoiceProvider = {
    transport: "webrtc",
    connect: async (input) => {
      seen.push(input);
      return { transport: "webrtc", sdp, sessionId: `s-${seen.length}` };
    },
  };
  const loads: { actorId: string; botId: string }[] = [];
  let history: () => Promise<{ role: "user" | "assistant"; text: string }[]> =
    async () => [
      { role: "user", text: "Compare the two pricing pages." },
      { role: "assistant", text: "Option A charges per seat." },
    ];
  const app = voiceRoutes(
    user,
    undefined,
    channels,
    { get: async () => profile },
    undefined,
    undefined,
    {
      config: liveVoiceConfig,
      provider: liveProvider,
      registry,
      wsBaseUrl: server.wsBaseUrl,
      createBrainRunner: () => async () => "Done.",
      loadRecentChat: async ({ actor: caller, botId }) => {
        loads.push({ actorId: caller.id, botId });
        return history();
      },
    },
  );
  try {
    expect((await app.request("/live/calls", liveRequest())).status).toBe(200);
    expect(loads).toEqual([{ actorId: actor.id, botId: profile.id }]);
    expect(seen[0]?.recentChat).toEqual([
      { role: "user", text: "Compare the two pricing pages." },
      { role: "assistant", text: "Option A charges per seat." },
    ]);

    registry.closeAll();
    history = async () => {
      throw new Error("thread store down");
    };
    expect((await app.request("/live/calls", liveRequest())).status).toBe(200);
    expect(seen[1]?.recentChat).toBeUndefined();

    registry.closeAll();
    history = async () => [];
    expect((await app.request("/live/calls", liveRequest())).status).toBe(200);
    expect(seen[2]?.recentChat).toBeUndefined();
  } finally {
    registry.closeAll();
    await server.close();
  }
});

test("POST /live/calls threads the bot's own voice and voice instructions, falling back to config.voice", async () => {
  const server = await startMockSidebandServer();
  const registry = new LiveSidebandRegistry();
  const upstreamVoices: unknown[] = [];
  const liveProvider = createOpenAiLiveProvider(
    liveVoiceConfig,
    async (_url, init) => {
      upstreamVoices.push(
        JSON.parse(String(init.body)).session.audio.output.voice,
      );
      return Response.json({
        session: { id: `s-${upstreamVoices.length}` },
        transport: { sdp },
      });
    },
  );
  const sessions: LiveSidebandSessionOptions[] = [];
  let current: AgentProfile = {
    ...profile,
    voice: "cedar",
    voiceInstructions: "Speak like a calm radio host.",
  };
  const app = voiceRoutes(
    user,
    undefined,
    channels,
    { get: async () => current },
    undefined,
    undefined,
    {
      config: liveVoiceConfig,
      provider: liveProvider,
      registry,
      wsBaseUrl: server.wsBaseUrl,
      createBrainRunner: () => async () => "Done.",
      createSession: (options) => {
        sessions.push(options);
        return new LiveSidebandSession(options);
      },
    },
  );
  try {
    expect((await app.request("/live/calls", liveRequest())).status).toBe(200);
    expect(upstreamVoices[0]).toBe("cedar");
    expect(sessions[0]?.profile.voiceInstructions).toBe(
      "Speak like a calm radio host.",
    );

    registry.closeAll();
    current = { ...profile, voice: null, voiceInstructions: null };
    expect((await app.request("/live/calls", liveRequest())).status).toBe(200);
    expect(upstreamVoices[1]).toBe("marin");
    expect(sessions[1]?.profile.voiceInstructions).toBeUndefined();

    registry.closeAll();
    // A stored value that is somehow unsafe never reaches the provider as-is.
    current = { ...profile, voice: "../../etc" };
    expect((await app.request("/live/calls", liveRequest())).status).toBe(200);
    expect(upstreamVoices[2]).toBe("marin");
  } finally {
    registry.closeAll();
    await server.close();
  }
});

test("DELETE /live/calls/:callId returns 204 for owner and 404 for non-owner or missing callId", async () => {
  const server = await startMockSidebandServer();
  const registry = new LiveSidebandRegistry();
  const dynamicUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    const userId = context.req.header("x-test-user") ?? actor.id;
    context.set("actor", { ...actor, id: userId });
    await next();
  };

  const app = voiceRoutes(
    dynamicUser,
    undefined,
    channels,
    { get: async () => profile },
    undefined,
    undefined,
    {
      config: liveVoiceConfig,
      registry,
      wsBaseUrl: server.wsBaseUrl,
      provider: {
        transport: "webrtc",
        connect: async () => ({
          transport: "webrtc",
          sdp,
          sessionId: "sess-delete-test",
        }),
      },
      createBrainRunner: () => async () => "ok",
    },
  );

  try {
    const createRes = await app.request(
      "/live/calls",
      liveRequest({ botId: profile.id, sdp }, { "x-test-user": "user-1" }),
    );
    expect(createRes.status).toBe(200);
    const { callId } = (await createRes.json()) as { callId: string };

    // Non-owner gets 404 (no enumeration).
    const otherDelete = await app.request(`/live/calls/${callId}`, {
      method: "DELETE",
      headers: { "x-openbot-voice": "1", "x-test-user": "user-2" },
    });
    expect(otherDelete.status).toBe(404);
    expect(registry.size).toBe(1);

    // Missing callId gets 404.
    const missingDelete = await app.request("/live/calls/does-not-exist", {
      method: "DELETE",
      headers: { "x-openbot-voice": "1", "x-test-user": "user-1" },
    });
    expect(missingDelete.status).toBe(404);

    // Owner gets 204 and tears down session.
    const ownerDelete = await app.request(`/live/calls/${callId}`, {
      method: "DELETE",
      headers: { "x-openbot-voice": "1", "x-test-user": "user-1" },
    });
    expect(ownerDelete.status).toBe(204);
    expect(registry.size).toBe(0);
  } finally {
    registry.closeAll();
    await server.close();
  }
});

test("GET /live/events streams initial state snapshot, delivers live events, and returns 404 for non-owner", async () => {
  const server = await startMockSidebandServer();
  const registry = new LiveSidebandRegistry();
  const dynamicUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    const userId = context.req.header("x-test-user") ?? actor.id;
    context.set("actor", { ...actor, id: userId });
    await next();
  };

  const app = voiceRoutes(
    dynamicUser,
    undefined,
    channels,
    { get: async () => profile },
    undefined,
    undefined,
    {
      config: liveVoiceConfig,
      registry,
      wsBaseUrl: server.wsBaseUrl,
      provider: {
        transport: "webrtc",
        connect: async () => ({
          transport: "webrtc",
          sdp,
          sessionId: "sess-sse-test",
        }),
      },
      createBrainRunner: () => async () => "Final spoken answer.",
    },
  );

  try {
    const createRes = await app.request(
      "/live/calls",
      liveRequest({ botId: profile.id, sdp }, { "x-test-user": "user-1" }),
    );
    expect(createRes.status).toBe(200);
    const { callId } = (await createRes.json()) as { callId: string };

    // Non-owner gets 404.
    const forbiddenSse = await app.request(`/live/events?callId=${callId}`, {
      headers: { "x-test-user": "user-2" },
    });
    expect(forbiddenSse.status).toBe(404);

    // Owner receives SSE stream with immediate initial state snapshot.
    const abort = new AbortController();
    const sseRes = await app.request(`/live/events?callId=${callId}`, {
      headers: { "x-test-user": "user-1" },
      signal: abort.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toBe(
      "text/event-stream; charset=utf-8",
    );
    expect(sseRes.headers.get("cache-control")).toBe("no-store");
    expect(sseRes.headers.get("x-accel-buffering")).toBe("no");

    const reader = sseRes.body?.getReader();
    expect(reader).toBeDefined();
    const decoder = new TextDecoder();

    const firstChunk = await reader?.read();
    const firstText = decoder.decode(firstChunk?.value);
    expect(firstText).toContain('data: {"kind":"state","state":"LISTENING"}');

    // Trigger a live delegation event from the mock sideband WS.
    const ws = server.sockets[0];
    expect(ws).toBeDefined();
    ws?.send(
      JSON.stringify({
        type: "session.delegation.created",
        delegation: { id: "del-1", transcript: "Summarize status" },
      }),
    );

    let collected = "";
    const deadline = Date.now() + 2_000;
    while (
      Date.now() < deadline &&
      !collected.includes("Final spoken answer.")
    ) {
      const next = await reader?.read();
      if (!next || next.done) break;
      collected += decoder.decode(next.value, { stream: true });
    }
    expect(collected).toContain('"state":"THINKING"');
    expect(collected).toContain('"kind":"commentary"');
    expect(collected).toContain("Final spoken answer.");

    abort.abort();
    await reader?.cancel();
  } finally {
    registry.closeAll();
    await server.close();
  }
});
