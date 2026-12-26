import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { SCAFFOLD_KINDS, scaffold } from "../scaffold";
import { syncRegistries } from "../sync-registries";
import { collectEnvAndDepsMetrics, countLines, toPosixPath } from "./fs-scan";

export const CONSTITUTIONAL_CHECK_NAMES = [
  "env-example",
  "clean-room-docs",
  "registry-parity",
  "scaffold-smoke",
  "offline-tier1-tests",
  "migrations",
  "tsconfig-flags",
] as const;

export type ConstitutionalCheckName =
  (typeof CONSTITUTIONAL_CHECK_NAMES)[number];

export interface ConstitutionalCheckResult {
  readonly name: ConstitutionalCheckName;
  readonly ok: boolean;
  readonly detail: string;
  readonly violations: readonly string[];
}

const MAX_ENV_EXAMPLE_LINES = 60;
const MAX_ENV_EXAMPLE_VARS = 15;
const MAX_SYNC_REGISTRIES_LOC = 200;
const MAX_MINIMAL_TOOL_LOC = 35;
const MAX_SCAFFOLD_SMOKE_MS = 2000;

const DOC_CLOUD_ALLOWLIST = new Set([
  "docs/PRINCIPLES.md",
  "docs/MASTERPLAN.md",
]);
const DOC_CLOUD_PATTERNS: readonly {
  readonly label: string;
  readonly re: RegExp;
}[] = [
  {
    label: "api.intelligence.copilotkit.ai",
    re: /api\.intelligence\.copilotkit\.ai/i,
  },
  { label: "ghcr.io/copilotkit/", re: /ghcr\.io\/copilotkit\//i },
  { label: "downloads.copilotkit.ai", re: /downloads\.copilotkit\.ai/i },
  {
    label: "npx copilotkit@latest",
    re: /npx\s+(?:--yes\s+)?copilotkit@latest/i,
  },
  {
    label: "starts only with a CopilotKit license",
    re: /starts only with a CopilotKit license/i,
  },
  { label: "sign in to CopilotKit", re: /sign in to CopilotKit/i },
  { label: "a CopilotKit account", re: /a CopilotKit account/i },
  { label: "copilotkit local", re: /copilotkit local/i },
];

function walkMarkdown(rootDir: string, absDir: string, out: string[]): void {
  if (!existsSync(absDir)) return;
  for (const entry of readdirSync(absDir, { withFileTypes: true }).sort(
    (a, b) => a.name.localeCompare(b.name),
  )) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === "archive"
    ) {
      continue;
    }
    const abs = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdown(rootDir, abs, out);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.push(toPosixPath(path.relative(rootDir, abs)));
    }
  }
}

export function checkEnvExample(rootDir: string): ConstitutionalCheckResult {
  const envPath = path.join(rootDir, ".env.example");
  if (!existsSync(envPath)) {
    return {
      name: "env-example",
      ok: false,
      detail: ".env.example missing",
      violations: [
        "[Missing .env.example] — Fresh clones need a concise local quickstart — Fix: restore .env.example (<=60 lines, <=15 vars)",
      ],
    };
  }
  const metrics = collectEnvAndDepsMetrics(rootDir);
  const violations: string[] = [];
  if (metrics.envExampleLines > MAX_ENV_EXAMPLE_LINES) {
    violations.push(
      `[.env.example too long (${metrics.envExampleLines} lines)] — Law 10 caps .env.example at <=${MAX_ENV_EXAMPLE_LINES} lines — Fix: move production knobs to .env.production.example`,
    );
  }
  if (metrics.envExampleVars > MAX_ENV_EXAMPLE_VARS) {
    violations.push(
      `[.env.example too many vars (${metrics.envExampleVars} vars)] — Law 10 caps .env.example at <=${MAX_ENV_EXAMPLE_VARS} vars — Fix: move production knobs to .env.production.example`,
    );
  }
  return {
    name: "env-example",
    ok: violations.length === 0,
    detail: `${metrics.envExampleLines} lines, ${metrics.envExampleVars} vars`,
    violations,
  };
}

export function checkCleanRoomDocs(rootDir: string): ConstitutionalCheckResult {
  const violations: string[] = [];
  const contributingPath = path.join(rootDir, "CONTRIBUTING.md");
  const prTemplatePath = path.join(
    rootDir,
    ".github",
    "PULL_REQUEST_TEMPLATE.md",
  );
  if (!existsSync(contributingPath)) {
    violations.push(
      "[Missing CONTRIBUTING.md] — Law 10 requires root CONTRIBUTING.md with quickstart and placement table — Fix: add CONTRIBUTING.md",
    );
  }
  if (!existsSync(prTemplatePath)) {
    violations.push(
      "[Missing .github/PULL_REQUEST_TEMPLATE.md] — Law 10 requires a PR template — Fix: add .github/PULL_REQUEST_TEMPLATE.md",
    );
  }

  const mdFiles: string[] = [];
  if (existsSync(path.join(rootDir, "README.md"))) mdFiles.push("README.md");
  walkMarkdown(rootDir, path.join(rootDir, "docs"), mdFiles);

  for (const rel of mdFiles) {
    if (DOC_CLOUD_ALLOWLIST.has(rel)) continue;
    const text = readFileSync(path.join(rootDir, rel), "utf8");
    for (const pat of DOC_CLOUD_PATTERNS) {
      if (pat.re.test(text)) {
        violations.push(
          `[Stale cloud setup ref "${pat.label}" in ${rel}] — Law 10 requires clean-room self-hosted docs — Fix: remove closed cloud setup reference in ${rel}`,
        );
      }
    }
  }

  return {
    name: "clean-room-docs",
    ok: violations.length === 0,
    detail: `${mdFiles.length} doc file(s) scanned`,
    violations,
  };
}

export async function checkRegistryParity(
  rootDir: string,
): Promise<ConstitutionalCheckResult> {
  const violations: string[] = [];
  const syncPath = path.join(rootDir, "scripts", "sync-registries.ts");
  if (!existsSync(syncPath)) {
    violations.push(
      "[Missing scripts/sync-registries.ts] — Law 5 requires compiled static registry parity — Fix: restore scripts/sync-registries.ts",
    );
    return {
      name: "registry-parity",
      ok: false,
      detail: "missing script",
      violations,
    };
  }
  const loc = countLines(readFileSync(syncPath, "utf8"));
  if (loc > MAX_SYNC_REGISTRIES_LOC) {
    violations.push(
      `[scripts/sync-registries.ts is ${loc} LOC] — Law 5 caps sync-registries.ts at <=${MAX_SYNC_REGISTRIES_LOC} LOC — Fix: slim scripts/sync-registries.ts`,
    );
  }
  try {
    const syncRes = await syncRegistries({ rootDir, check: true });
    if (!syncRes.ok) {
      violations.push(...syncRes.errors);
    }
    return {
      name: "registry-parity",
      ok: violations.length === 0,
      detail: `${loc} LOC, ${syncRes.checked} manifest(s) verified`,
      violations,
    };
  } catch (err) {
    violations.push(err instanceof Error ? err.message : String(err));
    return {
      name: "registry-parity",
      ok: false,
      detail: `${loc} LOC, validation error`,
      violations,
    };
  }
}

export function checkScaffoldSmoke(rootDir: string): ConstitutionalCheckResult {
  const violations: string[] = [];
  const startedAt = performance.now();
  const sampleSlugs: Record<(typeof SCAFFOLD_KINDS)[number], string> = {
    tool: "smoke/sample_check",
    agent: "smoke-agent",
    card: "smoke_card",
    provider: "smoke-provider",
    skill: "smoke/sample-skill",
    route: "smoke-route",
  };
  let minimalToolLoc = 0;

  for (const kind of SCAFFOLD_KINDS) {
    try {
      const res = scaffold({
        kind,
        slug: sampleSlugs[kind],
        dryRun: true,
        rootDir,
      });
      if (res.files.length === 0) {
        violations.push(
          `[Scaffold produced 0 files for "${kind}"] — Expected starter manifest — Fix: inspect templates/${kind}/`,
        );
      }
      if (kind === "tool") {
        const toolFile = res.files.find((f) => f.path.endsWith(".tool.ts"));
        minimalToolLoc = toolFile ? countLines(toolFile.content) : 999;
        if (minimalToolLoc > MAX_MINIMAL_TOOL_LOC) {
          violations.push(
            `[Minimal tool template is ${minimalToolLoc} LOC] — Law 3 caps minimal tools at <=${MAX_MINIMAL_TOOL_LOC} LOC — Fix: slim templates/tool/tool.ts.tmpl`,
          );
        }
      }
    } catch (err) {
      violations.push(
        `[Scaffold failed for "${kind}"] — ${err instanceof Error ? err.message : String(err)} — Fix: check scripts/scaffold.ts`,
      );
    }
  }

  const elapsedMs = Math.round(performance.now() - startedAt);
  if (elapsedMs > MAX_SCAFFOLD_SMOKE_MS) {
    violations.push(
      `[Scaffold smoke took ${elapsedMs}ms] — Target is <${MAX_SCAFFOLD_SMOKE_MS}ms — Fix: remove blocking I/O from scripts/scaffold.ts`,
    );
  }

  return {
    name: "scaffold-smoke",
    ok: violations.length === 0,
    detail: `${SCAFFOLD_KINDS.length} kinds in ${elapsedMs}ms (tool=${minimalToolLoc} LOC)`,
    violations,
  };
}

export function checkOfflineTier1Tests(
  rootDir: string,
): ConstitutionalCheckResult {
  const violations: string[] = [];
  const preloadPath = path.join(rootDir, "scripts", "block-network-preload.ts");
  if (!existsSync(preloadPath)) {
    violations.push(
      "[Missing scripts/block-network-preload.ts] — Law 10 requires offline network-blocking preload — Fix: restore scripts/block-network-preload.ts",
    );
  }
  const pkgPath = path.join(rootDir, "package.json");
  if (existsSync(pkgPath)) {
    const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (parsed && typeof parsed === "object" && "scripts" in parsed) {
      const scripts = (parsed as { scripts?: Record<string, unknown> }).scripts;
      for (const key of ["pretest", "generate:app-config"]) {
        const val = scripts?.[key];
        if (typeof val === "string" && val.includes("--env-file=.env")) {
          violations.push(
            `[package.json "${key}" forces --env-file=.env] — Law 10 requires 0-env offline Tier-1 tests — Fix: remove --env-file=.env from package.json "${key}"`,
          );
        }
      }
    }
  }
  return {
    name: "offline-tier1-tests",
    ok: violations.length === 0,
    detail: "0-env pretest & offline preload verified",
    violations,
  };
}

export function checkMigrations(rootDir: string): ConstitutionalCheckResult {
  const violations: string[] = [];
  const drizzleDir = path.join(rootDir, "server", "drizzle");
  const journalPath = path.join(drizzleDir, "meta", "_journal.json");
  if (!existsSync(journalPath)) {
    return {
      name: "migrations",
      ok: true,
      detail: "no drizzle journal",
      violations,
    };
  }
  const parsed: unknown = JSON.parse(readFileSync(journalPath, "utf8"));
  const entries =
    parsed &&
    typeof parsed === "object" &&
    "entries" in parsed &&
    Array.isArray(parsed.entries)
      ? parsed.entries
      : [];
  let checked = 0;
  let prevWhen = -1;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const tag =
      "tag" in entry && typeof entry.tag === "string" ? entry.tag : "";
    const when =
      "when" in entry && typeof entry.when === "number" ? entry.when : -1;
    if (!tag) continue;
    checked++;
    const sqlPath = path.join(drizzleDir, `${tag}.sql`);
    if (!existsSync(sqlPath) || !statSync(sqlPath).isFile()) {
      violations.push(
        `[Missing migration SQL server/drizzle/${tag}.sql] — Listed in meta/_journal.json — Fix: restore committed migration file`,
      );
    }
    if (when < prevWhen) {
      violations.push(
        `[Out-of-order migration timestamp at ${tag}] — Journal timestamps must be monotonic — Fix: fix meta/_journal.json ordering`,
      );
    }
    prevWhen = when;
  }
  return {
    name: "migrations",
    ok: violations.length === 0,
    detail: `${checked} journaled SQL migration(s) intact`,
    violations,
  };
}

export function checkTsconfigFlags(rootDir: string): ConstitutionalCheckResult {
  const violations: string[] = [];
  const tsconfigPath = path.join(rootDir, "tsconfig.base.json");
  if (!existsSync(tsconfigPath)) {
    return {
      name: "tsconfig-flags",
      ok: false,
      detail: "missing tsconfig.base.json",
      violations: [
        "[Missing tsconfig.base.json] — Law 8 requires strict shared TS baseline — Fix: restore tsconfig.base.json",
      ],
    };
  }
  const parsedResult = ts.parseConfigFileTextToJson(
    tsconfigPath,
    readFileSync(tsconfigPath, "utf8"),
  );
  const parsed: unknown = parsedResult.config;
  const opts =
    parsed &&
    typeof parsed === "object" &&
    "compilerOptions" in parsed &&
    parsed.compilerOptions &&
    typeof parsed.compilerOptions === "object"
      ? (parsed.compilerOptions as Record<string, unknown>)
      : {};
  const required = [
    "strict",
    "noImplicitOverride",
    "noFallthroughCasesInSwitch",
    "verbatimModuleSyntax",
  ] as const;
  for (const flag of required) {
    if (opts[flag] !== true) {
      violations.push(
        `[tsconfig.base.json missing "${flag}: true"] — Law 8 requires strict compiler baseline — Fix: enable "${flag}": true in tsconfig.base.json`,
      );
    }
  }
  return {
    name: "tsconfig-flags",
    ok: violations.length === 0,
    detail: `${required.length} active baseline flags verified`,
    violations,
  };
}

export async function runConstitutionalChecks(
  rootDir: string,
  only?: readonly ConstitutionalCheckName[],
): Promise<readonly ConstitutionalCheckResult[]> {
  const selected = new Set<ConstitutionalCheckName>(
    only && only.length > 0 ? only : CONSTITUTIONAL_CHECK_NAMES,
  );
  const results: ConstitutionalCheckResult[] = [];
  if (selected.has("env-example")) results.push(checkEnvExample(rootDir));
  if (selected.has("clean-room-docs"))
    results.push(checkCleanRoomDocs(rootDir));
  if (selected.has("registry-parity"))
    results.push(await checkRegistryParity(rootDir));
  if (selected.has("scaffold-smoke")) results.push(checkScaffoldSmoke(rootDir));
  if (selected.has("offline-tier1-tests"))
    results.push(checkOfflineTier1Tests(rootDir));
  if (selected.has("migrations")) results.push(checkMigrations(rootDir));
  if (selected.has("tsconfig-flags")) results.push(checkTsconfigFlags(rootDir));
  return results;
}

export function formatConstitutionalSummary(
  results: readonly ConstitutionalCheckResult[],
): string {
  const lines = ["Constitutional Fitness Gates:"];
  for (const res of results) {
    const badge = res.ok ? "PASS" : "FAIL";
    lines.push(`  [${badge}] ${res.name.padEnd(22)} ${res.detail}`);
    for (const v of res.violations) {
      lines.push(`         * ${v}`);
    }
  }
  return lines.join("\n");
}
