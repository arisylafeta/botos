import type { Context } from "hono";
import type { AppVariables } from "../../auth/guards";
import type { BgStreamEvent } from "../events";
import type { BackgroundAgentRuntime } from "../runtime";
import { handleRouteError } from "./route-http";

export const DEFAULT_SSE_KEEPALIVE_MS = 8_000;
const MAX_PENDING_SSE_FRAMES = 64;
const sseEncoder = new TextEncoder();

export function createSseStreamHandler(deps: {
  runtime?: BackgroundAgentRuntime;
  keepaliveMs: number;
}) {
  return (context: Context<{ Variables: AppVariables }>) => {
    if (!deps.runtime) {
      return context.json({ error: "Runtime not configured." }, 503);
    }
    const signal = context.req.raw.signal;
    let closed = false;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null =
      null;
    const queued: Uint8Array[] = [];
    let unsubscribe = () => {};

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = null;
      unsubscribe();
      signal.removeEventListener("abort", cleanup);
      try {
        controllerRef?.close();
      } catch {
        // Stream already closed.
      }
      controllerRef = null;
    };

    const pushFrame = (frame: Uint8Array): boolean => {
      if (closed || !controllerRef) return false;
      try {
        controllerRef.enqueue(frame);
        return true;
      } catch {
        cleanup();
        return false;
      }
    };

    const enqueueEvent = (event: BgStreamEvent) => {
      if (closed) return;
      const frame = sseEncoder.encode(
        `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      );
      if (!controllerRef) {
        if (queued.length >= MAX_PENDING_SSE_FRAMES) cleanup();
        else queued.push(frame);
        return;
      }
      pushFrame(frame);
    };

    try {
      unsubscribe = deps.runtime.streamBus.subscribe(
        context.var.actor.id,
        enqueueEvent,
      );
    } catch (error) {
      return handleRouteError(context, error);
    }

    signal.addEventListener("abort", cleanup);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerRef = controller;
        enqueueEvent({
          type: "connected",
          ts: deps.runtime?.now().toISOString() ?? new Date().toISOString(),
        });
        for (const frame of queued.splice(0)) {
          if (!pushFrame(frame)) return;
        }
        pingTimer = setInterval(
          () => pushFrame(sseEncoder.encode(": ping\n\n")),
          deps.keepaliveMs,
        );
      },
      cancel: cleanup,
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-store, no-transform",
        Connection: "keep-alive",
      },
    });
  };
}
