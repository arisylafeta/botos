import { randomUUID } from "node:crypto";
import {
  type ActionCard,
  ActionCardStatusSchema,
  ActionCardStopReasonSchema,
  type AwaySummaryCounts,
  type ResolveActionCardInput,
  ResolveActionCardInputSchema,
  SteerActionCardInputSchema,
} from "@openbot/shared/action-card";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "../chat/types";
import {
  type ActionCardEvent,
  type ActionCardEventHub,
  ActionCardSubscriberLimitError,
} from "./events";
import {
  ActionCardConflictError,
  ActionCardNotFoundError,
  ActionCardRefusedError,
  type ActionCardStore,
  ActionCardValidationError,
} from "./store";

const DEFAULT_SSE_KEEPALIVE_MS = 8_000;
const MAX_PENDING_SSE_FRAMES = 64;
const MAX_MUTATION_BODY_BYTES = 16_384;
const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
const sseEncoder = new TextEncoder();

export type ActionCardResolveHookResult = {
  /** If the hook already reconciled and persisted the card, return it to skip the default resolveCard call. */
  card?: ActionCard;
};

export type ActionCardResolveHook = (input: {
  ownerUserId: string;
  card: ActionCard;
  resolution: ResolveActionCardInput;
}) =>
  | Promise<ActionCardResolveHookResult | undefined>
  | ActionCardResolveHookResult
  | undefined;

export type ActionCardSteerDispatcher = (input: {
  ownerUserId: string;
  card: ActionCard;
  prompt: string;
  steerId: string;
  emitDelta: (delta: string) => void;
}) => Promise<{ text: string }>;

export type ActionCardRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  store: ActionCardStore;
  events: ActionCardEventHub;
  keepaliveMs?: number;
  /** Optional hook to delegate underlying approval/failed-run resolution. */
  onResolve?: ActionCardResolveHook;
  /** Optional background runner for inline card steering. */
  dispatchSteer?: ActionCardSteerDispatcher;
};

function handleActionCardError(
  context: Context<{ Variables: AppVariables }>,
  error: unknown,
): Response {
  if (error instanceof ActionCardNotFoundError) {
    return context.json({ error: error.message }, 404);
  }
  if (error instanceof ActionCardConflictError) {
    return context.json({ error: error.message }, 409);
  }
  if (
    error instanceof ActionCardValidationError ||
    error instanceof ActionCardRefusedError
  ) {
    return context.json({ error: error.message }, 400);
  }
  if (error instanceof ActionCardSubscriberLimitError) {
    return context.json({ error: error.message }, 429);
  }
  throw error;
}

export function createActionCardRoutes(deps: ActionCardRouteDeps) {
  const app = new Hono<{ Variables: AppVariables }>();
  const keepaliveMs = deps.keepaliveMs ?? DEFAULT_SSE_KEEPALIVE_MS;

  // 1. Every action-card route requires an authenticated user.
  app.use("*", deps.requireUser);

  // 2. Enforce CSRF header (`x-botos-chat: 1`) on every mutating route.
  app.use("*", async (context, next) => {
    if (
      MUTATING_METHODS.has(context.req.method) &&
      context.req.header(CHAT_CSRF_HEADER) !== CHAT_CSRF_VALUE
    ) {
      return context.json({ error: "Invalid action card request." }, 403);
    }
    await next();
  });

  // GET /api/action-cards
  app.get("/", async (context) => {
    context.header("Cache-Control", "no-store");
    try {
      const ownerUserId = context.var.actor.id;
      const statusRaw = context.req.query("status");
      const stopReasonRaw = context.req.query("stopReason");
      const botId = context.req.query("botId") || undefined;
      const includeResolved = context.req.query("includeResolved") === "true";
      const limitRaw = context.req.query("limit");

      let status: ReturnType<typeof ActionCardStatusSchema.parse> | undefined;
      if (statusRaw) {
        const parsed = ActionCardStatusSchema.safeParse(statusRaw);
        if (!parsed.success) {
          return context.json({ error: "Invalid status filter." }, 400);
        }
        status = parsed.data;
      }

      let stopReason:
        | ReturnType<typeof ActionCardStopReasonSchema.parse>
        | undefined;
      if (stopReasonRaw) {
        const parsed = ActionCardStopReasonSchema.safeParse(stopReasonRaw);
        if (!parsed.success) {
          return context.json({ error: "Invalid stopReason filter." }, 400);
        }
        stopReason = parsed.data;
      }

      let limit: number | undefined;
      if (limitRaw !== undefined) {
        const parsedLimit = Number.parseInt(limitRaw, 10);
        if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
          return context.json({ error: "Invalid limit parameter." }, 400);
        }
        limit = parsedLimit;
      }

      const result = await deps.store.listForOwner(ownerUserId, {
        ...(status ? { status } : {}),
        ...(stopReason ? { stopReason } : {}),
        ...(botId ? { botId } : {}),
        includeResolved,
        ...(limit !== undefined ? { limit } : {}),
      });
      return context.json(result);
    } catch (error) {
      return handleActionCardError(context, error);
    }
  });

  // GET /api/action-cards/stream
  app.get("/stream", async (context) => {
    const ownerUserId = context.var.actor.id;
    const signal = context.req.raw.signal;

    let closed = false;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null =
      null;
    const queued: Uint8Array[] = [];
    const preSnapshotEvents: ActionCardEvent[] = [];
    let snapshotReady = false;
    let unsubscribe = () => {};

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      unsubscribe();
      signal.removeEventListener("abort", cleanup);
      if (controllerRef) {
        try {
          controllerRef.close();
        } catch {
          // Stream may already be closed or cancelled.
        }
        controllerRef = null;
      }
    };

    const enqueueEvent = (event: ActionCardEvent) => {
      if (closed) return;
      const frame = sseEncoder.encode(
        `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      );
      if (!controllerRef) {
        if (queued.length >= MAX_PENDING_SSE_FRAMES) {
          cleanup();
          return;
        }
        queued.push(frame);
        return;
      }
      if (
        controllerRef.desiredSize !== null &&
        controllerRef.desiredSize <= 0
      ) {
        cleanup();
        return;
      }
      try {
        controllerRef.enqueue(frame);
      } catch {
        cleanup();
      }
    };

    try {
      unsubscribe = deps.events.subscribe(ownerUserId, (event) => {
        if (closed) return;
        if (!snapshotReady) {
          if (preSnapshotEvents.length < MAX_PENDING_SSE_FRAMES) {
            preSnapshotEvents.push(event);
          }
          return;
        }
        enqueueEvent(event);
      });
    } catch (error) {
      cleanup();
      return handleActionCardError(context, error);
    }

    let summary: AwaySummaryCounts;
    try {
      const snapshot = await deps.store.listForOwner(ownerUserId, { limit: 1 });
      summary = snapshot.summary;
    } catch (error) {
      cleanup();
      return handleActionCardError(context, error);
    }

    snapshotReady = true;
    for (const buffered of preSnapshotEvents.splice(0)) {
      enqueueEvent(buffered);
    }

    const stream = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          controllerRef = controller;
          if (closed || signal.aborted) {
            cleanup();
            return;
          }
          const connectedEvent: ActionCardEvent = {
            type: "card.connected",
            summary,
          };
          try {
            controller.enqueue(
              sseEncoder.encode(
                `event: card.connected\ndata: ${JSON.stringify(connectedEvent)}\n\n`,
              ),
            );
          } catch {
            cleanup();
            return;
          }

          for (const frame of queued.splice(0)) {
            if (closed) return;
            if (
              controller.desiredSize !== null &&
              controller.desiredSize <= 0
            ) {
              cleanup();
              return;
            }
            try {
              controller.enqueue(frame);
            } catch {
              cleanup();
              return;
            }
          }

          if (closed || signal.aborted) {
            cleanup();
            return;
          }

          pingTimer = setInterval(() => {
            if (closed) return;
            if (
              controller.desiredSize !== null &&
              controller.desiredSize <= 0
            ) {
              cleanup();
              return;
            }
            try {
              controller.enqueue(sseEncoder.encode(": ping\n\n"));
            } catch {
              cleanup();
            }
          }, keepaliveMs);

          signal.addEventListener("abort", cleanup, { once: true });
        },
        cancel() {
          cleanup();
        },
      },
      new CountQueuingStrategy({ highWaterMark: MAX_PENDING_SSE_FRAMES }),
    );

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      },
    });
  });

  const mutationBodyLimit = bodyLimit({
    maxSize: MAX_MUTATION_BODY_BYTES,
    onError: (context) =>
      context.json({ error: "Request body exceeds 16 KiB limit." }, 413),
  });

  // POST /api/action-cards/:id/resolve
  app.post("/:id/resolve", mutationBodyLimit, async (context) => {
    context.header("Cache-Control", "no-store");
    const ownerUserId = context.var.actor.id;
    const cardId = context.req.param("id") ?? "";
    const rawBody: unknown = await context.req.json().catch(() => null);
    const parsed = ResolveActionCardInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return context.json(
        { error: issue?.message ?? "Invalid resolution payload." },
        400,
      );
    }

    try {
      const existing = await deps.store.getForOwner(ownerUserId, cardId);
      if (!existing) {
        return context.json(
          { error: `Action card ${cardId} was not found.` },
          404,
        );
      }

      const hookResult = deps.onResolve
        ? await deps.onResolve({
            ownerUserId,
            card: existing,
            resolution: parsed.data,
          })
        : undefined;

      const card =
        hookResult?.card ??
        (await deps.store.resolveCard(ownerUserId, cardId, parsed.data));
      deps.events.publish(ownerUserId, {
        type:
          card.status === "done"
            ? "card.resolved"
            : parsed.data.outcome === "undo"
              ? "card.updated"
              : "card.resolved",
        card,
      });
      return context.json({ card });
    } catch (error) {
      return handleActionCardError(context, error);
    }
  });

  // POST /api/action-cards/:id/steer
  app.post("/:id/steer", mutationBodyLimit, async (context) => {
    context.header("Cache-Control", "no-store");
    const ownerUserId = context.var.actor.id;
    const cardId = context.req.param("id") ?? "";
    const rawBody: unknown = await context.req.json().catch(() => null);
    const parsed = SteerActionCardInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return context.json(
        { error: issue?.message ?? "Invalid steer payload." },
        400,
      );
    }

    try {
      const card = await deps.store.getForOwner(ownerUserId, cardId);
      if (!card) {
        return context.json(
          { error: `Action card ${cardId} was not found.` },
          404,
        );
      }

      const steerId = `steer_${randomUUID()}`;
      const prompt = parsed.data.prompt;

      deps.events.publish(ownerUserId, {
        type: "card.steer.start",
        cardId: card.id,
        steerId,
        prompt,
      });

      const dispatcher = deps.dispatchSteer;
      if (dispatcher) {
        void (async () => {
          let streamedText = "";
          try {
            const result = await dispatcher({
              ownerUserId,
              card,
              prompt,
              steerId,
              emitDelta: (delta) => {
                if (!delta) return;
                streamedText += delta;
                deps.events.publish(ownerUserId, {
                  type: "card.steer.delta",
                  cardId: card.id,
                  steerId,
                  delta,
                });
              },
            });
            deps.events.publish(ownerUserId, {
              type: "card.steer.done",
              cardId: card.id,
              steerId,
              text: result.text || streamedText,
            });
          } catch (error) {
            deps.events.publish(ownerUserId, {
              type: "card.steer.done",
              cardId: card.id,
              steerId,
              text: streamedText,
              error: sanitizeRunError(
                error instanceof Error ? error.message : String(error),
              ),
            });
          }
        })();
      } else {
        queueMicrotask(() => {
          deps.events.publish(ownerUserId, {
            type: "card.steer.done",
            cardId: card.id,
            steerId,
            text: "",
          });
        });
      }

      return context.json({ ok: true, steerId, cardId: card.id }, 202);
    } catch (error) {
      return handleActionCardError(context, error);
    }
  });

  return app;
}
