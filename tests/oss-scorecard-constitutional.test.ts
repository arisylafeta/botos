import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { OFFLINE_PRELOAD_MARKER } from "../scripts/block-network-preload";
import {
  checkCleanRoomDocs,
  checkEnvExample,
  checkMigrations,
  checkOfflineTier1Tests,
  checkRegistryParity,
  checkScaffoldSmoke,
  checkTsconfigFlags,
  runConstitutionalChecks,
} from "../scripts/scorecard/constitutional-checks";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createFixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "scorecard-const-test-"));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return dir;
}

describe("constitutional scorecard gates", () => {
  test("all constitutional gates pass on repository root", async () => {
    const results = await runConstitutionalChecks(REPO_ROOT);
    for (const res of results) {
      expect({
        name: res.name,
        ok: res.ok,
        violations: res.violations,
      }).toEqual({
        name: res.name,
        ok: true,
        violations: [],
      });
    }
  });

  test("env-example gate catches oversized lines and too many vars", () => {
    const vars = Array.from({ length: 18 }, (_, i) => `VAR_${i}=value`).join(
      "\n",
    );
    const dir = createFixture({ ".env.example": `${vars}\n` });
    const res = checkEnvExample(dir);
    expect(res.ok).toBe(false);
    expect(res.violations[0]).toContain("Fix:");
  });

  test("clean-room-docs and registry-parity gates fail closed on stale cloud docs or missing sync script", async () => {
    const dir = createFixture({
      "README.md":
        "Run `npx --yes copilotkit@latest login` and sign in to CopilotKit.\n",
    });
    const docsRes = checkCleanRoomDocs(dir);
    expect(docsRes.ok).toBe(false);
    expect(docsRes.violations.length).toBeGreaterThanOrEqual(4);

    const regRes = await checkRegistryParity(dir);
    expect(regRes.ok).toBe(false);
    expect(regRes.violations[0]).toContain("sync-registries.ts");
  });

  test("offline-tier1-tests gate catches --env-file=.env in pretest", () => {
    const dir = createFixture({
      "scripts/block-network-preload.ts": "export {};\n",
      "package.json": JSON.stringify({
        scripts: {
          pretest: "bun --env-file=.env scripts/generate-app-config.ts",
        },
      }),
    });
    const res = checkOfflineTier1Tests(dir);
    expect(res.ok).toBe(false);
    expect(res.violations[0]).toContain("--env-file=.env");
  });

  test("migrations gate catches missing SQL files referenced in _journal.json", () => {
    const dir = createFixture({
      "server/drizzle/meta/_journal.json": JSON.stringify({
        entries: [{ tag: "0000_missing", when: 1000 }],
      }),
    });
    const res = checkMigrations(dir);
    expect(res.ok).toBe(false);
    expect(res.violations[0]).toContain("0000_missing.sql");
  });

  test("tsconfig-flags and scaffold-smoke gates report pass on healthy fixtures", () => {
    const dir = createFixture({
      "tsconfig.base.json": JSON.stringify({
        compilerOptions: {
          strict: true,
          noImplicitOverride: true,
          noFallthroughCasesInSwitch: true,
          verbatimModuleSyntax: true,
        },
      }),
    });
    expect(checkTsconfigFlags(dir).ok).toBe(true);
    expect(checkScaffoldSmoke(dir).ok).toBe(true);
  });

  test("offline network preload installs marker and blocks outbound fetch", async () => {
    expect(
      (globalThis as Record<PropertyKey, unknown>)[OFFLINE_PRELOAD_MARKER],
    ).toBe(true);
    await expect(fetch("https://example.com/health")).rejects.toThrow(
      /Tests do not use the network/,
    );
  });
});
