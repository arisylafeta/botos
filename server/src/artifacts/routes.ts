import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "../chat/types";
import type { ArtifactKind, ArtifactVisibility } from "../db/schema/artifacts";
import { DEFAULT_ORGANIZATION_ID } from "../v2/org";
import { registerArtifactCollectionRoutes } from "./collection-routes";
import { mintSignedArtifactFrameUrl } from "./frame";
import {
  type ArtifactContext,
  type ArtifactRouteDeps,
  createArtifactEventsHandler,
  createSignedFrameHandler,
  DEFAULT_SSE_KEEPALIVE_MS,
  handleArtifactError,
  POSITIVE_INT_RE,
  readArtifactJsonBody,
} from "./route-helpers";
import type { ArtifactEditPatch, ArtifactScope } from "./types";

export type { ArtifactRouteDeps } from "./route-helpers";

const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export function createArtifactRoutes(deps: ArtifactRouteDeps) {
  const app = new Hono<{ Variables: AppVariables }>();
  const keepaliveMs = deps.keepaliveMs ?? DEFAULT_SSE_KEEPALIVE_MS;
  const resolveOrg =
    deps.resolveOrganizationId ?? (() => DEFAULT_ORGANIZATION_ID);
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const scopeOf = (context: ArtifactContext): ArtifactScope => ({
    organizationId: resolveOrg(context),
    actorUserId: context.var.actor.id,
  });

  // 1. Dedicated signed HTTP frame route (mounted BEFORE requireUser for opaque-origin iframes).
  app.get("/:id/frame/:version", createSignedFrameHandler(deps, nowSeconds));

  // 2. All remaining artifact routes require auth + CSRF header on mutations + no-store caching.
  app.use("*", deps.requireUser);
  app.use("*", async (context, next) => {
    if (
      MUTATING_METHODS.has(context.req.method) &&
      context.req.header(CHAT_CSRF_HEADER) !== CHAT_CSRF_VALUE
    ) {
      return context.json({ error: "Invalid artifact request." }, 403);
    }
    context.header("Cache-Control", "no-store");
    await next();
  });

  app.get("/", async (context) => {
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

  app.post("/", async (context) => {
    const raw = await readArtifactJsonBody(context);
    if (!raw) return context.json({ error: "Invalid JSON body." }, 400);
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

  app.get("/:id", async (context) => {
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
      if (!artifact) return context.json({ error: "Artifact not found." }, 404);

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
        return context.redirect(
          pinnedChannelId
            ? `/channel/${encodeURIComponent(pinnedChannelId)}`
            : "/",
          302,
        );
      }
      return context.json({ artifact });
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  app.patch("/:id", async (context) => {
    const artifactId = context.req.param("id");
    const raw = await readArtifactJsonBody(context);
    if (!raw) return context.json({ error: "Invalid JSON body." }, 400);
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

  app.post("/:id/frame-url", async (context) => {
    const artifactId = context.req.param("id");
    const raw = await readArtifactJsonBody(context, {});
    if (!raw) return context.json({ error: "Invalid JSON body." }, 400);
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
      if (!artifact) return context.json({ error: "Artifact not found." }, 404);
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

  app.post("/:id/versions", async (context) => {
    const artifactId = context.req.param("id");
    const raw = await readArtifactJsonBody(context);
    if (!raw) return context.json({ error: "Invalid JSON body." }, 400);
    try {
      const hasEdits = raw.edits !== undefined;
      if (hasEdits === (raw.sourceText !== undefined)) {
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

  app.patch("/:id/state", async (context) => {
    const artifactId = context.req.param("id");
    const raw = await readArtifactJsonBody(context);
    if (!raw) return context.json({ error: "Invalid JSON body." }, 400);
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

  app.post("/:id/errors", async (context) => {
    const artifactId = context.req.param("id");
    const raw = await readArtifactJsonBody(context);
    if (!raw) return context.json({ error: "Invalid JSON body." }, 400);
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

  app.post("/:id/pin", async (context) => {
    const artifactId = context.req.param("id");
    const raw = await readArtifactJsonBody(context);
    if (!raw) return context.json({ error: "Invalid JSON body." }, 400);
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

  app.delete("/:id/pin/:channelId", async (context) => {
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

  registerArtifactCollectionRoutes(app, deps, scopeOf);
  app.get(
    "/:id/events",
    createArtifactEventsHandler(deps, scopeOf, keepaliveMs),
  );
  return app;
}
