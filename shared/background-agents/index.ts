import antigravityRaw from "./registry/antigravity/agent.json";
import claudeCodeRaw from "./registry/claude-code/agent.json";
import codexRaw from "./registry/codex/agent.json";
import cursorCliRaw from "./registry/cursor-cli/agent.json";
import factoryDroidRaw from "./registry/factory-droid/agent.json";
import geminiCliRaw from "./registry/gemini-cli/agent.json";
import gooseRaw from "./registry/goose/agent.json";
import hermesRaw from "./registry/hermes/agent.json";
import openclawRaw from "./registry/openclaw/agent.json";
import opencodeRaw from "./registry/opencode/agent.json";
import piRaw from "./registry/pi/agent.json";
import {
  type BackgroundAgentManifest,
  BackgroundAgentManifestSchema,
} from "./schema";

export * from "./schema";

const RAW_MANIFESTS: readonly unknown[] = [
  claudeCodeRaw,
  antigravityRaw,
  codexRaw,
  piRaw,
  hermesRaw,
  openclawRaw,
  opencodeRaw,
  geminiCliRaw,
  gooseRaw,
  cursorCliRaw,
  factoryDroidRaw,
];

/**
 * Validated, immutable catalog of all 11 built-in 1-file OSS Background Agent manifests.
 * Loaded statically so both server/Bun and browser/Vite bundles share one source of truth.
 */
export const BUILTIN_BACKGROUND_AGENT_MANIFESTS: readonly BackgroundAgentManifest[] =
  Object.freeze(
    RAW_MANIFESTS.map((raw) => BackgroundAgentManifestSchema.parse(raw)),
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
