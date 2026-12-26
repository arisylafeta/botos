import { parseProdFile, UPFRONT_TOOL_BUILDERS_RULES } from "./ast-scan";
import {
  collectEnvAndDepsMetrics,
  collectGeneratedMetrics,
  collectProdFiles,
  readOptionalFileLoc,
} from "./fs-scan";
import { findCircularDepSccs, scanLayerViolations } from "./graph-scan";
import {
  type BaselineFile,
  type FileLocEntry,
  METRIC_DEFINITIONS,
  type MetricKey,
  type PackageLocSummary,
  type PackageName,
  type ScorecardReport,
} from "./types";

function computePercentile(sortedAsc: readonly number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil(p * sortedAsc.length) - 1),
  );
  return sortedAsc[idx] ?? 0;
}

function compareFileLocDesc(a: FileLocEntry, b: FileLocEntry): number {
  if (b.loc !== a.loc) return b.loc - a.loc;
  return a.file.localeCompare(b.file);
}

function topNFiles(
  entries: readonly FileLocEntry[],
  limit: number,
): FileLocEntry[] {
  return [...entries].sort(compareFileLocDesc).slice(0, limit);
}

function buildTargetMap(): Record<MetricKey, number> {
  const byKey = new Map<MetricKey, number>(
    METRIC_DEFINITIONS.map((def) => [def.key, def.target]),
  );
  const get = (key: MetricKey): number => byKey.get(key) ?? 0;
  return {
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
}

export function collectScorecard(rootDir: string): ScorecardReport {
  const rawProdFiles = collectProdFiles(rootDir);
  const parsedFiles = rawProdFiles.map(parseProdFile);

  const prodLocByPkg: Record<PackageName, PackageLocSummary> = {
    app: { files: 0, loc: 0 },
    cli: { files: 0, loc: 0 },
    server: { files: 0, loc: 0 },
    shared: { files: 0, loc: 0 },
    toolkit: { files: 0, loc: 0 },
  };

  let prodHandwrittenLoc = 0;
  const allLocs: number[] = [];
  const allFileLocs: FileLocEntry[] = [];
  const monolithsOver600: FileLocEntry[] = [];
  const monolithsOver500: FileLocEntry[] = [];

  const runtimeFiles: FileLocEntry[] = [];
  const approvalsFiles: FileLocEntry[] = [];
  const v2Files: FileLocEntry[] = [];

  let runtimeLoc = 0;
  let approvalsLoc = 0;
  let v2Loc = 0;

  let explicitAny = 0;
  let asAny = 0;
  let asNever = 0;
  let asUnknownAs = 0;
  let tsIgnore = 0;
  const typeEscapesByFile: Record<string, number> = {};

  const ssrfHelperFiles: string[] = [];
  const upfrontToolBuilders: string[] = [];
  let runtimeToolBuilders = 0;
  let toolsDirBuilders = 0;
  let otherServerToolBuilders = 0;

  for (const file of parsedFiles) {
    prodHandwrittenLoc += file.loc;
    allLocs.push(file.loc);
    allFileLocs.push({ file: file.file, loc: file.loc });

    const prevPkg = prodLocByPkg[file.pkg];
    prodLocByPkg[file.pkg] = {
      files: prevPkg.files + 1,
      loc: prevPkg.loc + file.loc,
    };

    if (file.loc > 600) {
      monolithsOver600.push({ file: file.file, loc: file.loc });
    }
    if (file.loc > 500) {
      monolithsOver500.push({ file: file.file, loc: file.loc });
    }

    if (file.file.startsWith("server/src/runtime/")) {
      runtimeLoc += file.loc;
      runtimeFiles.push({ file: file.file, loc: file.loc });
    } else if (file.file.startsWith("server/src/approvals/")) {
      approvalsLoc += file.loc;
      approvalsFiles.push({ file: file.file, loc: file.loc });
    } else if (file.file.startsWith("server/src/v2/")) {
      v2Loc += file.loc;
      v2Files.push({ file: file.file, loc: file.loc });
    }

    explicitAny += file.typeEscapes.explicitAny;
    asAny += file.typeEscapes.asAny;
    asNever += file.typeEscapes.asNever;
    asUnknownAs += file.typeEscapes.asUnknownAs;
    tsIgnore += file.typeEscapes.tsIgnore;
    if (file.typeEscapes.total > 0) {
      typeEscapesByFile[file.file] = file.typeEscapes.total;
    }

    if (file.hasSsrfHelper) {
      ssrfHelperFiles.push(file.file);
    }

    for (const builder of file.toolBuilders) {
      upfrontToolBuilders.push(builder);
      if (file.file.startsWith("server/src/runtime/")) {
        runtimeToolBuilders++;
      } else if (file.file.startsWith("server/src/tools/")) {
        toolsDirBuilders++;
      } else {
        otherServerToolBuilders++;
      }
    }
  }

  allLocs.sort((a, b) => a - b);
  monolithsOver600.sort(compareFileLocDesc);
  monolithsOver500.sort(compareFileLocDesc);
  ssrfHelperFiles.sort((a, b) => a.localeCompare(b));
  upfrontToolBuilders.sort((a, b) => a.localeCompare(b));

  const p95ProdFileLoc = computePercentile(allLocs, 0.95);
  const maxProdFileLoc =
    allLocs.length > 0 ? (allLocs[allLocs.length - 1] ?? 0) : 0;

  const { sccs, totalFiles: circularDepFiles } =
    findCircularDepSccs(parsedFiles);
  const layers = scanLayerViolations(parsedFiles);
  const generated = collectGeneratedMetrics(rootDir);
  const envAndDeps = collectEnvAndDepsMetrics(rootDir);

  const bootFiles: Record<string, number> = {
    "server/src/app.ts": readOptionalFileLoc(rootDir, "server/src/app.ts"),
    "server/src/config.ts": readOptionalFileLoc(
      rootDir,
      "server/src/config.ts",
    ),
    "server/src/index.ts": readOptionalFileLoc(rootDir, "server/src/index.ts"),
  };
  const serverBootLoc =
    (bootFiles["server/src/index.ts"] ?? 0) +
    (bootFiles["server/src/app.ts"] ?? 0) +
    (bootFiles["server/src/config.ts"] ?? 0);

  const totalTypeEscapes =
    explicitAny + asAny + asNever + asUnknownAs + tsIgnore;

  const metrics: Record<MetricKey, number> = {
    prod_handwritten_loc: prodHandwrittenLoc,
    checked_in_generated_loc: generated.checkedInGeneratedLoc,
    monoliths_over_600_loc: monolithsOver600.length,
    monoliths_over_500_loc: monolithsOver500.length,
    p95_prod_file_loc: p95ProdFileLoc,
    max_prod_file_loc: maxProdFileLoc,
    circular_dep_sccs: sccs.length,
    circular_dep_files: circularDepFiles,
    db_schema_upward_imports: layers.dbSchemaUpwardImports.length,
    transport_direct_db_imports: layers.transportDirectDbFiles.length,
    server_imports_agent_computer: layers.serverImportsAgentComputer.length,
    type_safety_escapes: totalTypeEscapes,
    forbidden_runtime_deps: layers.forbiddenRuntimeDeps.length,
    duplicate_ssrf_helpers: ssrfHelperFiles.length,
    runtime_loc: runtimeLoc,
    approvals_loc: approvalsLoc,
    server_boot_loc: serverBootLoc,
    v2_loopback_proxy_loc: v2Loc,
    server_direct_deps: envAndDeps.serverDirectDeps,
    dead_orval_files: generated.deadOrvalFiles,
    env_example_lines: envAndDeps.envExampleLines,
    env_example_vars: envAndDeps.envExampleVars,
    upfront_tool_builders_count: upfrontToolBuilders.length,
  };

  return {
    schemaVersion: 1,
    metrics,
    targets: buildTargetMap(),
    breakdowns: {
      prod_loc_by_package: prodLocByPkg,
      generated_loc_by_group: generated.generatedLocByGroup,
      type_safety_escapes_by_kind: {
        explicitAny,
        asAny,
        asNever,
        asUnknownAs,
        tsIgnore,
      },
      forbidden_runtime_deps_by_pkg: layers.forbiddenRuntimeDepsByPkg,
      server_boot_loc_by_file: bootFiles,
      subsystem_largest_files: {
        runtime: topNFiles(runtimeFiles, 5),
        approvals: topNFiles(approvalsFiles, 5),
        v2: topNFiles(v2Files, 5),
      },
      upfront_tool_builders_rules: UPFRONT_TOOL_BUILDERS_RULES,
      upfront_tool_builders_by_area: {
        runtime: runtimeToolBuilders,
        tools: toolsDirBuilders,
        other_server: otherServerToolBuilders,
      },
    },
    offenders: {
      monoliths_over_600_loc: monolithsOver600,
      monoliths_over_500_loc: monolithsOver500,
      circular_dep_sccs: sccs,
      db_schema_upward_imports: layers.dbSchemaUpwardImports,
      transport_direct_db_imports: layers.transportDirectDbFiles,
      server_imports_agent_computer: layers.serverImportsAgentComputer,
      type_safety_escapes: typeEscapesByFile,
      forbidden_runtime_deps: layers.forbiddenRuntimeDeps,
      duplicate_ssrf_helpers: ssrfHelperFiles,
      upfront_tool_builders_count: upfrontToolBuilders,
      largest_prod_files: topNFiles(allFileLocs, 10),
    },
  };
}

export function buildBaselineFile(report: ScorecardReport): BaselineFile {
  return {
    schemaVersion: 1,
    metrics: report.metrics,
    offenders: report.offenders,
  };
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    const sorted: Record<string, unknown> = {};
    for (const [key, nested] of entries) {
      sorted[key] = sortKeysDeep(nested);
    }
    return sorted;
  }
  return value;
}

export function stableJsonStringify(value: unknown): string {
  return `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`;
}
