import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PackageLocSummary, PackageName, ProdSourceFile } from "./types";

const EXCLUDED_DIRS = new Set([
  "node_modules",
  "dist",
  ".git",
  "tests",
  "__tests__",
  "fixtures",
  "generated",
]);

const EXCLUDED_FILE_RE = /\.(test|spec|generated|gen)\.(ts|tsx)$/;

export function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

export function countLines(text: string): number {
  if (text.length === 0) return 0;
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return text.charCodeAt(text.length - 1) === 10 ? count : count + 1;
}

function isDirectory(absPath: string): boolean {
  try {
    return statSync(absPath).isDirectory();
  } catch {
    return false;
  }
}

function isRegularFile(absPath: string): boolean {
  try {
    return statSync(absPath).isFile();
  } catch {
    return false;
  }
}

function isExcludedProdFileName(fileName: string): boolean {
  if (!fileName.endsWith(".ts") && !fileName.endsWith(".tsx")) return true;
  if (fileName.endsWith(".d.ts")) return true;
  if (fileName === "routeTree.gen.ts") return true;
  return EXCLUDED_FILE_RE.test(fileName);
}

function walkProdDir(
  rootDir: string,
  absDir: string,
  pkg: PackageName,
  out: ProdSourceFile[],
): void {
  if (!isDirectory(absDir)) return;
  const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const absEntry = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      walkProdDir(rootDir, absEntry, pkg, out);
    } else if (entry.isFile()) {
      if (isExcludedProdFileName(entry.name)) continue;
      const text = readFileSync(absEntry, "utf8");
      const rel = toPosixPath(path.relative(rootDir, absEntry));
      out.push({
        pkg,
        file: rel,
        loc: countLines(text),
        text,
      });
    }
  }
}

export function collectProdFiles(rootDir: string): ProdSourceFile[] {
  const sharedRoot = isDirectory(path.join(rootDir, "shared", "src"))
    ? path.join(rootDir, "shared", "src")
    : path.join(rootDir, "shared");

  const packageDirs: readonly { pkg: PackageName; absDir: string }[] = [
    { pkg: "app", absDir: path.join(rootDir, "app", "src") },
    { pkg: "cli", absDir: path.join(rootDir, "cli", "src") },
    { pkg: "server", absDir: path.join(rootDir, "server", "src") },
    { pkg: "shared", absDir: sharedRoot },
    { pkg: "toolkit", absDir: path.join(rootDir, "toolkit", "src") },
  ];

  const files: ProdSourceFile[] = [];
  for (const entry of packageDirs) {
    walkProdDir(rootDir, entry.absDir, entry.pkg, files);
  }
  files.sort((a, b) => a.file.localeCompare(b.file));
  return files;
}

function walkAllFiles(rootDir: string, absDir: string, out: string[]): void {
  if (!isDirectory(absDir)) return;
  const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const absEntry = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      walkAllFiles(rootDir, absEntry, out);
    } else if (entry.isFile()) {
      out.push(toPosixPath(path.relative(rootDir, absEntry)));
    }
  }
}

export interface GeneratedScanResult {
  readonly checkedInGeneratedLoc: number;
  readonly generatedLocByGroup: Record<string, PackageLocSummary>;
  readonly deadOrvalFiles: number;
}

export function collectGeneratedMetrics(rootDir: string): GeneratedScanResult {
  const seen = new Set<string>();
  const generatedLocByGroup: Record<string, PackageLocSummary> = {};
  let totalLoc = 0;

  const addFileGroup = (
    groupName: string,
    relPaths: readonly string[],
  ): void => {
    let files = 0;
    let loc = 0;
    for (const rel of relPaths) {
      if (seen.has(rel)) continue;
      seen.add(rel);
      const absPath = path.join(rootDir, rel);
      const text = readFileSync(absPath, "utf8");
      files++;
      loc += countLines(text);
    }
    generatedLocByGroup[groupName] = { files, loc };
    totalLoc += loc;
  };

  // 1. server/drizzle/meta/*.json
  const drizzleMetaDir = path.join(rootDir, "server", "drizzle", "meta");
  const drizzleMetaFiles: string[] = [];
  if (isDirectory(drizzleMetaDir)) {
    const entries = readdirSync(drizzleMetaDir, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".json")) {
        drizzleMetaFiles.push(
          toPosixPath(
            path.relative(rootDir, path.join(drizzleMetaDir, entry.name)),
          ),
        );
      }
    }
  }
  addFileGroup("server/drizzle/meta/*.json", drizzleMetaFiles);

  // 2. Generated API client trees
  const generatedDirs = [
    "app/src/lib/api/generated",
    "mobile/src/lib/api/generated",
    "mobile/src/api/generated",
    "extension/src/lib/api/generated",
    "extension/src/shared/generated",
  ];
  for (const relDir of generatedDirs) {
    const collected: string[] = [];
    walkAllFiles(rootDir, path.join(rootDir, relDir), collected);
    addFileGroup(`${relDir}/**`, collected);
  }

  // 3. api/openapi.yaml and api/openapi/**
  const openApiBundle = path.join(rootDir, "api", "openapi.yaml");
  addFileGroup(
    "api/openapi.yaml",
    isRegularFile(openApiBundle) ? ["api/openapi.yaml"] : [],
  );

  const openApiDirFiles: string[] = [];
  walkAllFiles(rootDir, path.join(rootDir, "api", "openapi"), openApiDirFiles);
  addFileGroup("api/openapi/**", openApiDirFiles);

  // 4. Dead Orval files across */src/lib/api/generated/**, */src/api/generated/**, */src/shared/generated/**
  const orvalSeen = new Set<string>();
  if (isDirectory(rootDir)) {
    const topEntries = readdirSync(rootDir, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name),
    );
    const orvalSuffixes = [
      path.join("src", "lib", "api", "generated"),
      path.join("src", "api", "generated"),
      path.join("src", "shared", "generated"),
    ];
    for (const entry of topEntries) {
      if (
        !entry.isDirectory() ||
        entry.name === "node_modules" ||
        entry.name === ".git" ||
        entry.name === "dist"
      ) {
        continue;
      }
      for (const suffix of orvalSuffixes) {
        const candidateDir = path.join(rootDir, entry.name, suffix);
        const files: string[] = [];
        walkAllFiles(rootDir, candidateDir, files);
        for (const f of files) orvalSeen.add(f);
      }
    }
  }

  return {
    checkedInGeneratedLoc: totalLoc,
    generatedLocByGroup,
    deadOrvalFiles: orvalSeen.size,
  };
}

export interface EnvAndDepsMetrics {
  readonly serverDirectDeps: number;
  readonly envExampleLines: number;
  readonly envExampleVars: number;
}

const ENV_VAR_DECLARATION_RE = /^(?:#\s*)?([A-Z][A-Z0-9_]+)=/;

export function collectEnvAndDepsMetrics(rootDir: string): EnvAndDepsMetrics {
  let serverDirectDeps = 0;
  const serverPkgPath = path.join(rootDir, "server", "package.json");
  if (existsSync(serverPkgPath) && isRegularFile(serverPkgPath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(serverPkgPath, "utf8"));
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        "dependencies" in parsed
      ) {
        const deps = parsed.dependencies;
        if (deps !== null && typeof deps === "object" && !Array.isArray(deps)) {
          serverDirectDeps = Object.keys(deps).length;
        }
      }
    } catch {
      serverDirectDeps = 0;
    }
  }

  let envExampleLines = 0;
  let envExampleVars = 0;
  const envExamplePath = path.join(rootDir, ".env.example");
  if (existsSync(envExamplePath) && isRegularFile(envExamplePath)) {
    const text = readFileSync(envExamplePath, "utf8");
    envExampleLines = countLines(text);
    const vars = new Set<string>();
    for (const rawLine of text.split(/\r?\n/)) {
      const match = rawLine.trim().match(ENV_VAR_DECLARATION_RE);
      if (match?.[1]) {
        vars.add(match[1]);
      }
    }
    envExampleVars = vars.size;
  }

  return {
    serverDirectDeps,
    envExampleLines,
    envExampleVars,
  };
}

export function readOptionalFileLoc(rootDir: string, relPath: string): number {
  const absPath = path.join(rootDir, relPath);
  if (!existsSync(absPath) || !isRegularFile(absPath)) return 0;
  return countLines(readFileSync(absPath, "utf8"));
}
