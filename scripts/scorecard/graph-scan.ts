import path from "node:path";
import type { FileSpecifierEntry, ParsedProdFile } from "./types";

const GRAPH_PACKAGES = new Set(["server", "shared", "toolkit", "app"]);

export const FORBIDDEN_RUNTIME_DEPS = [
  "ai",
  "rxjs",
  "cel-js",
  "@ag-ui/client",
] as const;

const AGENT_COMPUTER_RE = /(?:^|\/)agent-computer(?:\/|$)/;

function resolveRelativeImport(
  fromFile: string,
  specifier: string,
  knownFiles: ReadonlySet<string>,
): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = path.posix.normalize(
    path.posix.join(path.posix.dirname(fromFile), specifier),
  );
  const candidates: string[] = [];
  if (base.endsWith(".ts") || base.endsWith(".tsx")) {
    candidates.push(base);
  } else if (
    base.endsWith(".js") ||
    base.endsWith(".mjs") ||
    base.endsWith(".cjs")
  ) {
    const stem = base.replace(/\.(?:js|mjs|cjs)$/, "");
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  } else if (base.endsWith(".jsx")) {
    const stem = base.replace(/\.jsx$/, "");
    candidates.push(`${stem}.tsx`, `${stem}.ts`);
  } else {
    candidates.push(
      `${base}.ts`,
      `${base}.tsx`,
      `${base}/index.ts`,
      `${base}/index.tsx`,
    );
  }

  for (const candidate of candidates) {
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

export interface CircularDepResult {
  readonly sccs: readonly (readonly string[])[];
  readonly totalFiles: number;
}

/**
 * Iterative Tarjan strongly connected components algorithm (returns SCCs of size > 1).
 * Fully deterministic: nodes and adjacency lists are sorted lexicographically.
 */
export function findCircularDepSccs(
  files: readonly ParsedProdFile[],
): CircularDepResult {
  const scopedFiles = files.filter((f) => GRAPH_PACKAGES.has(f.pkg));
  const nodeSet = new Set(scopedFiles.map((f) => f.file));
  const sortedNodes = [...nodeSet].sort((a, b) => a.localeCompare(b));
  const adj = new Map<string, readonly string[]>();

  for (const file of scopedFiles) {
    const targets = new Set<string>();
    for (const specifier of file.imports) {
      const resolved = resolveRelativeImport(file.file, specifier, nodeSet);
      if (resolved && resolved !== file.file) {
        targets.add(resolved);
      }
    }
    adj.set(
      file.file,
      [...targets].sort((a, b) => a.localeCompare(b)),
    );
  }

  let nextIndex = 0;
  const indexMap = new Map<string, number>();
  const lowlinkMap = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const sccs: string[][] = [];

  interface Frame {
    readonly node: string;
    readonly neighbors: readonly string[];
    neighborIdx: number;
  }

  for (const startNode of sortedNodes) {
    if (indexMap.has(startNode)) continue;

    const callStack: Frame[] = [];
    const pushNode = (v: string): void => {
      indexMap.set(v, nextIndex);
      lowlinkMap.set(v, nextIndex);
      nextIndex++;
      tarjanStack.push(v);
      onStack.add(v);
      callStack.push({
        node: v,
        neighbors: adj.get(v) ?? [],
        neighborIdx: 0,
      });
    };

    pushNode(startNode);

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      if (!frame) break;

      if (frame.neighborIdx < frame.neighbors.length) {
        const w = frame.neighbors[frame.neighborIdx];
        frame.neighborIdx++;
        if (!w) continue;
        if (!indexMap.has(w)) {
          pushNode(w);
        } else if (onStack.has(w)) {
          const curLow = lowlinkMap.get(frame.node) ?? 0;
          const wIdx = indexMap.get(w) ?? 0;
          if (wIdx < curLow) {
            lowlinkMap.set(frame.node, wIdx);
          }
        }
      } else {
        callStack.pop();
        const v = frame.node;
        const vLow = lowlinkMap.get(v) ?? 0;
        const vIdx = indexMap.get(v) ?? 0;

        if (vLow === vIdx) {
          const component: string[] = [];
          while (tarjanStack.length > 0) {
            const popped = tarjanStack.pop();
            if (!popped) break;
            onStack.delete(popped);
            component.push(popped);
            if (popped === v) break;
          }
          if (component.length > 1) {
            component.sort((a, b) => a.localeCompare(b));
            sccs.push(component);
          }
        }

        const parentFrame = callStack[callStack.length - 1];
        if (parentFrame) {
          const parentLow = lowlinkMap.get(parentFrame.node) ?? 0;
          if (vLow < parentLow) {
            lowlinkMap.set(parentFrame.node, vLow);
          }
        }
      }
    }
  }

  sccs.sort((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""));
  const totalFiles = sccs.reduce((sum, comp) => sum + comp.length, 0);
  return { sccs, totalFiles };
}

function compareFileSpecifier(
  a: FileSpecifierEntry,
  b: FileSpecifierEntry,
): number {
  const byFile = a.file.localeCompare(b.file);
  if (byFile !== 0) return byFile;
  return a.specifier.localeCompare(b.specifier);
}

function isDbSchemaFile(filePath: string): boolean {
  return (
    filePath === "server/src/db/schema.ts" ||
    filePath.startsWith("server/src/db/schema/")
  );
}

function isTransportLayerFile(filePath: string): boolean {
  return (
    filePath.startsWith("server/src/routes/") ||
    filePath.startsWith("server/src/transport/") ||
    filePath.startsWith("server/src/v2/")
  );
}

function matchForbiddenDep(specifier: string): string | null {
  for (const pkg of FORBIDDEN_RUNTIME_DEPS) {
    if (specifier === pkg || specifier.startsWith(`${pkg}/`)) {
      return pkg;
    }
  }
  return null;
}

export interface LayerScanResult {
  readonly dbSchemaUpwardImports: readonly FileSpecifierEntry[];
  readonly transportDirectDbFiles: readonly string[];
  readonly serverImportsAgentComputer: readonly FileSpecifierEntry[];
  readonly forbiddenRuntimeDeps: readonly FileSpecifierEntry[];
  readonly forbiddenRuntimeDepsByPkg: Record<string, number>;
}

export function scanLayerViolations(
  files: readonly ParsedProdFile[],
): LayerScanResult {
  const dbSchemaUpwardImports: FileSpecifierEntry[] = [];
  const transportDbFileSet = new Set<string>();
  const serverImportsAgentComputer: FileSpecifierEntry[] = [];
  const forbiddenRuntimeDeps: FileSpecifierEntry[] = [];
  const forbiddenRuntimeDepsByPkg: Record<string, number> = {
    "@ag-ui/client": 0,
    ai: 0,
    "cel-js": 0,
    rxjs: 0,
  };

  for (const file of files) {
    const filePath = file.file;
    const isServerSrc = filePath.startsWith("server/src/");
    const isDbSchema = isDbSchemaFile(filePath);
    const isTransport = isTransportLayerFile(filePath);
    const checkForbidden = GRAPH_PACKAGES.has(file.pkg);

    for (const specifier of file.imports) {
      // Metric 5: db_schema_upward_imports
      if (isDbSchema) {
        if (specifier.startsWith(".")) {
          const resolved = path.posix.normalize(
            path.posix.join(path.posix.dirname(filePath), specifier),
          );
          const allowed =
            resolved === "server/src/db" ||
            resolved.startsWith("server/src/db/") ||
            resolved === "shared" ||
            resolved.startsWith("shared/");
          if (!allowed) {
            dbSchemaUpwardImports.push({ file: filePath, specifier });
          }
        } else if (specifier.startsWith("server/")) {
          dbSchemaUpwardImports.push({ file: filePath, specifier });
        }
      }

      // Metric 6: transport_direct_db_imports
      if (isTransport) {
        const isDrizzle =
          specifier === "drizzle-orm" || specifier.startsWith("drizzle-orm/");
        let isRelativeDb = false;
        if (specifier.startsWith(".")) {
          const resolved = path.posix.normalize(
            path.posix.join(path.posix.dirname(filePath), specifier),
          );
          isRelativeDb =
            resolved === "server/src/db" ||
            resolved.startsWith("server/src/db/");
        }
        if (isDrizzle || isRelativeDb) {
          transportDbFileSet.add(filePath);
        }
      }

      // Metric 7: server_imports_agent_computer
      if (isServerSrc && AGENT_COMPUTER_RE.test(specifier)) {
        serverImportsAgentComputer.push({ file: filePath, specifier });
      }

      // Metric 9: forbidden_runtime_deps
      if (checkForbidden) {
        const matchedPkg = matchForbiddenDep(specifier);
        if (matchedPkg) {
          forbiddenRuntimeDeps.push({ file: filePath, specifier });
          forbiddenRuntimeDepsByPkg[matchedPkg] =
            (forbiddenRuntimeDepsByPkg[matchedPkg] ?? 0) + 1;
        }
      }
    }
  }

  dbSchemaUpwardImports.sort(compareFileSpecifier);
  serverImportsAgentComputer.sort(compareFileSpecifier);
  forbiddenRuntimeDeps.sort(compareFileSpecifier);
  const transportDirectDbFiles = [...transportDbFileSet].sort((a, b) =>
    a.localeCompare(b),
  );

  return {
    dbSchemaUpwardImports,
    transportDirectDbFiles,
    serverImportsAgentComputer,
    forbiddenRuntimeDeps,
    forbiddenRuntimeDepsByPkg,
  };
}
