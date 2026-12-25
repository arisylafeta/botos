import { RAW_BUILTIN_BACKGROUND_AGENT_MANIFESTS } from "./registry/index";
import {
  type BackgroundAgentManifest,
  BackgroundAgentManifestSchema,
} from "./schema";

export * from "./schema";

/**
 * Validated, immutable catalog of all built-in 1-file OSS Background Agent manifests.
 * Loaded statically from the generated barrel so server/Bun and browser/Vite bundles
 * share a single source of truth.
 */
export const BUILTIN_BACKGROUND_AGENT_MANIFESTS: readonly BackgroundAgentManifest[] =
  Object.freeze(
    RAW_BUILTIN_BACKGROUND_AGENT_MANIFESTS.map((raw) =>
      BackgroundAgentManifestSchema.parse(raw),
    ),
  );

export const BUILTIN_BACKGROUND_AGENT_BY_ID: ReadonlyMap<
  string,
  BackgroundAgentManifest
> = new Map(
  BUILTIN_BACKGROUND_AGENT_MANIFESTS.map((manifest) => [manifest.id, manifest]),
);

export function listBuiltinBackgroundAgentManifests(): readonly BackgroundAgentManifest[] {
  return BUILTIN_BACKGROUND_AGENT_MANIFESTS;
}

export function getBuiltinBackgroundAgentManifest(
  id: string,
): BackgroundAgentManifest | undefined {
  return BUILTIN_BACKGROUND_AGENT_BY_ID.get(id);
}
