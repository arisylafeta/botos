import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SCAFFOLD_KINDS, scaffold } from "../scripts/scaffold";
import { countLines } from "../scripts/scorecard/fs-scan";
import { syncRegistries } from "../scripts/sync-registries";
import { BackgroundAgentManifestSchema } from "../shared/background-agents/schema";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeTmpDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "supabots-scaffold-test-"));
  tempDirs.push(dir);
  return dir;
}

describe("scripts/scaffold.ts", () => {
  test("scaffolds all 6 extension kinds in <2s, passes registry sync, and validates agent schema", async () => {
    const root = makeTmpDir();
    const startedAt = performance.now();

    const samples: Record<(typeof SCAFFOLD_KINDS)[number], string> = {
      tool: "board/list_open_decisions",
      agent: "code-reviewer",
      card: "merge_request",
      provider: "acme-llm",
      skill: "ops/release-checklist",
      route: "action-board",
    };

    for (const kind of SCAFFOLD_KINDS) {
      const res = scaffold({ kind, slug: samples[kind], rootDir: root });
      expect(res.files.length).toBeGreaterThanOrEqual(1);
      for (const file of res.files) {
        expect(existsSync(path.join(root, file.path))).toBe(true);
      }
    }

    expect(performance.now() - startedAt).toBeLessThan(2000);

    // Minimal tool stays <= 35 LOC
    const toolText = readFileSync(
      path.join(root, "server/src/tools/board/list_open_decisions.tool.ts"),
      "utf8",
    );
    expect(countLines(toolText)).toBeLessThanOrEqual(35);

    // Scaffolded Background Agent manifest validates against canonical Zod schema
    const agentJson: unknown = JSON.parse(
      readFileSync(
        path.join(
          root,
          "shared/background-agents/registry/code-reviewer/agent.json",
        ),
        "utf8",
      ),
    );
    const parsedAgent = BackgroundAgentManifestSchema.safeParse(agentJson);
    expect(parsedAgent.success).toBe(true);

    // Scaffolded tool, card, and provider pass sync-registries compiler cleanly
    const synced = await syncRegistries({ rootDir: root, check: false });
    expect(synced.ok).toBe(true);
    expect(synced.checked).toBe(3);

    const verified = await syncRegistries({ rootDir: root, check: true });
    expect(verified.ok).toBe(true);
  });

  test("refuses path traversal and accidental overwrite, and respects --dry-run", () => {
    const root = makeTmpDir();

    expect(() =>
      scaffold({ kind: "tool", slug: "../escape/bad", rootDir: root }),
    ).toThrow(/Fix:/);

    const dry = scaffold({
      kind: "skill",
      slug: "ops/dry-check",
      dryRun: true,
      rootDir: root,
    });
    expect(dry.files.length).toBe(1);
    expect(existsSync(path.join(root, dry.files[0]!.path))).toBe(false);

    scaffold({ kind: "skill", slug: "ops/dry-check", rootDir: root });
    expect(() =>
      scaffold({ kind: "skill", slug: "ops/dry-check", rootDir: root }),
    ).toThrow(/already exists/i);
  });
});
