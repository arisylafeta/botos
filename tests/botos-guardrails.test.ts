import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..");

function formatViolation(what: string, why: string, fix: string): string {
  return `[${what}] — ${why} — Fix: ${fix}`;
}

function walkFiles(dir: string, exts?: Set<string>): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (
      entry === "node_modules" ||
      entry === "dist" ||
      entry === "target" ||
      entry === ".git"
    ) {
      continue;
    }
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (!exts || [...exts].some((ext) => entry.endsWith(ext))) {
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
          violations.push(
            formatViolation(
              `Closed cloud reference "${marker}" in ${rel}`,
              "SupaBots must boot and deploy with zero proprietary cloud images or APIs",
              `remove "${marker}" from ${rel} and run \`bun test tests/botos-guardrails.test.ts\``,
            ),
          );
        }
      }
    }

    expect(
      violations,
      formatViolation(
        "Closed CopilotKit Cloud references detected",
        "SupaBots-owned surfaces must remain 100% self-hosted",
        "remove the listed references and re-run `bun test tests/botos-guardrails.test.ts`",
      ),
    ).toEqual([]);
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
          formatViolation(
            `${dockerfilePath} missing sync snippet "${snippet}"`,
            "Docker builds fail when root Dockerfile and server/Dockerfile drift on workspace manifests",
            `add \`${snippet}\` to ${dockerfilePath}`,
          ),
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
          violations.push(
            formatViolation(
              `Upward/sideways layer import in ${rel}`,
              check.name,
              `move shared types to @openbot/shared or inject a narrow port from server bootstrap, then run \`bun run scorecard:check\``,
            ),
          );
        }
      }
    }

    expect(
      violations,
      formatViolation(
        "Layer DAG violations in server/src",
        "Law 2 requires strictly downward dependencies across layers",
        "fix the listed imports and re-run `bun test tests/botos-guardrails.test.ts`",
      ),
    ).toEqual([]);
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
      ...walkFiles(join(REPO_ROOT, "mobile/src"), new Set([".ts", ".tsx"])),
    ];

    const ignoredPathPrefixes = [
      "app/src/lib/api/generated/",
      "shared/fixtures/",
      "shared/release-manifest.schema.json",
      "shared/release-policy.schema.json",
      "shared/security-floor.json",
      "shared/kubernetes-promotion.ts",
      "shared/openbot-actor.ts",
      "mobile/src/security-floor.json",
    ];
    const ignoredLines = [/Powered by OpenBot/, /https?:\/\/\S+/];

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
          violations.push(
            formatViolation(
              `Legacy brand string at ${rel}:${i + 1}`,
              `User-facing surfaces must use "SupaBots" instead of OpenBot/BotOS (${line.trim()})`,
              `replace with "SupaBots" in ${rel}:${i + 1}`,
            ),
          );
        }
      }
    }

    expect(
      violations,
      formatViolation(
        "Legacy OpenBot/BotOS brand strings found in UI surfaces",
        "User-facing copy must consistently say SupaBots",
        "replace each listed string with SupaBots and re-run `bun test tests/botos-guardrails.test.ts`",
      ),
    ).toEqual([]);
  });

  test("zero legacy arisylafeta/botos repository references remain in tracked repo files", () => {
    const tracked = execFileSync("git", ["ls-files"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    })
      .split(/\r?\n/)
      .filter(Boolean);
    const forbiddenRepoRe = /arisylafeta\/botos/i;
    const violations: string[] = [];

    for (const rel of tracked) {
      if (rel === "tests/botos-guardrails.test.ts") continue;
      const full = join(REPO_ROOT, rel);
      if (!existsSync(full) || !statSync(full).isFile()) continue;
      const buf = readFileSync(full);
      if (buf.includes(0)) continue;
      const content = buf.toString("utf8");
      if (forbiddenRepoRe.test(content)) {
        violations.push(
          formatViolation(
            `Legacy repository reference in ${rel}`,
            "Repository moved from arisylafeta/botos to arisylafeta/supabots",
            `update repository URL in ${rel} to arisylafeta/supabots`,
          ),
        );
      }
    }

    expect(
      violations,
      formatViolation(
        "Legacy repository references remain",
        "All tracked files must point to arisylafeta/supabots",
        "update the listed files and re-run `bun test tests/botos-guardrails.test.ts`",
      ),
    ).toEqual([]);
  });

  test("zero OPENBOT_* or BOTOS_* env var references remain in runtime code", () => {
    const scanDirs = [
      "server/src",
      "app/src",
      "desktop/src",
      "desktop/src-tauri",
      "shared",
      "toolkit",
      "cli",
      "agent-computer/src",
      "supervisor",
      "worker",
      "scripts",
      "infra",
      "charts",
      ".github",
      "mobile/src",
    ];
    const rootComposeFiles = readdirSync(REPO_ROOT)
      .filter((name) => /^docker-compose.*\.ya?ml$/i.test(name))
      .map((name) => join(REPO_ROOT, name));
    const scanFiles = [
      ...rootComposeFiles,
      join(REPO_ROOT, ".env.example"),
      join(REPO_ROOT, ".env.production.example"),
      join(REPO_ROOT, ".env.personal.example"),
    ].filter((file) => existsSync(file));

    // Historical v1 launcher / compose fixtures preserved verbatim for upgrade compatibility tests.
    const historicalFixtures = new Set([
      "scripts/launcher-contracts/launcher-api-1.json",
      "desktop/src-tauri/test-fixtures/compose/docker-compose-v1.0.2.yml",
      "desktop/src-tauri/test-fixtures/compose/docker-compose-v1.0.3.yml",
    ]);

    const binaryExts = new Set([
      ".png",
      ".jpg",
      ".jpeg",
      ".gif",
      ".ico",
      ".icns",
      ".webp",
      ".woff",
      ".woff2",
      ".ttf",
      ".otf",
      ".zip",
      ".gz",
      ".tgz",
      ".pdf",
      ".bmp",
      ".exe",
      ".dll",
      ".dylib",
      ".so",
      ".wasm",
      ".mp3",
      ".mp4",
      ".wav",
    ]);

    // Verified non-env-var code symbols: internal TS/Rust constants, error codes,
    // stdout protocol markers, keyring test names, and NSIS installer macros/defines.
    const nonEnvSymbols = new Set([
      "OPENBOT_ASKS",
      "OPENBOT_BEFORE_OLD_UNINSTALLER",
      "OPENBOT_BROWSER_LABEL",
      "OPENBOT_CHATGPT_",
      "OPENBOT_CHATGPT_STORE",
      "OPENBOT_CONTAINER",
      "OPENBOT_FIXTURE_FIRST_LAUNCH",
      "OPENBOT_HEADLESS_TOOL_ERROR",
      "OPENBOT_LEARNED_SKILLS_ERROR",
      "OPENBOT_MODEL_AUTH_REQUIRED",
      "OPENBOT_MODEL_BILLING",
      "OPENBOT_MODEL_REFUSED",
      "OPENBOT_OPEN_WAIT_TENTHS",
      "OPENBOT_PROFILE",
      "OPENBOT_PROGRESS_MOVING",
      "OPENBOT_REPO_URL",
      "OPENBOT_RUN_AFTER_INSTALL",
      "OPENBOT_SIGN_IN_MODE",
      "OPENBOT_STACK",
      "OPENBOT_STARTED_BY_INSTALLER",
      "OPENBOT_STAY_UNTIL_OPEN",
      "OPENBOT_STOP_BUNDLED_CLI",
      "OPENBOT_STOP_WHAT_OPENBOT_RUNS",
      "OPENBOT_TOOL_LIMIT",
      "OPENBOT_TOOL_LIMIT_EXCEEDED",
      "OPENBOT_UNINSTALL_OLD_VERSION",
      "OPENBOT_VAULT_LENGTH_TEST",
      "OPENBOT_VAULT_SELF_TEST",
      "OPENBOT_WAITING_METADATA",
      "OPENBOT_WINDOW_CLASS",
      "OPENBOT_WORKING_EVENT_TYPES",
    ]);
    // Match legacy env var names both at word boundaries and immediately after `\n` inside string literals.
    const legacyEnvRe =
      /(?:\b|(?<=\\n))(?:(?:EXPO_PUBLIC_|VITE_)?(?:OPENBOT|BOTOS)_[A-Z0-9_]*)\b/g;

    const files = [
      ...scanDirs.flatMap((dir) =>
        existsSync(join(REPO_ROOT, dir)) ? walkFiles(join(REPO_ROOT, dir)) : [],
      ),
      ...scanFiles,
    ];

    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(REPO_ROOT, file).replaceAll("\\", "/");
      if (historicalFixtures.has(rel)) continue;
      if ([...binaryExts].some((ext) => rel.toLowerCase().endsWith(ext))) {
        continue;
      }
      const lines = readFileSync(file, "utf8").split(/\r?\n/);
      let inLegacyGuardBlock = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        // Narrow exemption for B2's fail-closed legacy env guard table in server/src/config.ts
        if (rel === "server/src/config.ts") {
          if (line.includes("guardrail:allow-legacy-env-guard-start")) {
            inLegacyGuardBlock = true;
            continue;
          }
          if (line.includes("guardrail:allow-legacy-env-guard-end")) {
            inLegacyGuardBlock = false;
            continue;
          }
          if (inLegacyGuardBlock) continue;
        }
        // Narrow exemption for M3's backwards-compatible OPENBOT_INSTALLATION_ID read alias
        if (
          rel === "desktop/src-tauri/src/composio.rs" &&
          (lines[i - 1]?.includes(
            "guardrail:allow-legacy-installation-id-alias",
          ) ??
            false)
        ) {
          continue;
        }
        for (const match of line.matchAll(legacyEnvRe)) {
          const token = match[0];
          if (!nonEnvSymbols.has(token)) {
            violations.push(
              formatViolation(
                `Legacy env var "${token}" at ${rel}:${i + 1}`,
                "Runtime env vars use the SUPABOTS_* prefix",
                `rename "${token}" to SUPABOTS_* in ${rel}:${i + 1}`,
              ),
            );
          }
        }
      }
    }

    expect(
      violations,
      formatViolation(
        "Legacy OPENBOT_*/BOTOS_* env vars found",
        "All runtime environment variables must use SUPABOTS_*",
        "rename each listed variable to SUPABOTS_* and re-run `bun test tests/botos-guardrails.test.ts`",
      ),
    ).toEqual([]);
  });
});
