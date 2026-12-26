import {
  type BaselineFile,
  type FileLocEntry,
  type FileSpecifierEntry,
  METRIC_DEFINITIONS,
  type MetricKey,
  type MetricRegression,
  type RatchetResult,
  type ScorecardOffenders,
  type ScorecardReport,
} from "./types";

function diffFileLocOffenders(
  current: readonly FileLocEntry[],
  baseline: readonly FileLocEntry[] | undefined,
): string[] {
  if (!baseline) {
    return current.map((e) => `${e.file} (${e.loc} LOC)`);
  }
  const baseMap = new Map(baseline.map((e) => [e.file, e.loc]));
  const addedOrGrown = current
    .filter((e) => {
      const prev = baseMap.get(e.file);
      return prev === undefined || e.loc > prev;
    })
    .map((e) => {
      const prev = baseMap.get(e.file);
      return prev === undefined
        ? `${e.file} (new: ${e.loc} LOC)`
        : `${e.file} (${prev} -> ${e.loc} LOC)`;
    });
  return addedOrGrown.length > 0
    ? addedOrGrown
    : current.map((e) => `${e.file} (${e.loc} LOC)`);
}

function diffFileSpecifierOffenders(
  current: readonly FileSpecifierEntry[],
  baseline: readonly FileSpecifierEntry[] | undefined,
): string[] {
  const format = (e: FileSpecifierEntry): string =>
    `${e.file} (imports "${e.specifier}")`;
  if (!baseline) return current.map(format);
  const remaining = new Map<string, number>();
  for (const e of baseline) {
    const key = `${e.file}\0${e.specifier}`;
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  const added: string[] = [];
  for (const e of current) {
    const key = `${e.file}\0${e.specifier}`;
    const left = remaining.get(key) ?? 0;
    if (left > 0) {
      remaining.set(key, left - 1);
    } else {
      added.push(format(e));
    }
  }
  return added.length > 0 ? added : current.map(format);
}

function diffStringOffenders(
  current: readonly string[],
  baseline: readonly string[] | undefined,
): string[] {
  if (!baseline) return [...current];
  const baseSet = new Set(baseline);
  const added = current.filter((item) => !baseSet.has(item));
  return added.length > 0 ? added : [...current];
}

function diffSccOffenders(
  current: readonly (readonly string[])[],
  baseline: readonly (readonly string[])[] | undefined,
): string[] {
  const format = (comp: readonly string[]): string =>
    `[${comp.length} files] ${comp.join(" <-> ")}`;
  if (!baseline) return current.map(format);
  const baseKeys = new Set(baseline.map((c) => c.join("\0")));
  const changed = current.filter((c) => !baseKeys.has(c.join("\0")));
  return (changed.length > 0 ? changed : current).map(format);
}

function diffTypeEscapeOffenders(
  current: Record<string, number>,
  baseline: Record<string, number> | undefined,
): string[] {
  const keys = Object.keys(current).sort((a, b) => a.localeCompare(b));
  if (!baseline) {
    return keys.map((file) => `${file} (${current[file] ?? 0})`);
  }
  const regressed: string[] = [];
  for (const file of keys) {
    const cur = current[file] ?? 0;
    const prev = baseline[file] ?? 0;
    if (cur > prev) {
      regressed.push(`${file} (+${cur - prev}: ${prev} -> ${cur})`);
    }
  }
  return regressed.length > 0
    ? regressed
    : keys.map((file) => `${file} (${current[file] ?? 0})`);
}

function offendersForMetric(
  key: MetricKey,
  current: ScorecardReport,
  baseline: BaselineFile,
): string[] {
  const baseOff = baseline.offenders;
  switch (key) {
    case "monoliths_over_600_loc":
      return diffFileLocOffenders(
        current.offenders.monoliths_over_600_loc,
        baseOff?.monoliths_over_600_loc,
      );
    case "monoliths_over_500_loc":
      return diffFileLocOffenders(
        current.offenders.monoliths_over_500_loc,
        baseOff?.monoliths_over_500_loc,
      );
    case "circular_dep_sccs":
    case "circular_dep_files":
      return diffSccOffenders(
        current.offenders.circular_dep_sccs,
        baseOff?.circular_dep_sccs,
      );
    case "db_schema_upward_imports":
      return diffFileSpecifierOffenders(
        current.offenders.db_schema_upward_imports,
        baseOff?.db_schema_upward_imports,
      );
    case "transport_direct_db_imports":
      return diffStringOffenders(
        current.offenders.transport_direct_db_imports,
        baseOff?.transport_direct_db_imports,
      );
    case "server_imports_agent_computer":
      return diffFileSpecifierOffenders(
        current.offenders.server_imports_agent_computer,
        baseOff?.server_imports_agent_computer,
      );
    case "type_safety_escapes":
      return diffTypeEscapeOffenders(
        current.offenders.type_safety_escapes,
        baseOff?.type_safety_escapes,
      );
    case "forbidden_runtime_deps":
      return diffFileSpecifierOffenders(
        current.offenders.forbidden_runtime_deps,
        baseOff?.forbidden_runtime_deps,
      );
    case "duplicate_ssrf_helpers":
      return diffStringOffenders(
        current.offenders.duplicate_ssrf_helpers,
        baseOff?.duplicate_ssrf_helpers,
      );
    case "upfront_tool_builders_count":
      return diffStringOffenders(
        current.offenders.upfront_tool_builders_count,
        baseOff?.upfront_tool_builders_count,
      );
    case "max_prod_file_loc":
    case "p95_prod_file_loc":
    case "prod_handwritten_loc":
      return diffFileLocOffenders(
        current.offenders.largest_prod_files,
        baseOff?.largest_prod_files,
      );
    case "runtime_loc":
      return current.breakdowns.subsystem_largest_files.runtime.map(
        (e) => `${e.file} (${e.loc} LOC)`,
      );
    case "approvals_loc":
      return current.breakdowns.subsystem_largest_files.approvals.map(
        (e) => `${e.file} (${e.loc} LOC)`,
      );
    case "v2_loopback_proxy_loc":
      return current.breakdowns.subsystem_largest_files.v2.map(
        (e) => `${e.file} (${e.loc} LOC)`,
      );
    case "server_boot_loc":
      return Object.entries(current.breakdowns.server_boot_loc_by_file)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([file, loc]) => `${file} (${loc} LOC)`);
    case "server_direct_deps":
      return ["server/package.json"];
    case "env_example_lines":
    case "env_example_vars":
      return [".env.example"];
    case "checked_in_generated_loc":
    case "dead_orval_files":
      return Object.entries(current.breakdowns.generated_loc_by_group)
        .filter(([, info]) => info.files > 0)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(
          ([group, info]) => `${group} (${info.files} files, ${info.loc} LOC)`,
        );
  }
}

export function evaluateRatchet(
  current: ScorecardReport,
  baseline: BaselineFile,
): RatchetResult {
  const regressions: MetricRegression[] = [];
  const improved: MetricKey[] = [];

  for (const def of METRIC_DEFINITIONS) {
    const cur = current.metrics[def.key];
    const base = baseline.metrics[def.key];
    if (base === undefined) continue;
    if (cur > base) {
      regressions.push({
        key: def.key,
        label: def.label,
        baseline: base,
        current: cur,
        delta: cur - base,
        offenders: offendersForMetric(def.key, current, baseline),
      });
    } else if (cur < base) {
      improved.push(def.key);
    }
  }

  return {
    ok: regressions.length === 0,
    regressions,
    improved,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseBaselineFile(rawJson: string): BaselineFile {
  const parsed: unknown = JSON.parse(rawJson);
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.metrics)) {
    throw new Error("Invalid baseline file: expected object with `metrics`");
  }
  const metricsMap = new Map<MetricKey, number>();
  for (const def of METRIC_DEFINITIONS) {
    const val = parsed.metrics[def.key];
    if (typeof val === "number" && Number.isFinite(val)) {
      metricsMap.set(def.key, val);
    }
  }
  const get = (key: MetricKey): number => metricsMap.get(key) ?? 0;
  const metrics: Record<MetricKey, number> = {
    prod_handwritten_loc: get("prod_handwritten_loc"),
    checked_in_generated_loc: get("checked_in_generated_loc"),
    monoliths_over_600_loc: get("monoliths_over_600_loc"),
    monoliths_over_500_loc: get("monoliths_over_500_loc"),
    p95_prod_file_loc: get("p95_prod_file_loc"),
    max_prod_file_loc: get("max_prod_file_loc"),
    circular_dep_sccs: get("circular_dep_sccs"),
    circular_dep_files: get("circular_dep_files"),
    db_schema_upward_imports: get("db_schema_upward_imports"),
    transport_direct_db_imports: get("transport_direct_db_imports"),
    server_imports_agent_computer: get("server_imports_agent_computer"),
    type_safety_escapes: get("type_safety_escapes"),
    forbidden_runtime_deps: get("forbidden_runtime_deps"),
    duplicate_ssrf_helpers: get("duplicate_ssrf_helpers"),
    runtime_loc: get("runtime_loc"),
    approvals_loc: get("approvals_loc"),
    server_boot_loc: get("server_boot_loc"),
    v2_loopback_proxy_loc: get("v2_loopback_proxy_loc"),
    server_direct_deps: get("server_direct_deps"),
    dead_orval_files: get("dead_orval_files"),
    env_example_lines: get("env_example_lines"),
    env_example_vars: get("env_example_vars"),
    upfront_tool_builders_count: get("upfront_tool_builders_count"),
  };

  let offenders: Partial<ScorecardOffenders> | undefined;
  if (isPlainRecord(parsed.offenders)) {
    offenders = parsePartialOffenders(parsed.offenders);
  }

  return {
    schemaVersion: 1,
    metrics,
    ...(offenders ? { offenders } : {}),
  };
}

function parseFileLocEntries(value: unknown): FileLocEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: FileLocEntry[] = [];
  for (const item of value) {
    if (
      isPlainRecord(item) &&
      typeof item.file === "string" &&
      typeof item.loc === "number"
    ) {
      out.push({ file: item.file, loc: item.loc });
    }
  }
  return out;
}

function parseFileSpecEntries(
  value: unknown,
): FileSpecifierEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: FileSpecifierEntry[] = [];
  for (const item of value) {
    if (
      isPlainRecord(item) &&
      typeof item.file === "string" &&
      typeof item.specifier === "string"
    ) {
      out.push({ file: item.file, specifier: item.specifier });
    }
  }
  return out;
}

function parseStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

function parseStringMatrix(value: unknown): string[][] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[][] = [];
  for (const row of value) {
    const parsed = parseStringArray(row);
    if (parsed) out.push(parsed);
  }
  return out;
}

function parseNumberRecord(value: unknown): Record<string, number> | undefined {
  if (!isPlainRecord(value)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "number") out[k] = v;
  }
  return out;
}

function parsePartialOffenders(
  raw: Record<string, unknown>,
): Partial<ScorecardOffenders> {
  return {
    monoliths_over_600_loc: parseFileLocEntries(raw.monoliths_over_600_loc),
    monoliths_over_500_loc: parseFileLocEntries(raw.monoliths_over_500_loc),
    circular_dep_sccs: parseStringMatrix(raw.circular_dep_sccs),
    db_schema_upward_imports: parseFileSpecEntries(
      raw.db_schema_upward_imports,
    ),
    transport_direct_db_imports: parseStringArray(
      raw.transport_direct_db_imports,
    ),
    server_imports_agent_computer: parseFileSpecEntries(
      raw.server_imports_agent_computer,
    ),
    type_safety_escapes: parseNumberRecord(raw.type_safety_escapes),
    forbidden_runtime_deps: parseFileSpecEntries(raw.forbidden_runtime_deps),
    duplicate_ssrf_helpers: parseStringArray(raw.duplicate_ssrf_helpers),
    upfront_tool_builders_count: parseStringArray(
      raw.upfront_tool_builders_count,
    ),
    largest_prod_files: parseFileLocEntries(raw.largest_prod_files),
  };
}

export function formatTable(
  report: ScorecardReport,
  baseline: BaselineFile | null,
  elapsedMs: number,
): string {
  const lines: string[] = [];
  lines.push("OSS Architectural Health Scorecard");
  lines.push("=".repeat(96));

  const header = [
    "Metric".padEnd(32),
    "Baseline".padStart(10),
    "Current".padStart(10),
    "Delta".padStart(10),
    "Target".padStart(10),
    "Status".padStart(14),
  ].join("  ");
  lines.push(header);
  lines.push("-".repeat(96));

  for (const def of METRIC_DEFINITIONS) {
    const cur = report.metrics[def.key];
    const base = baseline?.metrics[def.key];
    const delta = base !== undefined ? cur - base : null;
    const deltaStr =
      delta === null
        ? "-"
        : delta === 0
          ? "0"
          : delta > 0
            ? `+${delta}`
            : `${delta}`;
    const status =
      base === undefined
        ? "NO BASELINE"
        : cur > base
          ? "REGRESSED"
          : cur < base
            ? "IMPROVED"
            : cur <= def.target
              ? "AT TARGET"
              : "PASS";
    lines.push(
      [
        def.key.padEnd(32),
        (base !== undefined ? String(base) : "-").padStart(10),
        String(cur).padStart(10),
        deltaStr.padStart(10),
        `<=${def.target}`.padStart(10),
        status.padStart(14),
      ].join("  "),
    );
  }

  lines.push("-".repeat(96));
  lines.push("Prod Handwritten LOC by Package:");
  for (const pkg of ["server", "app", "shared", "toolkit", "cli"] as const) {
    const summary = report.breakdowns.prod_loc_by_package[pkg];
    lines.push(
      `  ${pkg.padEnd(10)} ${String(summary.files).padStart(5)} files   ${String(summary.loc).padStart(8)} LOC`,
    );
  }
  lines.push(
    `Completed in ${elapsedMs.toFixed(0)} ms (${METRIC_DEFINITIONS.length} metrics)`,
  );
  return lines.join("\n");
}

export function formatRatchetFailure(result: RatchetResult): string {
  const lines: string[] = [];
  lines.push(
    `OSS Scorecard Ratchet FAILED (${result.regressions.length} regressed metric${result.regressions.length === 1 ? "" : "s"}):`,
  );
  for (const reg of result.regressions) {
    lines.push(
      `\n- ${reg.key} (${reg.label}): baseline=${reg.baseline}, current=${reg.current}, delta=+${reg.delta}`,
    );
    if (reg.offenders.length > 0) {
      lines.push("  Offenders:");
      for (const offender of reg.offenders) {
        lines.push(`    * ${offender}`);
      }
    }
  }
  return lines.join("\n");
}
