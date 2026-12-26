import {
  listBuiltinBackgroundAgentManifests,
  parseOrAdaptBackgroundAgentManifest,
} from "@openbot/shared/background-agents";
import {
  ImportRequestSchema,
  MAX_BODY_BYTES,
  REGISTRY_FETCH_TIMEOUT_MS,
  ResponseTooLargeError,
  readBoundedResponseBytes,
  readJsonBody,
} from "../runtime/route-helpers";
import {
  type BgMiddleware,
  type BgRouteApp,
  type BgRouteContext,
  isRecord,
  parseBodyOrThrow,
  withRouteErrors,
} from "./shared";

/** Registers built-in manifest catalog, registry import, and local CLI detection routes. */
export function registerRegistryRoutes(app: BgRouteApp, ctx: BgRouteContext) {
  const {
    deps,
    limitBody,
    adminGuardedFetch,
    fetchPinnedOfficialUrl,
    resolveDetectedLocalClis,
  } = ctx;

  app.get("/registry", deps.requireUser, (context) => {
    const manifests = listBuiltinBackgroundAgentManifests();
    return context.json({
      schemaVersion: 1,
      count: manifests.length,
      manifests,
    });
  });

  app.post(
    "/registry/import",
    deps.requireUser,
    limitBody,
    withRouteErrors(async (context) => {
      const actor = context.var.actor;
      const { url, agentId, manifest } = parseBodyOrThrow(
        ImportRequestSchema,
        await readJsonBody(context),
        "Invalid import payload.",
      );
      let candidate: unknown = manifest;

      if (url !== undefined) {
        const response =
          actor.role === "admin"
            ? await adminGuardedFetch(url, {
                method: "GET",
                headers: { Accept: "application/json" },
                signal: AbortSignal.timeout(REGISTRY_FETCH_TIMEOUT_MS),
              })
            : await fetchPinnedOfficialUrl(url);

        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return context.json(
            { error: `Registry URL returned HTTP ${response.status}.` },
            502,
          );
        }

        let rawBytes: Uint8Array;
        try {
          rawBytes = await readBoundedResponseBytes(response, MAX_BODY_BYTES);
        } catch (err) {
          if (err instanceof ResponseTooLargeError) {
            return context.json({ error: err.message }, 413);
          }
          throw err;
        }
        try {
          candidate = JSON.parse(new TextDecoder().decode(rawBytes));
        } catch {
          return context.json(
            { error: "Fetched registry response is not valid JSON." },
            422,
          );
        }

        if (
          isRecord(candidate) &&
          !Array.isArray(candidate) &&
          Array.isArray(candidate.agents)
        ) {
          const list: unknown[] = candidate.agents;
          if (agentId) {
            const matched = list.find(
              (entry) => isRecord(entry) && entry.id === agentId,
            );
            if (!matched) {
              return context.json(
                {
                  error: `Manifest "${agentId}" was not found in that registry.`,
                },
                404,
              );
            }
            candidate = matched;
          } else {
            const adapted: unknown[] = [];
            for (const entry of list) {
              const res = parseOrAdaptBackgroundAgentManifest(entry);
              if (res.ok) adapted.push(res.manifest);
            }
            return context.json({
              valid: true,
              source: "registry_index",
              count: adapted.length,
              manifests: adapted,
            });
          }
        }
      }

      const result = parseOrAdaptBackgroundAgentManifest(candidate);
      if (!result.ok) {
        return context.json({ error: result.error }, 422);
      }
      return context.json({
        valid: true,
        adaptedFromAcp: result.adaptedFromAcp,
        manifest: result.manifest,
      });
    }),
  );

  const detectLocal = (forceRescan: boolean) =>
    withRouteErrors(async (context) =>
      context.json(
        await resolveDetectedLocalClis(context.var.actor, { forceRescan }),
      ),
    );

  const detectLocalOriginGuard: BgMiddleware = async (context, next) => {
    if (deps.originGuard) return deps.originGuard(context, next);
    await next();
  };

  app.get("/detect-local", deps.requireUser, detectLocal(false));
  app.post(
    "/detect-local",
    detectLocalOriginGuard,
    deps.requireUser,
    detectLocal(true),
  );
}
