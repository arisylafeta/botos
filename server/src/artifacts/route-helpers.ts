import type { Context, MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import { DEFAULT_ORGANIZATION_ID } from "../v2/org";
import {
  type ArtifactEvent,
  type ArtifactEventHub,
  ArtifactSubscriberLimitError,
} from "./events";
import {
  ARTIFACT_FRAME_HEADERS,
  injectSupabotsBridge,
  verifyArtifactFrameSignature,
} from "./frame";
import {
  ArtifactConflictError,
  ArtifactForbiddenError,
  ArtifactLimitError,
  ArtifactNotFoundError,
  ArtifactPayloadTooLargeError,
  type ArtifactScope,
  type ArtifactStore,
  ArtifactValidationError,
} from "./types";

export const DEFAULT_SSE_KEEPALIVE_MS = 8_000;
export const POSITIVE_INT_RE = /^[1-9]\d*$/;
export const NON_NEG_INT_RE = /^\d+$/;
const MAX_PENDING_SSE_FRAMES = 64;
const sseEncoder = new TextEncoder();

export type ArtifactContext = Context<{ Variables: AppVariables }>;
export type ArtifactScopeResolver = (context: ArtifactContext) => ArtifactScope;

export type ArtifactRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  store: ArtifactStore;
  events: ArtifactEventHub;
  frameSigningSecret: string;
  keepaliveMs?: number;
  resolveOrganizationId?: (context: ArtifactContext) => string;
  nowSeconds?: () => number;
};

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export async function readArtifactJsonBody(
  context: ArtifactContext,
  fallback: unknown = null,
): Promise<Record<string, unknown> | null> {
  const raw: unknown = await context.req.json().catch(() => fallback);
  return isPlainRecord(raw) ? raw : null;
}

export function handleArtifactError(
  context: ArtifactContext,
  error: unknown,
): Response {
  if (error instanceof ArtifactNotFoundError)
    return context.json({ error: error.message }, 404);
  if (error instanceof ArtifactForbiddenError)
    return context.json({ error: error.message }, 403);
  if (error instanceof ArtifactValidationError)
    return context.json({ error: error.message }, 400);
  if (error instanceof ArtifactPayloadTooLargeError)
    return context.json({ error: error.message }, 413);
  if (error instanceof ArtifactLimitError)
    return context.json({ error: error.message }, 422);
  if (error instanceof ArtifactConflictError)
    return context.json({ error: error.message, current: error.current }, 409);
  if (error instanceof ArtifactSubscriberLimitError)
    return context.json({ error: error.message }, 429);
  throw error;
}

export function createSignedFrameHandler(
  deps: ArtifactRouteDeps,
  nowSeconds: () => number,
) {
  const noStore = { "Cache-Control": "no-store" };
  return async (context: ArtifactContext): Promise<Response> => {
    const artifactId = context.req.param("id") ?? "";
    const versionRaw = context.req.param("version") ?? "";
    if (!artifactId.trim() || !POSITIVE_INT_RE.test(versionRaw)) {
      return context.json(
        { error: "Invalid artifact frame request." },
        400,
        noStore,
      );
    }
    const version = Number.parseInt(versionRaw, 10);
    const sig = context.req.query("sig");
    const expRaw = context.req.query("exp") ?? "";
    const ch = context.req.query("ch") ?? "";
    const uid = context.req.query("uid") ?? "";
    const org = context.req.query("org") ?? DEFAULT_ORGANIZATION_ID;

    if (!NON_NEG_INT_RE.test(expRaw)) {
      return context.json(
        { error: "Invalid or expired frame signature." },
        403,
        noStore,
      );
    }
    const verified = verifyArtifactFrameSignature(
      {
        artifactId,
        version,
        organizationId: org,
        actorId: uid,
        channelNonce: ch,
        exp: Number.parseInt(expRaw, 10),
        sig,
      },
      deps.frameSigningSecret,
      nowSeconds(),
    );
    if (!verified.valid) {
      return context.json(
        { error: "Invalid or expired frame signature." },
        403,
        noStore,
      );
    }

    // Re-check live ACL against Postgres on every frame load so revoked/private artifacts fail closed.
    const versionRow = await deps.store.getVersionSource(
      { organizationId: org, actorUserId: uid },
      artifactId,
      version,
    );
    if (!versionRow) {
      return context.json({ error: "Artifact not found." }, 404, noStore);
    }

    const html = injectSupabotsBridge(versionRow.sourceText, {
      artifactId,
      version,
      channelNonce: ch,
    });
    return new Response(html, {
      status: 200,
      headers: { ...ARTIFACT_FRAME_HEADERS },
    });
  };
}

export function createArtifactEventsHandler(
  deps: ArtifactRouteDeps,
  scopeOf: ArtifactScopeResolver,
  keepaliveMs: number,
) {
  return async (context: ArtifactContext): Promise<Response> => {
    const artifactId = context.req.param("id") ?? "";
    const scope = scopeOf(context);
    const signal = context.req.raw.signal;
    let closed = false;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null =
      null;
    let ownerUserId: string | null = null;
    const preSnapshotEvents: ArtifactEvent[] = [];
    const queued: Uint8Array[] = [];
    let unsubscribe = () => {};

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(pingTimer);
      signal.removeEventListener("abort", cleanup);
      unsubscribe();
      try {
        controllerRef?.close();
      } catch {}
      controllerRef = null;
    };

    const pushFrame = (
      controller: ReadableStreamDefaultController<Uint8Array>,
      frame: Uint8Array,
    ): boolean => {
      if (
        closed ||
        (controller.desiredSize !== null && controller.desiredSize <= 0)
      ) {
        cleanup();
        return false;
      }
      try {
        controller.enqueue(frame);
        return true;
      } catch {
        cleanup();
        return false;
      }
    };

    const isRevokedEvent = (event: ArtifactEvent): boolean =>
      event.type === "artifact.deleted" ||
      (event.type === "artifact.updated" &&
        event.visibility === "private" &&
        ownerUserId !== null &&
        scope.actorUserId !== ownerUserId);

    const enqueueEvent = (event: ArtifactEvent) => {
      if (closed) return;
      if (ownerUserId === null) {
        if (preSnapshotEvents.length >= MAX_PENDING_SSE_FRAMES) cleanup();
        else preSnapshotEvents.push(event);
        return;
      }
      if (isRevokedEvent(event)) {
        cleanup();
        return;
      }
      const frame = sseEncoder.encode(`data: ${JSON.stringify(event)}\n\n`);
      if (!controllerRef) {
        if (queued.length >= MAX_PENDING_SSE_FRAMES) cleanup();
        else queued.push(frame);
        return;
      }
      pushFrame(controllerRef, frame);
    };

    // Subscribe BEFORE reading the snapshot to eliminate the subscribe/read race window.
    try {
      unsubscribe = deps.events.subscribe(artifactId, enqueueEvent);
    } catch (error) {
      return handleArtifactError(context, error);
    }

    let artifact: Awaited<ReturnType<ArtifactStore["getArtifact"]>>;
    try {
      artifact = await deps.store.getArtifact(scope, artifactId);
    } catch (error) {
      cleanup();
      return handleArtifactError(context, error);
    }
    if (!artifact) {
      cleanup();
      return context.json({ error: "Artifact not found." }, 404);
    }

    ownerUserId = artifact.ownerUserId;
    for (const buffered of preSnapshotEvents.splice(0)) {
      if (isRevokedEvent(buffered)) {
        cleanup();
        return context.json({ error: "Artifact not found." }, 404);
      }
      enqueueEvent(buffered);
    }

    const stream = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          controllerRef = controller;
          const connectedFrame = sseEncoder.encode(
            `data: ${JSON.stringify({
              type: "artifact.connected",
              artifactId,
              latestVersion: artifact.latestVersion,
              revision: artifact.stateRevision,
            })}\n\n`,
          );
          if (!pushFrame(controller, connectedFrame)) return;
          for (const frame of queued.splice(0)) {
            if (!pushFrame(controller, frame)) return;
          }
          if (closed || signal.aborted) {
            cleanup();
            return;
          }
          pingTimer = setInterval(() => {
            pushFrame(controller, sseEncoder.encode(": ping\n\n"));
          }, keepaliveMs);
          signal.addEventListener("abort", cleanup, { once: true });
        },
        cancel: cleanup,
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
  };
}
