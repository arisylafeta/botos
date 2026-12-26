import type { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import {
  type ArtifactRouteDeps,
  type ArtifactScopeResolver,
  handleArtifactError,
  POSITIVE_INT_RE,
  readArtifactJsonBody,
} from "./route-helpers";

export function registerArtifactCollectionRoutes(
  app: Hono<{ Variables: AppVariables }>,
  deps: ArtifactRouteDeps,
  scopeOf: ArtifactScopeResolver,
): void {
  app.post("/:id/collections", async (context) => {
    const artifactId = context.req.param("id");
    const raw = await readArtifactJsonBody(context);
    if (!raw) return context.json({ error: "Invalid JSON body." }, 400);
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

  app.get("/:id/collections/:name/records", async (context) => {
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
        try {
          filter = JSON.parse(filterRaw) as Record<string, unknown>;
        } catch {
          return context.json(
            { error: "filter query parameter must be valid JSON." },
            400,
          );
        }
      }

      const sort = context.req.query("sort") || undefined;
      const order = context.req.query("order") as "asc" | "desc" | undefined;
      const cursor = context.req.query("cursor") || undefined;
      return context.json(
        await deps.store.listRecords(scopeOf(context), artifactId, name, {
          ...(limit !== undefined ? { limit } : {}),
          ...(filter !== undefined ? { filter } : {}),
          ...(sort !== undefined ? { sort } : {}),
          ...(order !== undefined ? { order } : {}),
          ...(cursor !== undefined ? { cursor } : {}),
        }),
      );
    } catch (error) {
      return handleArtifactError(context, error);
    }
  });

  app.post("/:id/collections/:name/records", async (context) => {
    const artifactId = context.req.param("id");
    const name = context.req.param("name");
    const raw = await readArtifactJsonBody(context);
    if (!raw) return context.json({ error: "Invalid JSON body." }, 400);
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

  app.patch("/:id/collections/:name/records/:recordId", async (context) => {
    const artifactId = context.req.param("id");
    const name = context.req.param("name");
    const recordId = context.req.param("recordId");
    const raw = await readArtifactJsonBody(context);
    if (!raw) return context.json({ error: "Invalid JSON body." }, 400);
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

  app.delete("/:id/collections/:name/records/:recordId", async (context) => {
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
}
