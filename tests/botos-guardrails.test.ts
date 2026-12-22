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

  test("root Dockerfile and server/Dockerfile stay in sync on workspace manifests and supabots-avatars build", () => {
    const requiredSnippets = [
      "COPY release-policy.json release-policy.json",
      "COPY management-agent/package.json management-agent/package.json",
      "COPY cli/package.json cli/package.json",
      "COPY packages/avatars/package.json packages/avatars/package.json",
      "COPY packages/avatars packages/avatars",
      "bun run --filter supabots-avatars build",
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

  test("user-facing app surfaces contain zero OpenBot or BotOS brand strings", () => {
    const allowedTokens = [
      // Real external documentation / repository URLs
      "https://github.com/CopilotKit/OpenBot",
      // HTTP headers (wire contract)
      "OpenBot-Client",
      "OpenBot-Organization",
      "x-botos-chat",
      // Internal TypeScript identifiers & component/prop/mutation names
      "BotOSAvatar",
      "BotOSAvatarProps",
      "OpenBotLogo",
      "OpenBotVersion",
      "OpenBotQueryClient",
      "OpenBotSection",
      "askWhetherOpenBotAnswers",
      "isOpenBotActor",
      "withoutOpenBotWorking",
      "fromOpenBot",
      "keyFromOpenBot",
      "runsOnOpenBotModel",
      "onOpenBotModel",
      "restartOpenBotMutationOptions",
      "stopOpenBotMutationOptions",
      "signOutOfConnectedOpenBotMutationOptions",
      "waitingForOpenBot",
      "OPENBOT_REPO_URL",
      "USAGE_DATA_DOC",
    ];
    const allowedRe = new RegExp(
      allowedTokens
        .sort((a, b) => b.length - a.length)
        .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|"),
      "g",
    );
    const brandRe = /\b(?:OpenBot|BotOS)\b/;

    const files = [
      join(REPO_ROOT, "app/index.html"),
      join(REPO_ROOT, "app/public/manifest.webmanifest"),
      join(REPO_ROOT, "examples/fintech/brand.yaml"),
      join(REPO_ROOT, "examples/personal/brand.yaml"),
      ...walkFiles(
        join(REPO_ROOT, "app/src"),
        new Set([".ts", ".tsx", ".css", ".html", ".json"]),
      ),
      ...walkFiles(
        join(REPO_ROOT, "shared"),
        new Set([".ts", ".tsx", ".json"]),
      ),
      ...walkFiles(
        join(REPO_ROOT, "desktop/src"),
        new Set([".ts", ".tsx", ".html", ".json"]),
      ),
      ...walkFiles(
        join(REPO_ROOT, "extension/src"),
        new Set([".ts", ".tsx", ".html"]),
      ),
      ...walkFiles(
        join(REPO_ROOT, "mobile/src"),
        new Set([".ts", ".tsx"]),
      ),
    ];

    const ignoredPathPrefixes = [
      "app/src/lib/api/generated/",
      "shared/fixtures/",
      "shared/release-manifest.schema.json",
      "shared/release-policy.schema.json",
      "shared/security-floor.json",
      "shared/harnesses.json",
      "shared/kubernetes-promotion.ts",
      "shared/openbot-actor.ts",
      "mobile/src/security-floor.json",
    ];
    const ignoredLines = [
      /Powered by OpenBot/,
      /LEGACY_BUILT_IN_HARNESS_NAME/,
      /https?:\/\/\S+/,
    ];

    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(REPO_ROOT, file).replaceAll("\\", "/");
      if (ignoredPathPrefixes.some((p) => rel.startsWith(p))) continue;
      if (rel.endsWith(".test.ts") || rel.endsWith(".test.tsx")) continue;
      const lines = readFileSync(file, "utf8").split(/\r?\n/);
      let inBlock = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        const s = line.trim();
        let isComment = false;
        if (inBlock) {
          isComment = true;
          if (s.includes("*/")) inBlock = false;
        } else if (
          s.startsWith("//") ||
          s.startsWith("* ") ||
          s === "*" ||
          s.startsWith("<!--") ||
          s.startsWith("{/*") ||
          s.startsWith("import ")
        ) {
          isComment = true;
        } else if (s.startsWith("/*")) {
          isComment = true;
          if (!s.includes("*/")) inBlock = true;
        }
        if (isComment) continue;
        if (ignoredLines.some((re) => re.test(line))) continue;
        const scrubbed = line.replace(allowedRe, "");
        if (brandRe.test(scrubbed)) {
          violations.push(`${rel}:${i + 1}: ${line.trim()}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
