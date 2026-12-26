import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectScorecard, stableJsonStringify } from "./scorecard/report";

const SCORECARD_CLI = path.resolve(import.meta.dir, "oss-scorecard.ts");
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createFixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "oss-scorecard-test-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(dir, relPath);
    mkdirSync(path.dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
  }
  return dir;
}

function runCli(args: readonly string[]): {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
} {
  const proc = Bun.spawnSync(["bun", SCORECARD_CLI, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

function baseHealthyFiles(): Record<string, string> {
  return {
    "server/package.json": JSON.stringify(
      { name: "server", dependencies: { hono: "^4.0.0", zod: "^4.0.0" } },
      null,
      2,
    ),
    ".env.example": "DATABASE_URL=postgres://localhost/app\n# PORT=3001\n",
    "server/src/index.ts": "export const boot = () => 'ok';\n",
    "server/src/app.ts": "export const app = () => 'ok';\n",
    "server/src/config.ts": "export const config = { port: 3001 };\n",
    "server/src/db/schema/users.ts":
      'import { pgTable, text } from "drizzle-orm/pg-core";\nexport const users = pgTable("users", { id: text("id") });\n',
    "server/src/routes/health.ts":
      "export function health() { return { ok: true }; }\n",
    "server/src/runtime/core.ts":
      'export function createCoreTool() { return { name: "core" }; }\n',
    "server/src/approvals/policy.ts":
      "export function allow() { return true; }\n",
    "server/src/v2/proxy.ts": "export const v2 = {};\n",
    "server/src/net/safe-fetch.ts":
      "export function isPrivateIp(ip: string): boolean { return ip.startsWith('10.'); }\n",
    "shared/types.ts": "export interface SharedId { readonly id: string; }\n",
    "toolkit/src/index.ts": "export const toolkitVersion = 1;\n",
    "cli/src/index.ts": "export const cliVersion = 1;\n",
    "app/src/main.tsx": "export const App = () => <div>ok</div>;\n",
  };
}

function writeBaselineFixture(root: string): string {
  const baselinePath = path.join(
    root,
    "scripts",
    "oss-scorecard.baseline.json",
  );
  const res = runCli([
    "--root",
    root,
    "--baseline",
    baselinePath,
    "--write-baseline",
  ]);
  expect(res.exitCode).toBe(0);
  return baselinePath;
}

describe("oss-scorecard determinism and baseline ratchet", () => {
  test("produces byte-for-byte identical JSON across consecutive runs", () => {
    const root = createFixture({
      ...baseHealthyFiles(),
      "server/src/comments-only.ts": [
        "// import { fake } from '../../../agent-computer/src/egress';",
        '/* const nope = "foo as any as never as unknown as string"; */',
        "const str = \"// @ts-ignore import { of } from 'rxjs';\";",
        "export const clean = str.length;",
      ].join("\n"),
    });

    const first = runCli(["--root", root, "--json"]);
    const second = runCli(["--root", root, "--json"]);
    expect(first.exitCode).toBe(0);
    expect(second.exitCode).toBe(0);
    expect(first.stdout).toBe(second.stdout);

    const parsed = collectScorecard(root);
    expect(parsed.metrics.server_imports_agent_computer).toBe(0);
    expect(parsed.metrics.type_safety_escapes).toBe(0);
    expect(parsed.metrics.forbidden_runtime_deps).toBe(0);
    expect(parsed.metrics.duplicate_ssrf_helpers).toBe(1);
    expect(parsed.metrics.server_direct_deps).toBe(2);
    expect(parsed.metrics.env_example_lines).toBe(2);
    expect(parsed.metrics.env_example_vars).toBe(2);
    expect(parsed.metrics.upfront_tool_builders_count).toBe(1);
    expect(stableJsonStringify(parsed)).toBe(first.stdout);
  });

  test("excludes tests, specs, generated files, and prefers shared/src when present", () => {
    const root = createFixture({
      ...baseHealthyFiles(),
      "shared/src/core.ts": "export const fromSharedSrc = 1;\n",
      "shared/ignored-outside-src.ts": "const bad = 1 as any;\n",
      "server/src/foo.test.ts": "const testAny = 1 as any;\n",
      "server/src/bar.spec.ts":
        'import { of } from "rxjs";\nexport const x = of(1);\n',
      "server/src/tests/helper.ts": "const x = 1 as never;\n",
      "server/src/__tests__/helper.ts": "const x = 1 as unknown as string;\n",
      "app/src/routeTree.gen.ts": "export const tree = 1 as any;\n",
      "app/src/lib/api/generated/client.ts": "export const gen = 1 as any;\n",
      "mobile/src/api/generated/types.ts": "export type Gen = any;\n",
    });

    const report = collectScorecard(root);
    expect(report.metrics.type_safety_escapes).toBe(0);
    expect(report.metrics.forbidden_runtime_deps).toBe(0);
    expect(report.metrics.dead_orval_files).toBe(2);
    expect(report.metrics.checked_in_generated_loc).toBe(2);
    expect(report.breakdowns.prod_loc_by_package.shared.files).toBe(1);
  });

  test("ratchet PASSES on identical and strictly improved fixtures", () => {
    const root = createFixture({
      ...baseHealthyFiles(),
      "server/src/legacy.ts": "export const legacy = (1 as any);\n",
    });
    const baselinePath = writeBaselineFixture(root);

    const same = runCli([
      "--root",
      root,
      "--baseline",
      baselinePath,
      "--check",
    ]);
    expect(same.exitCode).toBe(0);
    expect(same.stdout).toContain("OSS Scorecard Ratchet PASSED");

    // Improve: remove `as any` escape
    writeFileSync(
      path.join(root, "server/src/legacy.ts"),
      "export const legacy: number = 1;\n",
      "utf8",
    );
    const improved = runCli([
      "--root",
      root,
      "--baseline",
      baselinePath,
      "--check",
    ]);
    expect(improved.exitCode).toBe(0);
    expect(improved.stdout).toContain("IMPROVED");
    expect(improved.stdout).toContain("OSS Scorecard Ratchet PASSED");
  });

  test("ratchet FAILS on type safety escape regression (as any, : any, as never, as unknown as, @ts-ignore)", () => {
    const root = createFixture(baseHealthyFiles());
    const baselinePath = writeBaselineFixture(root);

    writeFileSync(
      path.join(root, "server/src/index.ts"),
      "export const boot = (x: unknown) => x as any;\n",
      "utf8",
    );
    const res = runCli(["--root", root, "--baseline", baselinePath, "--check"]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("type_safety_escapes");
    expect(res.stderr).toContain("server/src/index.ts");

    // Also test ts-ignore comment directive and double-cast in JSX file
    writeFileSync(
      path.join(root, "app/src/main.tsx"),
      "export const App = () => {\n  // @ts-ignore\n  const v = 1 as unknown as string;\n  return <div>{v}</div>;\n};\n",
      "utf8",
    );
    const report = collectScorecard(root);
    expect(report.offenders.type_safety_escapes["app/src/main.tsx"]).toBe(2);
    expect(report.breakdowns.type_safety_escapes_by_kind.tsIgnore).toBe(1);
    expect(report.breakdowns.type_safety_escapes_by_kind.asUnknownAs).toBe(1);
  });

  test("ratchet FAILS on >600L monolith regression and names offending file", () => {
    const root = createFixture(baseHealthyFiles());
    const baselinePath = writeBaselineFixture(root);

    const lines = Array.from(
      { length: 605 },
      (_, idx) => `export const line_${idx} = ${idx};`,
    ).join("\n");
    writeFileSync(path.join(root, "server/src/monolith.ts"), `${lines}\n`);

    const res = runCli(["--root", root, "--baseline", baselinePath, "--check"]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("monoliths_over_600_loc");
    expect(res.stderr).toContain("monoliths_over_500_loc");
    expect(res.stderr).toContain("server/src/monolith.ts");
  });

  test("ratchet FAILS on circular dependency SCC regression (including .js -> .ts resolution)", () => {
    const root = createFixture(baseHealthyFiles());
    const baselinePath = writeBaselineFixture(root);

    writeFileSync(
      path.join(root, "server/src/cycle-a.ts"),
      'import { b } from "./cycle-b.js";\nexport const a = () => b;\n',
      "utf8",
    );
    writeFileSync(
      path.join(root, "server/src/cycle-b.ts"),
      'import { a } from "./cycle-a";\nexport const b = () => a;\n',
      "utf8",
    );

    const res = runCli(["--root", root, "--baseline", baselinePath, "--check"]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("circular_dep_sccs");
    expect(res.stderr).toContain("circular_dep_files");
    expect(res.stderr).toContain("server/src/cycle-a.ts");
    expect(res.stderr).toContain("server/src/cycle-b.ts");
  });

  test("ratchet FAILS on forbidden runtime dep imports (rxjs, ai, cel-js, @ag-ui/client)", () => {
    const root = createFixture(baseHealthyFiles());
    const baselinePath = writeBaselineFixture(root);

    writeFileSync(
      path.join(root, "server/src/bad-stream.ts"),
      'import { of } from "rxjs";\nimport { streamText } from "ai";\nexport { of, streamText };\n',
      "utf8",
    );

    const res = runCli(["--root", root, "--baseline", baselinePath, "--check"]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("forbidden_runtime_deps");
    expect(res.stderr).toContain("server/src/bad-stream.ts");
    expect(res.stderr).toContain("rxjs");
    expect(res.stderr).toContain("ai");
  });

  test("ratchet FAILS on db/schema upward import violation", () => {
    const root = createFixture(baseHealthyFiles());
    const baselinePath = writeBaselineFixture(root);

    writeFileSync(
      path.join(root, "server/src/db/schema/users.ts"),
      'import { pgTable, text } from "drizzle-orm/pg-core";\nimport type { Policy } from "../../approvals/policy";\nexport const users = pgTable("users", { id: text("id") });\nexport type P = Policy;\n',
      "utf8",
    );

    const res = runCli(["--root", root, "--baseline", baselinePath, "--check"]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("db_schema_upward_imports");
    expect(res.stderr).toContain("server/src/db/schema/users.ts");
    expect(res.stderr).toContain("../../approvals/policy");
  });

  test("ratchet FAILS on routes/transport importing drizzle-orm or ../db", () => {
    const root = createFixture(baseHealthyFiles());
    const baselinePath = writeBaselineFixture(root);

    writeFileSync(
      path.join(root, "server/src/routes/health.ts"),
      'import { eq } from "drizzle-orm";\nexport const h = eq;\n',
      "utf8",
    );
    mkdirSync(path.join(root, "server/src/transport"), { recursive: true });
    writeFileSync(
      path.join(root, "server/src/transport/orders.ts"),
      'import { users } from "../db/schema/users";\nexport const o = users;\n',
      "utf8",
    );

    const res = runCli(["--root", root, "--baseline", baselinePath, "--check"]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("transport_direct_db_imports");
    expect(res.stderr).toContain("server/src/routes/health.ts");
    expect(res.stderr).toContain("server/src/transport/orders.ts");
  });

  test("ratchet FAILS on server/src importing agent-computer/ (but ignores comments)", () => {
    const root = createFixture(baseHealthyFiles());
    const baselinePath = writeBaselineFixture(root);

    writeFileSync(
      path.join(root, "server/src/leak.ts"),
      'export { check } from "../../../agent-computer/src/egress";\n',
      "utf8",
    );

    const res = runCli(["--root", root, "--baseline", baselinePath, "--check"]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("server_imports_agent_computer");
    expect(res.stderr).toContain("server/src/leak.ts");
  });

  test("ratchet FAILS on duplicate SSRF helper regression", () => {
    const root = createFixture(baseHealthyFiles());
    const baselinePath = writeBaselineFixture(root);

    writeFileSync(
      path.join(root, "server/src/dup-ssrf.ts"),
      "export function isBlockedIp(host: string): boolean { return host === '127.0.0.1'; }\n",
      "utf8",
    );

    const res = runCli(["--root", root, "--baseline", baselinePath, "--check"]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("duplicate_ssrf_helpers");
    expect(res.stderr).toContain("server/src/dup-ssrf.ts");
  });

  test("counts upfront defineTool calls while excluding deferred tools", () => {
    const root = createFixture({
      ...baseHealthyFiles(),
      "server/src/tools/search.tool.ts": [
        "declare function defineTool(spec: Record<string, unknown>): unknown;",
        'export const upfront = defineTool({ name: "core_search" });',
        'export const lazyA = defineTool({ name: "deferred_a", deferred: true });',
        'export const lazyB = defineTool({ name: "deferred_b", tier: "deferred" });',
      ].join("\n"),
    });

    const report = collectScorecard(root);
    // 1 from createCoreTool + 1 upfront defineTool (2 deferred tools excluded)
    expect(report.metrics.upfront_tool_builders_count).toBe(2);
    expect(report.offenders.upfront_tool_builders_count).toContain(
      "server/src/tools/search.tool.ts:defineTool(core_search)",
    );
  });
});
