import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AgentProfileStore } from "../agents/profile-store";
import type { AgentProfile } from "../agents/profile-types";
import type { AppVariables } from "../auth/guards";
import type { ChannelStore } from "../channels/routes";
import type { VoiceConfig } from "./config";
import { createOpenAiLiveProvider } from "./live-provider";
import {
  type LiveSidebandEvent,
  LiveSidebandRegistry,
  LiveSidebandSession,
  type LiveSidebandSessionOptions,
  type VoiceBrainRunner,
} from "./live-sideband";
import type { RecentChatMessage } from "./prompts";
import {
  isVoiceSdp,
  MAX_VOICE_SDP_BYTES,
  type VoiceConnection,
  VoiceError,
  type VoiceProvider,
} from "./provider";
import {
  createVoiceSessionRoutes,
  type VoiceSessionServices,
} from "./session-routes";

const VOICE_HANDSHAKE_TIMEOUT_MS = 20_000;
const LIVE_SSE_KEEPALIVE_MS = 8_000;
const ATTEMPT_WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 5;
const MAX_TRACKED_USERS = 1024;

export type LiveVoiceBrainFactory = (input: {
  actor: AppVariables["actor"];
  botId: string;
  profile: AgentProfile;
}) => VoiceBrainRunner;

/**
 * Recent turns of the caller's 1-on-1 chat thread with this Bot, oldest first, so the voice model
 * knows what was just discussed in text. Best-effort: a failure or empty thread starts the call
 * without chat context.
 */
export type LiveVoiceRecentChatLoader = (input: {
  actor: AppVariables["actor"];
  botId: string;
  signal: AbortSignal;
}) => Promise<readonly RecentChatMessage[]>;

export type LiveVoiceRouteDeps = {
  config: VoiceConfig;
  provider?: VoiceProvider;
  registry?: LiveSidebandRegistry;
  createBrainRunner: LiveVoiceBrainFactory;
  loadRecentChat?: LiveVoiceRecentChatLoader;
  brainModel?: string;
  wsBaseUrl?: string;
  createSession?: (options: LiveSidebandSessionOptions) => LiveSidebandSession;
  keepaliveMs?: number;
};

export function createVoiceRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  provider: VoiceProvider | undefined,
  channels: Pick<ChannelStore, "get"> | undefined,
  profiles?: Pick<AgentProfileStore, "get">,
  sessions?: VoiceSessionServices,
  learningForAgent?: (agentId: string) => Promise<boolean>,
  live?: LiveVoiceRouteDeps,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  const active = new Set<string>();
  const attempts = new Map<string, { count: number; expires: number }>();
  app.use("*", requireUser);
  app.route("/sessions", createVoiceSessionRoutes(sessions));
  app.get("/config", (context) => {
    context.header("Cache-Control", "no-store");
    if (!provider || !channels || !profiles)
      return context.json(
        {
          error: "Voice calls aren't set up yet. Ask an admin to turn them on.",
        },
        503,
      );
    return context.json({ transport: provider.transport });
  });
  app.post(
    "/calls",
    async (context, next) => {
      context.header("Cache-Control", "no-store");
      // Cross-origin HTML forms cannot set this header; this route grants no CORS access.
      if (context.req.header("x-openbot-voice") !== "1") {
        return context.json({ error: "Invalid voice request." }, 403);
      }
      if (!provider || !channels || !profiles)
        return context.json(
          {
            error:
              "Voice calls aren't set up yet. Ask an admin to turn them on.",
          },
          503,
        );
      const userId = context.var.actor.id;
      const now = Date.now();
      for (const [id, attempt] of attempts) {
        if (attempt.expires <= now) attempts.delete(id);
      }
      const attempt = attempts.get(userId);
      if (
        active.has(userId) ||
        active.size >= 8 ||
        (attempt && attempt.count >= MAX_ATTEMPTS) ||
        (!attempt && attempts.size >= MAX_TRACKED_USERS)
      ) {
        context.header("Retry-After", "60");
        return context.json(
          {
            error: "Too many call attempts. Try again in a moment.",
          },
          429,
        );
      }
      attempts.set(userId, {
        count: (attempt?.count ?? 0) + 1,
        expires: attempt?.expires ?? now + ATTEMPT_WINDOW_MS,
      });
      active.add(userId);
      try {
        await next();
      } finally {
        active.delete(userId);
      }
    },
    bodyLimit({
      maxSize: MAX_VOICE_SDP_BYTES,
      onError: (context) =>
        context.json({ error: "Voice connection request is too large." }, 413),
    }),
    async (context) => {
      if (
        context.req.header("content-type")?.split(";")[0]?.trim() !==
        "application/json"
      ) {
        return context.json(
          { error: "A JSON voice connection request is required." },
          400,
        );
      }
      const body: unknown = await context.req.json().catch(() => null);
      if (
        !body ||
        typeof body !== "object" ||
        !("channelId" in body) ||
        typeof body.channelId !== "string" ||
        !body.channelId.trim() ||
        body.channelId.length > 256
      ) {
        return context.json(
          { error: "A channel and valid audio SDP are required." },
          400,
        );
      }
      if (!provider || !channels || !profiles)
        return context.json(
          {
            error:
              "Voice calls aren't set up yet. Ask an admin to turn them on.",
          },
          503,
        );
      const offer = "sdp" in body ? body.sdp : undefined;
      if (
        (provider.transport === "webrtc" || offer !== undefined) &&
        !isVoiceSdp(offer)
      ) {
        return context.json(
          { error: "A valid audio SDP offer is required." },
          400,
        );
      }
      let channel: Awaited<ReturnType<ChannelStore["get"]>>;
      try {
        channel = await channels.get(context.var.actor, body.channelId);
      } catch {
        return context.json(
          { error: "Couldn't load this conversation. Try again." },
          503,
        );
      }
      if (!channel)
        return context.json({ error: "Couldn't find that conversation." }, 404);
      if (!channel.active)
        return context.json(
          { error: "This conversation is no longer active." },
          409,
        );
      const agentId = channel.agentIds[0];
      if (channel.agentIds.length !== 1 || !agentId)
        return context.json(
          { error: "Voice calls only work in a conversation with one Bot." },
          400,
        );
      let profile: Awaited<ReturnType<AgentProfileStore["get"]>>;
      try {
        profile = await profiles.get(context.var.actor, agentId);
      } catch {
        return context.json(
          { error: "Couldn't load this Bot. Try again." },
          503,
        );
      }
      if (!profile || profile.deletedAt)
        return context.json({ error: "Couldn't find that Bot." }, 404);
      const timeout = new AbortController();
      const timer = setTimeout(
        () => timeout.abort(),
        VOICE_HANDSHAKE_TIMEOUT_MS,
      );
      const signal = AbortSignal.any([context.req.raw.signal, timeout.signal]);
      try {
        signal.throwIfAborted();
        const connection = await connectWithCancellation(provider, {
          sdp: typeof offer === "string" ? offer : undefined,
          agentName: profile.name,
          agentTitle: profile.title,
          agentRole: profile.roleDescription,
          learningEnabled: (await learningForAgent?.(agentId)) ?? false,
          userId: context.var.actor.id,
          signal,
        });
        return context.json(connection);
      } catch (error) {
        return signal.aborted
          ? context.json(
              {
                error: "The call timed out or was cancelled. Try again.",
              },
              504,
            )
          : context.json(
              {
                // VoiceError carries only fixed text written for the caller, such as the service
                // being busy; anything else may hold an upstream body and stays generic.
                error:
                  error instanceof VoiceError
                    ? error.message
                    : "Couldn't start the call. Try again.",
              },
              502,
            );
      } finally {
        clearTimeout(timer);
      }
    },
  );
  const liveRegistry = live?.registry ?? new LiveSidebandRegistry();
  const liveProvider =
    live && live.config.provider === "openai-live"
      ? (live.provider ?? createOpenAiLiveProvider(live.config))
      : undefined;
  const liveEnabled = Boolean(liveProvider && live && profiles);
  const keepaliveMs = live?.keepaliveMs ?? LIVE_SSE_KEEPALIVE_MS;

  app.get("/live/config", (context) => {
    context.header("Cache-Control", "no-store");
    if (!liveEnabled || !live) {
      return context.json({ enabled: false });
    }
    return context.json({
      enabled: true,
      model: live.config.model,
      ...(live.brainModel ? { brainModel: live.brainModel } : {}),
    });
  });

  app.post(
    "/live/calls",
    async (context, next) => {
      context.header("Cache-Control", "no-store");
      if (context.req.header("x-openbot-voice") !== "1") {
        return context.json({ error: "Invalid voice request." }, 403);
      }
      if (!liveEnabled || !live || !liveProvider || !profiles) {
        return context.json(
          {
            error:
              "Live voice calls aren't set up yet. Ask an admin to turn them on.",
          },
          503,
        );
      }
      await next();
    },
    bodyLimit({
      maxSize: MAX_VOICE_SDP_BYTES,
      onError: (context) =>
        context.json({ error: "Voice connection request is too large." }, 413),
    }),
    async (context) => {
      if (!liveEnabled || !live || !liveProvider || !profiles) {
        return context.json(
          {
            error:
              "Live voice calls aren't set up yet. Ask an admin to turn them on.",
          },
          503,
        );
      }
      if (
        context.req.header("content-type")?.split(";")[0]?.trim() !==
        "application/json"
      ) {
        return context.json(
          { error: "A JSON voice connection request is required." },
          400,
        );
      }
      const body: unknown = await context.req.json().catch(() => null);
      if (
        !body ||
        typeof body !== "object" ||
        !("botId" in body) ||
        typeof body.botId !== "string" ||
        !body.botId.trim() ||
        body.botId.length > 256
      ) {
        return context.json(
          { error: "A Bot and valid audio SDP are required." },
          400,
        );
      }
      const offer = "sdp" in body ? body.sdp : undefined;
      if (!isVoiceSdp(offer)) {
        return context.json(
          { error: "A valid audio SDP offer is required." },
          400,
        );
      }
      const botId = body.botId.trim();
      let profile: Awaited<ReturnType<AgentProfileStore["get"]>>;
      try {
        profile = await profiles.get(context.var.actor, botId);
      } catch {
        return context.json(
          { error: "Couldn't load this Bot. Try again." },
          503,
        );
      }
      if (!profile || profile.deletedAt) {
        return context.json({ error: "Couldn't find that Bot." }, 404);
      }

      const actor = context.var.actor;
      if (!liveRegistry.reserveUser(actor.id)) {
        return context.json(
          {
            error:
              "A voice call is already connecting. Wait a moment and try again.",
          },
          409,
        );
      }

      const timeout = new AbortController();
      const timer = setTimeout(
        () => timeout.abort(),
        VOICE_HANDSHAKE_TIMEOUT_MS,
      );
      const signal = AbortSignal.any([context.req.raw.signal, timeout.signal]);
      let session: LiveSidebandSession | undefined;
      let registered = false;
      try {
        signal.throwIfAborted();
        const recentChat = await loadRecentChatSafely(live.loadRecentChat, {
          actor,
          botId,
          signal,
        });
        signal.throwIfAborted();
        const connection = await connectWithCancellation(liveProvider, {
          sdp: offer,
          agentName: profile.name,
          agentTitle: profile.title,
          agentRole: profile.roleDescription,
          ...(recentChat.length ? { recentChat } : {}),
          ...(profile.voice ? { voice: profile.voice } : {}),
          userId: actor.id,
          signal,
        });
        if (
          connection.transport !== "webrtc" ||
          !isVoiceSdp(connection.sdp) ||
          typeof connection.sessionId !== "string" ||
          connection.sessionId.trim().length === 0
        ) {
          throw new VoiceError(
            "The voice service returned an invalid response.",
          );
        }
        signal.throwIfAborted();
        const brainRunner = live.createBrainRunner({ actor, botId, profile });
        const sessionOptions: LiveSidebandSessionOptions = {
          ownerUserId: actor.id,
          sessionId: connection.sessionId,
          apiKey: live.config.apiKey,
          profile: {
            agentName: profile.name,
            agentTitle: profile.title,
            agentRole: profile.roleDescription,
            ...(profile.voiceInstructions
              ? { voiceInstructions: profile.voiceInstructions }
              : {}),
          },
          brainRunner,
          botId,
          voiceModel: live.config.model,
          ...(live.brainModel ? { brainModel: live.brainModel } : {}),
          ...(live.wsBaseUrl ? { wsBaseUrl: live.wsBaseUrl } : {}),
        };
        session = live.createSession
          ? live.createSession(sessionOptions)
          : new LiveSidebandSession(sessionOptions);
        await session.attach();
        signal.throwIfAborted();

        let callId: string;
        try {
          callId = liveRegistry.register(session);
          registered = true;
        } catch (registerError) {
          session.close();
          return context.json(
            {
              error:
                registerError instanceof VoiceError
                  ? registerError.message
                  : "The voice service is at capacity. Please try again shortly.",
            },
            429,
          );
        }

        return context.json({
          transport: "webrtc" as const,
          sdp: connection.sdp,
          callId,
        });
      } catch (error) {
        if (session && !registered) {
          session.close();
        }
        return signal.aborted
          ? context.json(
              {
                error: "The call timed out or was cancelled. Try again.",
              },
              504,
            )
          : context.json(
              {
                error:
                  error instanceof VoiceError
                    ? error.message
                    : "Couldn't start the call. Try again.",
              },
              502,
            );
      } finally {
        clearTimeout(timer);
        liveRegistry.releaseUser(actor.id);
      }
    },
  );

  app.delete("/live/calls/:callId", (context) => {
    context.header("Cache-Control", "no-store");
    if (context.req.header("x-openbot-voice") !== "1") {
      return context.json({ error: "Invalid voice request." }, 403);
    }
    const callId = context.req.param("callId");
    if (
      !liveEnabled ||
      !callId ||
      !liveRegistry.close(callId, context.var.actor.id)
    ) {
      return context.json({ error: "Voice call not found." }, 404);
    }
    return context.body(null, 204);
  });

  app.get("/live/events", (context) => {
    const callId = context.req.query("callId")?.trim();
    if (!liveEnabled || !callId) {
      return context.json({ error: "Voice call not found." }, 404);
    }

    const queued: LiveSidebandEvent[] = [];
    let emitToStream: ((event: LiveSidebandEvent) => void) | null = null;
    const sub = liveRegistry.subscribe(
      callId,
      context.var.actor.id,
      (event) => {
        if (emitToStream) {
          emitToStream(event);
        } else {
          queued.push(event);
        }
      },
    );

    if (!sub.ok) {
      if (sub.reason === "too_many_listeners") {
        return context.json(
          { error: "Too many active listeners for this voice call." },
          429,
        );
      }
      return context.json({ error: "Voice call not found." }, 404);
    }

    const encoder = new TextEncoder();
    let closed = false;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let streamController: ReadableStreamDefaultController<Uint8Array> | null =
      null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      sub.unsubscribe();
      context.req.raw.signal.removeEventListener("abort", onAbort);
      if (streamController) {
        try {
          streamController.close();
        } catch {
          // Stream may already be closed or errored.
        }
        streamController = null;
      }
    };

    const onAbort = () => cleanup();

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        const sendEvent = (event: LiveSidebandEvent) => {
          if (closed) return;
          try {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
            );
          } catch {
            cleanup();
            return;
          }
          if (event.kind === "state" && event.terminal) {
            cleanup();
          }
        };

        emitToStream = sendEvent;
        for (const pending of queued.splice(0)) {
          sendEvent(pending);
        }

        if (closed || context.req.raw.signal.aborted) {
          cleanup();
          return;
        }

        pingTimer = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(": ping\n\n"));
          } catch {
            cleanup();
          }
        }, keepaliveMs);

        context.req.raw.signal.addEventListener("abort", onAbort, {
          once: true,
        });
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      },
    });
  });

  return app;
}

const RECENT_CHAT_LOAD_TIMEOUT_MS = 3_000;

/** Chat context is a nicety: a slow or failing history load must never block or fail the call. */
async function loadRecentChatSafely(
  load: LiveVoiceRecentChatLoader | undefined,
  input: Parameters<LiveVoiceRecentChatLoader>[0],
): Promise<readonly RecentChatMessage[]> {
  if (!load) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const messages = await Promise.race([
      load(input),
      new Promise<readonly RecentChatMessage[]>((resolve) => {
        timer = setTimeout(() => resolve([]), RECENT_CHAT_LOAD_TIMEOUT_MS);
      }),
    ]);
    return Array.isArray(messages) ? messages : [];
  } catch {
    console.warn(JSON.stringify({ type: "live-voice-recent-chat-failed" }));
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** A misbehaving adapter must not retain the user's handshake slot after cancellation. */
async function connectWithCancellation(
  provider: VoiceProvider,
  input: Parameters<VoiceProvider["connect"]>[0],
): Promise<VoiceConnection> {
  const { signal } = input;
  let abort: () => void = () => {};
  try {
    return await Promise.race([
      provider.connect(input),
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
