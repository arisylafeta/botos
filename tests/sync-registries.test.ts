import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { countLines } from "../scripts/scorecard/fs-scan";
import { syncRegistries } from "../scripts/sync-registries";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeFixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sync-registries-test-"));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return dir;
}

describe("scripts/sync-registries.ts", () => {
  test("stays <= 200 LOC and passes --check against the repository", async () => {
    const scriptText = readFileSync(
      path.join(REPO_ROOT, "scripts", "sync-registries.ts"),
      "utf8",
    );
    expect(countLines(scriptText)).toBeLessThanOrEqual(200);

    const res = await syncRegistries({ rootDir: REPO_ROOT, check: true });
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.checked).toBeGreaterThanOrEqual(1);
  });

  test("generates deterministic static barrels for tools, cards, and providers and catches drift", async () => {
    const root = makeFixture({
      "server/src/tools/b/zeta.tool.ts":
        'export default defineTool({ name: "zeta", input: z.object({ a: z.string() }).strict() });\n',
      "server/src/tools/a/alpha.tool.ts":
        'export default defineTool({ name: "alpha", input: z.object({ a: z.string() }).strict() });\n',
      "shared/action-cards/archetypes/merge_request.card.ts":
        'export default defineActionCard({ kind: "merge_request", payloadSchema: z.object({ id: z.string() }).strict() });\n',
      "server/src/runtime/providers/acme.provider.ts":
        'export default defineProvider({ id: "acme", configSchema: z.object({}).strict() });\n',
    });

    const beforeCheck = await syncRegistries({ rootDir: root, check: true });
    expect(beforeCheck.ok).toBe(false);
    expect(beforeCheck.drifted).toEqual([
      "server/src/tools/registry.generated.ts",
      "shared/action-cards/registry.generated.ts",
      "server/src/runtime/providers/registry.generated.ts",
    ]);

    const synced = await syncRegistries({ rootDir: root, check: false });
    expect(synced.ok).toBe(true);
    expect(synced.written.length).toBe(3);

    const toolsBarrel = readFileSync(
      path.join(root, "server/src/tools/registry.generated.ts"),
      "utf8",
    );
    expect(toolsBarrel.indexOf("./a/alpha.tool")).toBeLessThan(
      toolsBarrel.indexOf("./b/zeta.tool"),
    );

    // Generated 1-item and multi-item barrels match Biome formatting byte-for-byte
    const cardsBarrel = path.join(
      root,
      "shared/action-cards/registry.generated.ts",
    );
    const biomeBin = path.join(REPO_ROOT, "node_modules", ".bin", "biome");
    const biomeCheck = Bun.spawnSync(
      [
        biomeBin,
        "format",
        path.join(root, "server/src/tools/registry.generated.ts"),
        cardsBarrel,
      ],
      { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
    );
    expect(biomeCheck.exitCode).toBe(0);

    const afterCheck = await syncRegistries({ rootDir: root, check: true });
    expect(afterCheck.ok).toBe(true);
    expect(afterCheck.checked).toBe(4);
  });

  test("rejects side-effect registry.register(), manual z.toJSONSchema(), partial/non-strict schemas, and duplicate IDs", async () => {
    const sideEffectRoot = makeFixture({
      "server/src/tools/bad.tool.ts":
        'registry.register(foo);\nexport default defineTool({ name: "bad", input: z.object({}).strict() });\n',
    });
    await expect(
      syncRegistries({ rootDir: sideEffectRoot, check: true }),
    ).rejects.toThrow(/Side-effect/);

    const jsonSchemaRoot = makeFixture({
      "server/src/tools/manual.tool.ts":
        'const s = z.toJSONSchema(x);\nexport default defineTool({ name: "manual", input: z.object({}).strict() });\n',
    });
    await expect(
      syncRegistries({ rootDir: jsonSchemaRoot, check: true }),
    ).rejects.toThrow(/Manual schema/);

    const nonStrictRoot = makeFixture({
      "server/src/tools/loose.tool.ts":
        'export default defineTool({ name: "loose", input: z.object({ a: z.string() }) });\n',
    });
    await expect(
      syncRegistries({ rootDir: nonStrictRoot, check: true }),
    ).rejects.toThrow(/Non-strict/);

    const partialStrictRoot = makeFixture({
      "shared/action-cards/archetypes/partial.card.ts":
        'export default defineActionCard({ kind: "partial", payloadSchema: z.object({ a: z.string() }).strict(), resolutionSchema: z.object({ ok: z.boolean() }) });\n',
    });
    await expect(
      syncRegistries({ rootDir: partialStrictRoot, check: true }),
    ).rejects.toThrow(/Non-strict/);

    const dupRoot = makeFixture({
      "server/src/tools/a/one.tool.ts":
        'export default defineTool({ name: "same", input: z.object({}).strict() });\n',
      "server/src/tools/b/two.tool.ts":
        'export default defineTool({ name: "same", input: z.object({}).strict() });\n',
    });
    await expect(
      syncRegistries({ rootDir: dupRoot, check: true }),
    ).rejects.toThrow(/Duplicate/);
  });
});
