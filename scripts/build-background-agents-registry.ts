#!/usr/bin/env bun
/**
 * Builds (or checks with `--check`) the generated Background Agents registry artifacts
 * from the 1-file source manifests in `shared/background-agents/registry/<id>/agent.json`:
 *
 *   1. `shared/background-agents/registry/index.ts` — static barrel for server & Vite bundles
 *   2. `shared/background-agents/registry.json`     — compiled catalog JSON
 *   3. `shared/background-agents/agent.schema.json` — Draft 2020-12 JSON Schema
 *
 * Usage:
 *   bun run scripts/build-background-agents-registry.ts
 *   bun run scripts/build-background-agents-registry.ts --check
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type BackgroundAgentManifest,
  BackgroundAgentManifestSchema,
  getBackgroundAgentManifestJsonSchema,
} from "../shared/background-agents/schema";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BG_ROOT = join(REPO_ROOT, "shared", "background-agents");
const REGISTRY_DIR = join(BG_ROOT, "registry");
const MARKS_DIR = join(REPO_ROOT, "shared", "marks");

const BARREL_PATH = join(REGISTRY_DIR, "index.ts");
const REGISTRY_JSON_PATH = join(BG_ROOT, "registry.json");
const SCHEMA_JSON_PATH = join(BG_ROOT, "agent.schema.json");

const GENERATED_BANNER =
  "// GENERATED FILE — DO NOT EDIT. Run: bun run scripts/build-background-agents-registry.ts";

function formatWithBiome(relativeFilePath: string, content: string): string {
  const biomeBin = join(REPO_ROOT, "node_modules", ".bin", "biome");
  const cmd = existsSync(biomeBin)
    ? [biomeBin, "format", "--stdin-file-path", relativeFilePath]
    : ["bunx", "biome", "format", "--stdin-file-path", relativeFilePath];
  const proc = Bun.spawnSync({
    cmd,
    cwd: REPO_ROOT,
    stdin: new TextEncoder().encode(content),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    const stderr = proc.stderr.toString().trim();
    throw new Error(
      `Biome format failed for ${relativeFilePath} (exit ${proc.exitCode}): ${stderr}`,
    );
  }
  return proc.stdout.toString();
}

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toIdentifier(slug: string): string {
  const camel = slug.replace(/-([a-z0-9])/g, (_m, ch: string) =>
    ch.toUpperCase(),
  );
  const safe = /^[a-zA-Z_]/.test(camel) ? camel : `agent_${camel}`;
  return `${safe}Manifest`;
}

function loadAndValidateManifests(): Array<{
  dir: string;
  manifest: BackgroundAgentManifest;
}> {
  if (!existsSync(REGISTRY_DIR)) {
    throw new Error(`Registry directory not found: ${REGISTRY_DIR}`);
  }

  const dirs = readdirSync(REGISTRY_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(asciiCompare);

  if (dirs.length === 0) {
    throw new Error(`No agent directories found in ${REGISTRY_DIR}`);
  }

  const seenIds = new Set<string>();
  const results: Array<{ dir: string; manifest: BackgroundAgentManifest }> = [];

  for (const dir of dirs) {
    const manifestPath = join(REGISTRY_DIR, dir, "agent.json");
    if (!existsSync(manifestPath)) {
      throw new Error(
        `Missing agent.json in shared/background-agents/registry/${dir}/`,
      );
    }

    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    } catch (error) {
      throw new Error(
        `Invalid JSON in shared/background-agents/registry/${dir}/agent.json: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const parsed = BackgroundAgentManifestSchema.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map(
          (issue) =>
            `  - ${issue.path.join(".") || "manifest"}: ${issue.message}`,
        )
        .join("\n");
      throw new Error(
        `Schema validation failed for shared/background-agents/registry/${dir}/agent.json:\n${issues}`,
      );
    }

    const manifest = parsed.data;
    if (manifest.id !== dir) {
      throw new Error(
        `Manifest id "${manifest.id}" does not match directory name "${dir}".`,
      );
    }
    if (seenIds.has(manifest.id)) {
      throw new Error(`Duplicate manifest id "${manifest.id}".`);
    }
    seenIds.add(manifest.id);

    if (manifest.mark !== null) {
      const markPath = join(MARKS_DIR, `${manifest.mark}.svg`);
      if (!existsSync(markPath)) {
        throw new Error(
          `Manifest "${manifest.id}" references missing mark SVG: shared/marks/${manifest.mark}.svg`,
        );
      }
    }

    results.push({ dir, manifest });
  }

  return results;
}

function renderBarrel(
  entries: ReadonlyArray<{ dir: string; manifest: BackgroundAgentManifest }>,
): string {
  const imports = entries.map(
    ({ dir }) => `import ${toIdentifier(dir)} from "./${dir}/agent.json";`,
  );
  const items = entries.map(({ dir }) => `  ${toIdentifier(dir)},`);

  return [
    GENERATED_BANNER,
    "",
    ...imports,
    "",
    "export const RAW_BUILTIN_BACKGROUND_AGENT_MANIFESTS: readonly unknown[] = [",
    ...items,
    "];",
    "",
  ].join("\n");
}

function renderRegistryJson(
  entries: ReadonlyArray<{ dir: string; manifest: BackgroundAgentManifest }>,
): string {
  return `${JSON.stringify(
    {
      schemaVersion: 1,
      agents: entries.map((entry) => entry.manifest),
    },
    null,
    2,
  )}\n`;
}

function renderSchemaJson(): string {
  return `${JSON.stringify(getBackgroundAgentManifestJsonSchema(), null, 2)}\n`;
}

function main(): void {
  const checkMode = process.argv.includes("--check");
  const entries = loadAndValidateManifests();

  const outputs: Array<{ path: string; label: string; content: string }> = [
    {
      path: BARREL_PATH,
      label: "shared/background-agents/registry/index.ts",
      content: formatWithBiome(
        "shared/background-agents/registry/index.ts",
        renderBarrel(entries),
      ),
    },
    {
      path: REGISTRY_JSON_PATH,
      label: "shared/background-agents/registry.json",
      content: formatWithBiome(
        "shared/background-agents/registry.json",
        renderRegistryJson(entries),
      ),
    },
    {
      path: SCHEMA_JSON_PATH,
      label: "shared/background-agents/agent.schema.json",
      content: formatWithBiome(
        "shared/background-agents/agent.schema.json",
        renderSchemaJson(),
      ),
    },
  ];

  if (checkMode) {
    const drifted: string[] = [];
    for (const out of outputs) {
      if (!existsSync(out.path)) {
        drifted.push(`${out.label} (missing)`);
        continue;
      }
      const actual = readFileSync(out.path, "utf8");
      if (actual !== out.content) {
        drifted.push(`${out.label} (out of date)`);
      }
    }

    if (drifted.length > 0) {
      console.error(
        [
          "Background Agents registry artifacts are out of date:",
          ...drifted.map((item) => `  - ${item}`),
          "",
          "Run: bun run scripts/build-background-agents-registry.ts",
        ].join("\n"),
      );
      process.exit(1);
    }

    console.log(
      `Background Agents registry clean (${entries.length} validated manifests, 3 generated artifacts up to date).`,
    );
    return;
  }

  for (const out of outputs) {
    writeFileSync(out.path, out.content, "utf8");
  }

  console.log(
    `Generated Background Agents registry artifacts for ${entries.length} manifests:\n${outputs
      .map((out) => `  - ${out.label}`)
      .join("\n")}`,
  );
}

main();
