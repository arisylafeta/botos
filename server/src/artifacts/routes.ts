import { type Context, Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "../chat/types";
import type { ArtifactKind, ArtifactVisibility } from "../db/schema/artifacts";
import { DEFAULT_ORGANIZATION_ID } from "../v2/org";
import {
  type ArtifactEvent,
  type ArtifactEventHub,
  ArtifactSubscriberLimitError,
} from "./events";
import {
  ARTIFACT_FRAME_HEADERS,
  injectSupabotsBridge,
  mintSignedArtifactFrameUrl,
  verifyArtifactFrameSignature,
} from "./frame";
import {
  ArtifactConflictError,
  type ArtifactEditPatch,
  ArtifactForbiddenError,
  ArtifactLimitError,
  ArtifactNotFoundError,
  ArtifactPayloadTooLargeError,
  type ArtifactScope,
  type ArtifactStore,
  ArtifactValidationError,
} from "./store";

const DEFAULT_SSE_KEEPALIVE_MS = 8_000;
const sseEncoder = new TextEncoder();
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const NON_NEG_INT_RE = /^\d+$/;
const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export type ArtifactRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  store: ArtifactStore;
  events: ArtifactEventHub;
  frameSigningSecret: string;
  keepaliveMs?: number;
  /** Resolves the caller's organization ID; defaults to `"default"`. */
  resolveOrganizationId?: (
    context: Context<{ Variables: AppVariables }>,
  ) => string;
  /** Injectable clock (seconds) for testing expiry behavior. */
  nowSeconds?: () => number;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function handleArtifactError(
  context: Context<{ Variables: AppVariables }>,
  error: unknown,
): Response {
  if (error instanceof ArtifactNotFoundError) {
    return context.json({ error: error.message }, 404);
  }
  if (error instanceof ArtifactForbiddenError) {
    return context.json({ error: error.message }, 403);
  }
  if (error instanceof ArtifactValidationError) {
    return context.json({ error: error.message }, 400);
  }
  if (error instanceof ArtifactPayloadTooLargeError) {
    return context.json({ error: error.message }, 413);
  }
  if (error instanceof ArtifactLimitError) {
    return context.json({ error: error.message }, 422);
  }
  if (error instanceof ArtifactConflictError) {
    return context.json({ error: error.message, current: error.current }, 409);
  }
  if (error instanceof ArtifactSubscriberLimitError) {
    return context.json({ error: error.message }, 429);
  }
  throw error;
}

export function createArtifactRoutes(deps: ArtifactRouteDeps) {
  const app = new Hono<{ Variables: AppVariables }>();
  const keepaliveMs = deps.keepaliveMs ?? DEFAULT_SSE_KEEPALIVE_MS;
  const resolveOrg =
    deps.resolveOrganizationId ?? (() => DEFAULT_ORGANIZATION_ID);
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));

  const scopeOf = (
    context: Context<{ Variables: AppVariables }>,
  ): ArtifactScope => ({
    organizationId: resolveOrg(context),
    actorUserId: context.var.actor.id,
  });

  // 1. Dedicated signed HTTP frame route (mounted BEFORE requireUser so opaque-origin
  //    sandboxed iframes without cookies load using the short-lived HMAC signature).
  app.get("/:id/frame/:version", async (context) => {
    const artifactId = context.req.param("id") ?? "";
    const versionRaw = context.req.param("version") ?? "";
    if (!artifactId.trim() || !POSITIVE_INT_RE.test(versionRaw)) {
      return context.json({ error: "Invalid artifact frame request." }, 400, {
        "Cache-Control": "no-store",
      });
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
        { "Cache-Control": "no-store" },
      );
    }
    const exp = Number.parseInt(expRaw, 10);

    const verified = verifyArtifactFrameSignature(
      {
        artifactId,
        version,
        organizationId: org,
        actorId: uid,
        channelNonce: ch,
        exp,
        sig,
      },
      deps.frameSigningSecret,
      nowSeconds(),
    );
    if (!verified.valid) {
      return context.json(
        { error: "Invalid or expired frame signature." },
        403,
        { "Cache-Control": "no-store" },
      );
    }

    // Re-check live ACL against Postgres on every frame load so revoked/private artifacts fail closed.
    const versionRow = await deps.store.getVersionSource(
      { organizationId: org, actorUserId: uid },
      artifactId,
      version,
    );
    if (!versionRow) {
      return context.json({ error: "Artifact not found." }, 404, {
        "Cache-Control": "no-store",
      });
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
  });

  // 2. All remaining artifact routes require an authenticated user.
  app.use("*", deps.requireUser);

  // 3. Enforce CSRF header (`x-botos-chat: 1`) on every mutating route.
  app.use("*", async (context, next) => {
    if (
      MUTATING_METHODS.has(context.req.method) &&
      context.req.header(CHAT_CSRF_HEADER) !== CHAT_CSRF_VALUE
    ) {
      return context.json({ error: "Invalid artifact request." }, 403);
    }
    await next();
  });

  // GET /api/artifacts
  app.get("/", async (context) => {
    context.header("Cache-Control", "no-store");
    try {
      const kindRaw = context.req.query("kind");
      const channelId = context.req.query("channelId") || undefined;
      const includeArchived = context.req.query("includeArchived") === "true";
      const limitRaw = context.req.query("limit");
      const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
      if (
        limitRaw !== undefined &&
        (!Number.isInteger(limit) || (limit ?? 0) < 1)
      ) {
        return context.json({ error: "Invalid limit parameter." }, 400);
      }

      const artifacts = await deps.store.listArtifacts(scopeOf(context), {
        ...(kindRaw ? { kind: kindRaw as ArtifactKind } : {}),
        ...(channelId ? { channelId } : {}),
        includeArchived,
        ...(limit !== undefined ? { limit } : {}),
      });
      return context.json({ artifacts });
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // POST /api/artifacts
  app.post("/", async (context) => {
    context.header("Cache-Control", "no-store");
    const raw: unknown = await context.req.json().catch(() => null);
    if (!isPlainRecord(raw)) {
      return context.json({ error: "Invalid JSON body." }, 400);
    }
    try {
      const artifact = await deps.store.createArtifact(scopeOf(context), {
        kind: raw.kind as ArtifactKind,
        title: raw.title as string,
        icon: raw.icon as string | null | undefined,
        visibility: raw.visibility as ArtifactVisibility | undefined,
        sourceText: raw.sourceText as string,
        state: raw.state as Record<string, unknown> | undefined,
        collections: raw.collections as
          | Array<{
              name: string;
              label: string;
              schema?: Record<string, unknown>;
            }>
          | undefined,
        originChannelId: raw.originChannelId as string | null | undefined,
        originBotId: raw.originBotId as string | null | undefined,
        pinToChannel: Boolean(raw.pinToChannel),
      });
      return context.json({ artifact }, 201);
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // GET /api/artifacts/:id
  app.get("/:id", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const versionRaw = context.req.query("version");
    let version: number | undefined;
    if (versionRaw !== undefined) {
      if (!POSITIVE_INT_RE.test(versionRaw)) {
        return context.json({ error: "Invalid version parameter." }, 400);
      }
      version = Number.parseInt(versionRaw, 10);
    }

    try {
      const artifact = await deps.store.getArtifact(
        scopeOf(context),
        artifactId,
        version !== undefined ? { version } : {},
      );
      if (!artifact) {
        return context.json({ error: "Artifact not found." }, 404);
      }

      // Redirect browser document navigations cleanly into the pinned channel instead of dumping raw JSON.
      const accept = (context.req.header("accept") ?? "").toLowerCase();
      const secFetchDest = (
        context.req.header("sec-fetch-dest") ?? ""
      ).toLowerCase();
      if (
        accept.includes("text/html") &&
        !accept.includes("application/json") &&
        (secFetchDest === "" || secFetchDest === "document")
      ) {
        const pinnedChannelId = await deps.store
          .getPinnedChannelId?.(scopeOf(context), artifact.id)
          .catch(() => null);
        const target = pinnedChannelId
          ? `/channel/${encodeURIComponent(pinnedChannelId)}`
          : "/";
        return context.redirect(target, 302);
      }

      return context.json({ artifact });
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // PATCH /api/artifacts/:id
  app.patch("/:id", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const raw: unknown = await context.req.json().catch(() => null);
    if (!isPlainRecord(raw)) {
      return context.json({ error: "Invalid JSON body." }, 400);
    }
    try {
      const artifact = await deps.store.updateArtifactMetadata(
        scopeOf(context),
        artifactId,
        {
          ...(raw.title !== undefined ? { title: raw.title as string } : {}),
          ...(raw.icon !== undefined
            ? { icon: raw.icon as string | null }
            : {}),
          ...(raw.visibility !== undefined
            ? { visibility: raw.visibility as ArtifactVisibility }
            : {}),
          ...(raw.archived !== undefined
            ? { archived: Boolean(raw.archived) }
            : {}),
        },
      );
      deps.events.publish(artifactId, {
        type: "artifact.updated",
        artifactId,
        title: artifact.title,
        icon: artifact.icon,
        visibility: artifact.visibility,
        archivedAt: artifact.archivedAt,
        updatedAt: artifact.updatedAt,
      });
      return context.json({ artifact });
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // POST /api/artifacts/:id/frame-url
  app.post("/:id/frame-url", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const raw: unknown = await context.req.json().catch(() => ({}));
    if (!isPlainRecord(raw)) {
      return context.json({ error: "Invalid JSON body." }, 400);
    }

    const scope = scopeOf(context);
    try {
      const requestedVersion =
        raw.version !== undefined ? Number(raw.version) : undefined;
      if (
        requestedVersion !== undefined &&
        (!Number.isInteger(requestedVersion) || requestedVersion < 1)
      ) {
        return context.json({ error: "Invalid version parameter." }, 400);
      }

      const artifact = await deps.store.getArtifact(
        scope,
        artifactId,
        requestedVersion !== undefined ? { version: requestedVersion } : {},
      );
      if (!artifact) {
        return context.json({ error: "Artifact not found." }, 404);
      }

      const ttlSeconds =
        typeof raw.ttlSeconds === "number" && Number.isFinite(raw.ttlSeconds)
          ? raw.ttlSeconds
          : undefined;
      const minted = mintSignedArtifactFrameUrl({
        artifactId,
        version: artifact.version,
        organizationId: scope.organizationId,
        actorId: scope.actorUserId,
        secret: deps.frameSigningSecret,
        ...(ttlSeconds !== undefined ? { ttlSeconds } : {}),
        nowSeconds: nowSeconds(),
      });

      return context.json({
        url: minted.url,
        nonce: minted.nonce,
        expiresAt: minted.expiresAt,
        version: artifact.version,
      });
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // POST /api/artifacts/:id/versions
  app.post("/:id/versions", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const raw: unknown = await context.req.json().catch(() => null);
    if (!isPlainRecord(raw)) {
      return context.json({ error: "Invalid JSON body." }, 400);
    }

    try {
      const hasEdits = raw.edits !== undefined;
      const hasSource = raw.sourceText !== undefined;
      if (hasEdits === hasSource) {
        return context.json(
          { error: 'Provide either "sourceText" or "edits" (not both).' },
          400,
        );
      }

      const result = await deps.store.createVersion(
        scopeOf(context),
        artifactId,
        hasEdits
          ? { edits: raw.edits as ArtifactEditPatch[] }
          : { sourceText: raw.sourceText as string },
      );

      deps.events.publish(artifactId, {
        type: "artifact.version",
        artifactId,
        version: result.version,
        updatedAt: result.updatedAt,
      });

      return context.json(result, 201);
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // PATCH /api/artifacts/:id/state
  app.patch("/:id/state", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const raw: unknown = await context.req.json().catch(() => null);
    if (!isPlainRecord(raw)) {
      return context.json({ error: "Invalid JSON body." }, 400);
    }
    try {
      const result = await deps.store.patchState(scopeOf(context), artifactId, {
        patch: raw.patch as Record<string, unknown>,
        ...(raw.batchId !== undefined
          ? { batchId: raw.batchId as string }
          : {}),
      });

      if (!result.deduplicated) {
        deps.events.publish(artifactId, {
          type: "artifact.state",
          artifactId,
          revision: result.revision,
          batchId: result.batchId,
          state: result.state,
        });
      }

      return context.json(result);
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // POST /api/artifacts/:id/errors
  app.post("/:id/errors", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const raw: unknown = await context.req.json().catch(() => null);
    if (!isPlainRecord(raw)) {
      return context.json({ error: "Invalid JSON body." }, 400);
    }
    try {
      const result = await deps.store.appendError(
        scopeOf(context),
        artifactId,
        {
          message: raw.message as string,
          line: raw.line as number | null | undefined,
          col: raw.col as number | null | undefined,
          source: raw.source as string | null | undefined,
          stack: raw.stack as string | null | undefined,
        },
      );
      deps.events.publish(artifactId, {
        type: "artifact.error",
        artifactId,
        error: result.error,
        errorCount: result.count,
      });
      return context.json({ errors: result.errors, count: result.count });
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // POST /api/artifacts/:id/pin
  app.post("/:id/pin", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const raw: unknown = await context.req.json().catch(() => null);
    if (!isPlainRecord(raw)) {
      return context.json({ error: "Invalid JSON body." }, 400);
    }
    try {
      const pin = await deps.store.pinArtifact(
        scopeOf(context),
        artifactId,
        raw.channelId as string,
        typeof raw.position === "number" ? raw.position : 0,
      );
      deps.events.publish(artifactId, {
        type: "artifact.pinned",
        artifactId,
        channelId: pin.channelId,
        position: pin.position,
      });
      return context.json(pin);
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // DELETE /api/artifacts/:id/pin/:channelId
  app.delete("/:id/pin/:channelId", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const channelId = context.req.param("channelId");
    try {
      const result = await deps.store.unpinArtifact(
        scopeOf(context),
        artifactId,
        channelId,
      );
      deps.events.publish(artifactId, {
        type: "artifact.unpinned",
        artifactId,
        channelId,
      });
      return context.json(result);
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // POST /api/artifacts/:id/collections
  app.post("/:id/collections", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const raw: unknown = await context.req.json().catch(() => null);
    if (!isPlainRecord(raw)) {
      return context.json({ error: "Invalid JSON body." }, 400);
    }
    try {
      const collection = await deps.store.defineCollection(
        scopeOf(context),
        artifactId,
        {
          name: raw.name as string,
          label: raw.label as string,
          ...(raw.schema !== undefined
            ? { schema: raw.schema as Record<string, unknown> }
            : {}),
        },
      );
      deps.events.publish(artifactId, {
        type: "artifact.collection_defined",
        artifactId,
        collection,
      });
      return context.json({ collection });
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // GET /api/artifacts/:id/collections/:name/records
  app.get("/:id/collections/:name/records", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const name = context.req.param("name");
    try {
      const limitRaw = context.req.query("limit");
      let limit: number | undefined;
      if (limitRaw !== undefined) {
        if (!POSITIVE_INT_RE.test(limitRaw)) {
          return context.json({ error: "Invalid limit parameter." }, 400);
        }
        limit = Number.parseInt(limitRaw, 10);
      }

      const filterRaw = context.req.query("filter");
      let filter: Record<string, unknown> | undefined;
      if (filterRaw !== undefined && filterRaw !== "") {
        let parsed: unknown;
        try {
          parsed = JSON.parse(filterRaw);
        } catch {
          return context.json(
            { error: "filter query parameter must be valid JSON." },
            400,
          );
        }
        filter = parsed as Record<string, unknown>;
      }

      const sort = context.req.query("sort") || undefined;
      const order = context.req.query("order") as "asc" | "desc" | undefined;
      const cursor = context.req.query("cursor") || undefined;

      const result = await deps.store.listRecords(
        scopeOf(context),
        artifactId,
        name,
        {
          ...(limit !== undefined ? { limit } : {}),
          ...(filter !== undefined ? { filter } : {}),
          ...(sort !== undefined ? { sort } : {}),
          ...(order !== undefined ? { order } : {}),
          ...(cursor !== undefined ? { cursor } : {}),
        },
      );
      return context.json(result);
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // POST /api/artifacts/:id/collections/:name/records
  app.post("/:id/collections/:name/records", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const name = context.req.param("name");
    const raw: unknown = await context.req.json().catch(() => null);
    if (!isPlainRecord(raw)) {
      return context.json({ error: "Invalid JSON body." }, 400);
    }
    try {
      const record = await deps.store.insertRecord(
        scopeOf(context),
        artifactId,
        name,
        {
          data: raw.data as Record<string, unknown>,
          ...(raw.id !== undefined ? { id: raw.id as string } : {}),
        },
      );
      deps.events.publish(artifactId, {
        type: "artifact.record_changed",
        artifactId,
        collectionName: name,
        record,
      });
      return context.json({ record }, 201);
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // PATCH /api/artifacts/:id/collections/:name/records/:recordId
  app.patch("/:id/collections/:name/records/:recordId", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const name = context.req.param("name");
    const recordId = context.req.param("recordId");
    const raw: unknown = await context.req.json().catch(() => null);
    if (!isPlainRecord(raw)) {
      return context.json({ error: "Invalid JSON body." }, 400);
    }
    try {
      const record = await deps.store.updateRecord(
        scopeOf(context),
        artifactId,
        name,
        recordId,
        {
          data: raw.data as Record<string, unknown>,
          baseRevision: raw.baseRevision as number,
          merge: Boolean(raw.merge),
        },
      );
      deps.events.publish(artifactId, {
        type: "artifact.record_changed",
        artifactId,
        collectionName: name,
        record,
      });
      return context.json({ record });
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // DELETE /api/artifacts/:id/collections/:name/records/:recordId
  app.delete("/:id/collections/:name/records/:recordId", async (context) => {
    context.header("Cache-Control", "no-store");
    const artifactId = context.req.param("id");
    const name = context.req.param("name");
    const recordId = context.req.param("recordId");
    try {
      const result = await deps.store.deleteRecord(
        scopeOf(context),
        artifactId,
        name,
        recordId,
      );
      deps.events.publish(artifactId, {
        type: "artifact.record_deleted",
        artifactId,
        collectionName: name,
        recordId,
      });
      return context.json(result);
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  // GET /api/artifacts/:id/events (Live SSE stream: 8s `: ping`, 32-subscriber cap, live ACL revocation)
  app.get("/:id/events", async (context) => {
    const artifactId = context.req.param("id");
    const scope = scopeOf(context);
    const MAX_PENDING_SSE_FRAMES = 64;

    let closed = false;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null =
      null;
    let ownerUserId: string | null = null;
    const preSnapshotEvents: ArtifactEvent[] = [];
    const queued: Uint8Array[] = [];
    let unsubscribe = () => {};
    const signal = context.req.raw.signal;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(pingTimer);
      signal.removeEventListener("abort", cleanup);
      unsubscribe();
      try {
        controllerRef?.close();
      } catch {
        // Stream already closed.
      }
      controllerRef = null;
    };

    const isRevokedEvent = (event: ArtifactEvent): boolean => {
      if (event.type === "artifact.deleted") return true;
      if (
        event.type === "artifact.updated" &&
        event.visibility === "private" &&
        ownerUserId !== null &&
        scope.actorUserId !== ownerUserId
      ) {
        return true;
      }
      return false;
    };

    const enqueueEvent = (event: ArtifactEvent) => {
      if (closed) return;
      // Buffer events arriving while the initial ACL/snapshot lookup is still in flight.
      if (ownerUserId === null) {
        if (preSnapshotEvents.length >= MAX_PENDING_SSE_FRAMES) {
          cleanup();
          return;
        }
        preSnapshotEvents.push(event);
        return;
      }
      if (isRevokedEvent(event)) {
        cleanup();
        return;
      }
      const frame = sseEncoder.encode(`data: ${JSON.stringify(event)}\n\n`);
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
          try {
            controller.enqueue(connectedFrame);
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

  return app;
}
