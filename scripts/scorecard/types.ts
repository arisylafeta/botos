export type MetricKey =
  | "prod_handwritten_loc"
  | "checked_in_generated_loc"
  | "monoliths_over_600_loc"
  | "monoliths_over_500_loc"
  | "p95_prod_file_loc"
  | "max_prod_file_loc"
  | "circular_dep_sccs"
  | "circular_dep_files"
  | "db_schema_upward_imports"
  | "transport_direct_db_imports"
  | "server_imports_agent_computer"
  | "type_safety_escapes"
  | "forbidden_runtime_deps"
  | "duplicate_ssrf_helpers"
  | "runtime_loc"
  | "approvals_loc"
  | "server_boot_loc"
  | "v2_loopback_proxy_loc"
  | "server_direct_deps"
  | "dead_orval_files"
  | "env_example_lines"
  | "env_example_vars"
  | "upfront_tool_builders_count";

export type PackageName = "app" | "cli" | "server" | "shared" | "toolkit";

export interface MetricDefinition {
  readonly key: MetricKey;
  readonly label: string;
  readonly category:
    | "architecture"
    | "dx"
    | "modularity"
    | "runtime"
    | "security"
    | "size"
    | "types";
  readonly target: number;
  readonly unit: string;
}

export const METRIC_DEFINITIONS: readonly MetricDefinition[] = [
  {
    key: "prod_handwritten_loc",
    label: "Prod handwritten LOC",
    category: "size",
    target: 150000,
    unit: "loc",
  },
  {
    key: "checked_in_generated_loc",
    label: "Checked-in generated LOC",
    category: "size",
    target: 0,
    unit: "loc",
  },
  {
    key: "monoliths_over_600_loc",
    label: "Monoliths (>600 LOC)",
    category: "modularity",
    target: 0,
    unit: "files",
  },
  {
    key: "monoliths_over_500_loc",
    label: "Monoliths (>500 LOC)",
    category: "modularity",
    target: 0,
    unit: "files",
  },
  {
    key: "p95_prod_file_loc",
    label: "P95 prod file LOC",
    category: "modularity",
    target: 350,
    unit: "loc",
  },
  {
    key: "max_prod_file_loc",
    label: "Max prod file LOC",
    category: "modularity",
    target: 500,
    unit: "loc",
  },
  {
    key: "circular_dep_sccs",
    label: "Circular dep SCCs",
    category: "architecture",
    target: 0,
    unit: "sccs",
  },
  {
    key: "circular_dep_files",
    label: "Circular dep files",
    category: "architecture",
    target: 0,
    unit: "files",
  },
  {
    key: "db_schema_upward_imports",
    label: "DB schema upward imports",
    category: "architecture",
    target: 0,
    unit: "imports",
  },
  {
    key: "transport_direct_db_imports",
    label: "Transport direct DB imports",
    category: "architecture",
    target: 0,
    unit: "files",
  },
  {
    key: "server_imports_agent_computer",
    label: "Server imports agent-computer",
    category: "architecture",
    target: 0,
    unit: "imports",
  },
  {
    key: "type_safety_escapes",
    label: "Type safety escapes",
    category: "types",
    target: 0,
    unit: "escapes",
  },
  {
    key: "forbidden_runtime_deps",
    label: "Forbidden runtime dep imports",
    category: "runtime",
    target: 0,
    unit: "imports",
  },
  {
    key: "duplicate_ssrf_helpers",
    label: "SSRF IP-check helper files",
    category: "security",
    target: 1,
    unit: "files",
  },
  {
    key: "runtime_loc",
    label: "Runtime wrapper LOC",
    category: "runtime",
    target: 1200,
    unit: "loc",
  },
  {
    key: "approvals_loc",
    label: "Approvals subsystem LOC",
    category: "security",
    target: 800,
    unit: "loc",
  },
  {
    key: "server_boot_loc",
    label: "Server boot LOC (index+app+config)",
    category: "modularity",
    target: 500,
    unit: "loc",
  },
  {
    key: "v2_loopback_proxy_loc",
    label: "v2 loopback proxy LOC",
    category: "size",
    target: 0,
    unit: "loc",
  },
  {
    key: "server_direct_deps",
    label: "Server direct dependencies",
    category: "runtime",
    target: 20,
    unit: "deps",
  },
  {
    key: "dead_orval_files",
    label: "Dead Orval generated files",
    category: "size",
    target: 0,
    unit: "files",
  },
  {
    key: "env_example_lines",
    label: ".env.example lines",
    category: "dx",
    target: 60,
    unit: "lines",
  },
  {
    key: "env_example_vars",
    label: ".env.example distinct vars",
    category: "dx",
    target: 15,
    unit: "vars",
  },
  {
    key: "upfront_tool_builders_count",
    label: "Upfront tool builders/defs",
    category: "runtime",
    target: 12,
    unit: "builders",
  },
];

export interface FileLocEntry {
  readonly file: string;
  readonly loc: number;
}

export interface FileSpecifierEntry {
  readonly file: string;
  readonly specifier: string;
}

export interface PackageLocSummary {
  readonly files: number;
  readonly loc: number;
}

export interface TypeEscapeBreakdown {
  readonly explicitAny: number;
  readonly asAny: number;
  readonly asNever: number;
  readonly asUnknownAs: number;
  readonly tsIgnore: number;
}

export interface ScorecardBreakdowns {
  readonly prod_loc_by_package: Record<PackageName, PackageLocSummary>;
  readonly generated_loc_by_group: Record<string, PackageLocSummary>;
  readonly type_safety_escapes_by_kind: TypeEscapeBreakdown;
  readonly forbidden_runtime_deps_by_pkg: Record<string, number>;
  readonly server_boot_loc_by_file: Record<string, number>;
  readonly subsystem_largest_files: {
    readonly runtime: readonly FileLocEntry[];
    readonly approvals: readonly FileLocEntry[];
    readonly v2: readonly FileLocEntry[];
  };
  readonly upfront_tool_builders_rules: readonly string[];
  readonly upfront_tool_builders_by_area: {
    readonly runtime: number;
    readonly tools: number;
    readonly other_server: number;
  };
}

export interface ScorecardOffenders {
  readonly monoliths_over_600_loc: readonly FileLocEntry[];
  readonly monoliths_over_500_loc: readonly FileLocEntry[];
  readonly circular_dep_sccs: readonly (readonly string[])[];
  readonly db_schema_upward_imports: readonly FileSpecifierEntry[];
  readonly transport_direct_db_imports: readonly string[];
  readonly server_imports_agent_computer: readonly FileSpecifierEntry[];
  readonly type_safety_escapes: Record<string, number>;
  readonly forbidden_runtime_deps: readonly FileSpecifierEntry[];
  readonly duplicate_ssrf_helpers: readonly string[];
  readonly upfront_tool_builders_count: readonly string[];
  readonly largest_prod_files: readonly FileLocEntry[];
}

export interface ScorecardReport {
  readonly schemaVersion: 1;
  readonly metrics: Record<MetricKey, number>;
  readonly targets: Record<MetricKey, number>;
  readonly breakdowns: ScorecardBreakdowns;
  readonly offenders: ScorecardOffenders;
}

export interface BaselineFile {
  readonly schemaVersion: 1;
  readonly metrics: Record<MetricKey, number>;
  readonly offenders?: Partial<ScorecardOffenders>;
}

export interface MetricRegression {
  readonly key: MetricKey;
  readonly label: string;
  readonly baseline: number;
  readonly current: number;
  readonly delta: number;
  readonly offenders: readonly string[];
}

export interface RatchetResult {
  readonly ok: boolean;
  readonly regressions: readonly MetricRegression[];
  readonly improved: readonly MetricKey[];
}

export interface ProdSourceFile {
  readonly pkg: PackageName;
  readonly file: string;
  readonly loc: number;
  readonly text: string;
}

export interface ParsedProdFile extends ProdSourceFile {
  readonly imports: readonly string[];
  readonly typeEscapes: TypeEscapeBreakdown & { readonly total: number };
  readonly hasSsrfHelper: boolean;
  readonly toolBuilders: readonly string[];
}
