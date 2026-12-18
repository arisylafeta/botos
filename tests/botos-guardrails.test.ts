import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..");

function walkFiles(dir: string, exts: Set<string>): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === ".git") {
      continue;
    }
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if ([...exts].some((ext) => entry.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe("BotOS architectural guardrails", () => {
  test("zero closed CopilotKit Cloud dependencies in BotOS-owned surfaces", () => {
    const scanDirs = [
      "server/src",
      "app/src",
      "cli/src",
      "packages/avatars/src",
      "infra",
    ];
    const scanFiles = ["README.md", "server/Dockerfile"];
    // Legacy upstream constant used to detect/reject the managed cloud host.
    const allowlist = new Set(["server/src/learning/ensure-container.ts"]);
    const forbidden = ["ghcr.io/copilotkit/", "api.intelligence.copilotkit.ai"];
    const exts = new Set([".ts", ".tsx", ".yaml", ".yml", ".md", ".sh", ""]);

    const files = [
      ...scanDirs.flatMap((dir) => walkFiles(join(REPO_ROOT, dir), exts)),
      ...scanFiles.map((file) => join(REPO_ROOT, file)),
    ];

    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(REPO_ROOT, file).replaceAll("\\", "/");
      if (allowlist.has(rel)) continue;
      const content = readFileSync(file, "utf8");
      for (const marker of forbidden) {
        if (content.includes(marker)) {
          violations.push(`${rel} contains forbidden reference "${marker}"`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  test("root Dockerfile and server/Dockerfile stay in sync on workspace manifests and botos-avatars build", () => {
    const requiredSnippets = [
      "COPY release-policy.json release-policy.json",
      "COPY management-agent/package.json management-agent/package.json",
      "COPY cli/package.json cli/package.json",
      "COPY packages/avatars/package.json packages/avatars/package.json",
      "COPY packages/avatars packages/avatars",
      "bun run --filter botos-avatars build",
    ];

    for (const dockerfilePath of ["Dockerfile", "server/Dockerfile"]) {
      const content = readFileSync(join(REPO_ROOT, dockerfilePath), "utf8");
      for (const snippet of requiredSnippets) {
        expect(
          content.includes(snippet),
          `${dockerfilePath} is missing required sync line: ${snippet}`,
        ).toBe(true);
      }
    }
  });

  test("server/src modular-monolith seams enforce downward-only dependencies", () => {
    const checks: Array<{
      name: string;
      dir: string;
      forbiddenImport: RegExp;
    }> = [
      {
        name: "server/src/v2 must not import Drizzle or raw DB clients directly",
        dir: "server/src/v2",
        forbiddenImport: /from\s+["'](?:\.\.\/db(?:\/|$)|drizzle-orm(?:\/|$))/,
      },
      {
        name: "server/src/runtime must not import upward from v2, channels, voice, or delivery",
        dir: "server/src/runtime",
        forbiddenImport: /from\s+["']\.\.\/(?:v2|channels|voice|delivery)\//,
      },
      {
        name: "server/src/voice must not import from v2 or delivery",
        dir: "server/src/voice",
        forbiddenImport: /from\s+["']\.\.\/(?:v2|delivery)\//,
      },
      {
        name: "server/src/delivery must not import from v2 or voice",
        dir: "server/src/delivery",
        forbiddenImport: /from\s+["']\.\.\/(?:v2|voice)\//,
      },
    ];

    const violations: string[] = [];
    for (const check of checks) {
      const files = walkFiles(join(REPO_ROOT, check.dir), new Set([".ts"]));
      for (const file of files) {
        const rel = relative(REPO_ROOT, file).replaceAll("\\", "/");
        const content = readFileSync(file, "utf8");
        if (check.forbiddenImport.test(content)) {
          violations.push(`${rel}: ${check.name}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
