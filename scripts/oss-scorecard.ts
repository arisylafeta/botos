#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  evaluateRatchet,
  formatRatchetFailure,
  formatTable,
  parseBaselineFile,
} from "./scorecard/ratchet";
import {
  buildBaselineFile,
  collectScorecard,
  stableJsonStringify,
} from "./scorecard/report";
import type { BaselineFile } from "./scorecard/types";

interface CliOptions {
  readonly json: boolean;
  readonly writeBaseline: boolean;
  readonly check: boolean;
  readonly help: boolean;
  readonly rootDir: string;
  readonly baselinePath: string;
}

const DEFAULT_ROOT = path.resolve(import.meta.dir, "..");

function printUsage(): void {
  const usage = [
    "Usage: bun scripts/oss-scorecard.ts [options]",
    "",
    "Options:",
    "  --json              Emit deterministic JSON report",
    "  --write-baseline    Write scripts/oss-scorecard.baseline.json (or --baseline)",
    "  --check             One-way ratchet gate (exit 1 if any metric > baseline)",
    "  --root <dir>        Repository root to scan (default: repo root)",
    "  --baseline <path>   Baseline JSON path (default: <root>/scripts/oss-scorecard.baseline.json)",
    "  -h, --help          Show this help text",
  ].join("\n");
  console.log(usage);
}

function parseArgs(argv: readonly string[]): CliOptions {
  let json = false;
  let writeBaseline = false;
  let check = false;
  let help = false;
  let rootDir = DEFAULT_ROOT;
  let baselineOverride: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--json") {
      json = true;
    } else if (arg === "--write-baseline") {
      writeBaseline = true;
    } else if (arg === "--check") {
      check = true;
    } else if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--root") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("Missing value for --root");
      }
      rootDir = path.resolve(next);
      i++;
    } else if (arg.startsWith("--root=")) {
      rootDir = path.resolve(arg.slice("--root=".length));
    } else if (arg === "--baseline") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("Missing value for --baseline");
      }
      baselineOverride = path.resolve(next);
      i++;
    } else if (arg.startsWith("--baseline=")) {
      baselineOverride = path.resolve(arg.slice("--baseline=".length));
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  const baselinePath =
    baselineOverride ??
    path.join(rootDir, "scripts", "oss-scorecard.baseline.json");

  return { json, writeBaseline, check, help, rootDir, baselinePath };
}

function loadBaseline(baselinePath: string): BaselineFile | null {
  if (!existsSync(baselinePath)) return null;
  const raw = readFileSync(baselinePath, "utf8");
  return parseBaselineFile(raw);
}

function main(): number {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    printUsage();
    return 2;
  }

  if (options.help) {
    printUsage();
    return 0;
  }

  const startedAt = performance.now();
  const report = collectScorecard(options.rootDir);
  const elapsedMs = performance.now() - startedAt;

  if (options.writeBaseline) {
    const baseline = buildBaselineFile(report);
    mkdirSync(path.dirname(options.baselinePath), { recursive: true });
    writeFileSync(options.baselinePath, stableJsonStringify(baseline), "utf8");
    if (options.json) {
      process.stdout.write(stableJsonStringify(report));
    } else {
      console.log(`Wrote baseline to ${options.baselinePath}`);
      console.log(formatTable(report, baseline, elapsedMs));
    }
    return 0;
  }

  if (options.check) {
    const baseline = loadBaseline(options.baselinePath);
    if (!baseline) {
      console.error(
        `Error: Baseline file not found at ${options.baselinePath}. Run \`bun scripts/oss-scorecard.ts --write-baseline\` first.`,
      );
      return 1;
    }
    const result = evaluateRatchet(report, baseline);
    if (options.json) {
      process.stdout.write(
        stableJsonStringify({
          ok: result.ok,
          regressions: result.regressions,
          improved: result.improved,
          report,
        }),
      );
      return result.ok ? 0 : 1;
    }
    if (!result.ok) {
      console.error(formatRatchetFailure(result));
      return 1;
    }
    console.log(formatTable(report, baseline, elapsedMs));
    console.log(
      `\nOSS Scorecard Ratchet PASSED (${result.improved.length} improved, 0 regressed).`,
    );
    return 0;
  }

  if (options.json) {
    process.stdout.write(stableJsonStringify(report));
    return 0;
  }

  const baseline = loadBaseline(options.baselinePath);
  console.log(formatTable(report, baseline, elapsedMs));
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
