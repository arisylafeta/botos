import fs from "node:fs";
import path from "node:path";
import {
  parseSkillDocument,
  renderCompactXml,
  renderFullXml,
} from "./frontmatter";
import {
  DEFAULT_MAX_RESOURCE_BYTES,
  type LoadedSkill,
  SKILL_INDEX_MAX_CHARS,
  type SkillIndexEntry,
  type SkillIndexOptions,
  type SkillIndexResult,
  SkillNotFoundError,
  type SkillPosture,
  type SkillResourceResult,
  SkillTraversalError,
} from "./types";

export { parseSkillDocument };

const SKILL_FILENAME = "SKILL.md";

function isContainedWithin(
  canonicalRoot: string,
  candidateRealPath: string,
): boolean {
  const prefix = canonicalRoot.endsWith(path.sep)
    ? canonicalRoot
    : `${canonicalRoot}${path.sep}`;
  return candidateRealPath.startsWith(prefix);
}

function assertSafeSkillName(name: string): string {
  const trimmed = name.trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("\0") ||
    trimmed.includes("/") ||
    trimmed.includes("\\")
  ) {
    throw new SkillTraversalError(
      name,
      "skill name must be a single safe directory segment",
    );
  }
  return trimmed;
}

function checkRawPath(candidate: string, original: string): void {
  if (candidate.includes("\0")) {
    throw new SkillTraversalError(original, "NUL byte is not allowed");
  }
  if (candidate.includes("\\")) {
    throw new SkillTraversalError(
      original,
      "backslashes are not allowed in skill resource paths",
    );
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    throw new SkillTraversalError(
      original,
      "URI schemes are not allowed in skill resource paths",
    );
  }
  for (let i = 0; i < candidate.length; i += 1) {
    const code = candidate.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new SkillTraversalError(
        original,
        "control characters are not allowed",
      );
    }
  }
  if (
    path.isAbsolute(candidate) ||
    candidate.startsWith("/") ||
    /^[A-Za-z]:/.test(candidate)
  ) {
    throw new SkillTraversalError(original, "absolute paths are not allowed");
  }
  const segments = candidate.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      throw new SkillTraversalError(
        original,
        "path traversal segments are not allowed",
      );
    }
  }
}

function assertSafeRelativeResourcePath(relativePath: string): string {
  if (!relativePath?.trim()) {
    throw new SkillTraversalError(relativePath, "resource path is empty");
  }
  checkRawPath(relativePath, relativePath);
  let decoded = relativePath;
  for (let pass = 0; pass < 3; pass += 1) {
    if (!decoded.includes("%")) break;
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
      checkRawPath(decoded, relativePath);
    } catch (error) {
      if (error instanceof SkillTraversalError) throw error;
      throw new SkillTraversalError(
        relativePath,
        "malformed percent-encoding in resource path",
      );
    }
  }
  return relativePath.split("/").join(path.sep);
}

type DiscoveryCandidate = {
  dirName: string;
  rootDir: string;
  skillDir: string;
  skillFile: string;
  mtimeMs: number;
};

function discoverCandidates(roots: readonly string[]): {
  signature: string;
  candidates: DiscoveryCandidate[];
} {
  const seen = new Map<string, DiscoveryCandidate>();
  const sigParts: string[] = [];

  for (const rawRoot of roots) {
    if (!fs.existsSync(rawRoot)) {
      sigParts.push(`missing:${rawRoot}`);
      continue;
    }
    let canonicalRoot: string;
    try {
      canonicalRoot = fs.realpathSync(rawRoot);
    } catch {
      sigParts.push(`unreadable:${rawRoot}`);
      continue;
    }
    const rootStat = fs.statSync(canonicalRoot);
    if (!rootStat.isDirectory()) continue;
    sigParts.push(`root:${canonicalRoot}:${rootStat.mtimeMs}`);

    const entries = fs
      .readdirSync(canonicalRoot, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const dirent of entries) {
      if (dirent.name.startsWith(".")) continue;
      if (!dirent.isDirectory() && !dirent.isSymbolicLink()) continue;
      const candidateDir = path.join(canonicalRoot, dirent.name);
      const candidateFile = path.join(candidateDir, SKILL_FILENAME);
      if (!fs.existsSync(candidateFile)) continue;
      let realDir: string;
      let realFile: string;
      try {
        realDir = fs.realpathSync(candidateDir);
        realFile = fs.realpathSync(candidateFile);
      } catch {
        continue;
      }
      if (
        !isContainedWithin(canonicalRoot, realDir) ||
        !isContainedWithin(realDir, realFile)
      ) {
        continue;
      }
      const stat = fs.statSync(realFile);
      if (!stat.isFile()) continue;
      sigParts.push(`${dirent.name}:${realFile}:${stat.mtimeMs}`);
      if (!seen.has(dirent.name)) {
        seen.set(dirent.name, {
          dirName: dirent.name,
          rootDir: canonicalRoot,
          skillDir: realDir,
          skillFile: realFile,
          mtimeMs: stat.mtimeMs,
        });
      }
    }
  }

  const candidates = [...seen.values()].sort((a, b) =>
    a.dirName < b.dirName ? -1 : a.dirName > b.dirName ? 1 : 0,
  );
  return { signature: sigParts.join("|"), candidates };
}

function listBundledResources(skillDir: string): string[] {
  const canonicalRoot = fs.realpathSync(skillDir);
  const found: string[] = [];
  const walk = (currentDir: string, prefix: string) => {
    const items = fs
      .readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const item of items) {
      if (item.name.startsWith(".")) continue;
      const fullPath = path.join(currentDir, item.name);
      const rel = prefix ? `${prefix}/${item.name}` : item.name;
      if (rel === SKILL_FILENAME) continue;
      let realPath: string;
      try {
        realPath = fs.realpathSync(fullPath);
      } catch {
        continue;
      }
      if (!isContainedWithin(canonicalRoot, realPath)) continue;
      const stat = fs.statSync(realPath);
      if (stat.isDirectory()) walk(realPath, rel);
      else if (stat.isFile()) found.push(rel);
    }
  };
  walk(canonicalRoot, "");
  return found;
}

/**
 * Tier-3 resource reader: reads a bundled file inside `skillDir` while strictly
 * refusing path traversal, absolute paths, NUL bytes, and escaping symlinks via `realpathSync`.
 */
export function readSkillResource(
  skillDir: string,
  relativePath: string,
  options?: { maxBytes?: number },
): SkillResourceResult {
  const safeRelative = assertSafeRelativeResourcePath(relativePath);
  const canonicalRoot = fs.realpathSync(skillDir);
  const candidate = path.resolve(canonicalRoot, safeRelative);
  if (!isContainedWithin(canonicalRoot, candidate)) {
    throw new SkillTraversalError(
      relativePath,
      "resolved path escapes skill directory",
    );
  }
  let resolvedPath: string;
  try {
    resolvedPath = fs.realpathSync(candidate);
  } catch {
    throw new SkillTraversalError(
      relativePath,
      "resource does not exist or cannot be resolved",
    );
  }
  if (!isContainedWithin(canonicalRoot, resolvedPath)) {
    throw new SkillTraversalError(
      relativePath,
      "symlink target escapes skill directory",
    );
  }
  const stat = fs.statSync(resolvedPath);
  if (!stat.isFile()) {
    throw new SkillTraversalError(
      relativePath,
      "resource path is not a regular file",
    );
  }
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_RESOURCE_BYTES;
  if (stat.size > maxBytes) {
    throw new SkillTraversalError(
      relativePath,
      `resource exceeds maximum allowed size of ${maxBytes} bytes`,
    );
  }
  const content = fs.readFileSync(resolvedPath, "utf8");
  return {
    relativePath: safeRelative.split(path.sep).join("/"),
    resolvedPath,
    content,
    bytes: stat.size,
  };
}

/** Tier-2 on-demand loader: loads full `SKILL.md` instructions and safe resource listing. */
export function loadSkill(
  roots: readonly string[],
  skillName: string,
): LoadedSkill {
  const safeName = assertSafeSkillName(skillName);
  const { candidates } = discoverCandidates(roots);
  for (const candidate of candidates) {
    const raw = fs.readFileSync(candidate.skillFile, "utf8");
    const parsed = parseSkillDocument(raw, candidate.dirName);
    if (
      candidate.dirName === safeName ||
      parsed.frontmatter.name === safeName
    ) {
      return {
        frontmatter: parsed.frontmatter,
        body: parsed.body,
        raw,
        skillDir: candidate.skillDir,
        skillFile: candidate.skillFile,
        resources: listBundledResources(candidate.skillDir),
      };
    }
  }
  throw new SkillNotFoundError(safeName);
}

/** Creates a stateful 3-tier `agentskills.io` loader with Tier-1 index caching. */
export function createSkillLoader(
  roots: readonly string[],
  defaultOptions?: SkillIndexOptions,
) {
  let cachedSignature = "";
  let cachedEntries: SkillIndexEntry[] = [];
  const renderedCache = new Map<string, Omit<SkillIndexResult, "cached">>();

  function loadEntries(): {
    entries: readonly SkillIndexEntry[];
    hit: boolean;
  } {
    const { signature, candidates } = discoverCandidates(roots);
    if (signature === cachedSignature && cachedSignature !== "") {
      return { entries: cachedEntries, hit: true };
    }
    const entries: SkillIndexEntry[] = candidates.map((candidate) => {
      const raw = fs.readFileSync(candidate.skillFile, "utf8");
      const { frontmatter } = parseSkillDocument(raw, candidate.dirName);
      return {
        ...frontmatter,
        rootDir: candidate.rootDir,
        skillDir: candidate.skillDir,
        skillFile: candidate.skillFile,
        mtimeMs: candidate.mtimeMs,
      };
    });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    cachedSignature = signature;
    cachedEntries = entries;
    renderedCache.clear();
    return { entries, hit: false };
  }

  function buildIndex(options?: SkillIndexOptions): SkillIndexResult {
    const requestedMax =
      options?.maxChars ?? defaultOptions?.maxChars ?? SKILL_INDEX_MAX_CHARS;
    const maxChars = Math.max(
      64,
      Math.min(
        Number.isFinite(requestedMax)
          ? Math.floor(requestedMax)
          : SKILL_INDEX_MAX_CHARS,
        SKILL_INDEX_MAX_CHARS,
      ),
    );
    const requestedPosture: SkillPosture =
      options?.posture ?? defaultOptions?.posture ?? "full";
    const { entries, hit } = loadEntries();
    const cacheKey = `${requestedPosture}:${maxChars}`;
    const cachedResult = hit ? renderedCache.get(cacheKey) : undefined;
    if (cachedResult) return { ...cachedResult, cached: true };

    let posture: SkillPosture = requestedPosture;
    let xml = "";
    let includedSkills = entries.length;
    let truncated = false;

    if (posture === "full") {
      const fullXml = renderFullXml(entries);
      if (fullXml.length <= maxChars) xml = fullXml;
      else posture = "compact_categories";
    }

    if (posture === "compact_categories") {
      const compact = renderCompactXml(entries, maxChars);
      xml = compact.xml;
      includedSkills = compact.includedSkills;
      truncated = compact.truncated;
    }

    const result: Omit<SkillIndexResult, "cached"> = {
      xml,
      posture,
      totalSkills: entries.length,
      includedSkills,
      truncated,
      charLength: xml.length,
      entries,
    };
    renderedCache.set(cacheKey, result);
    return { ...result, cached: false };
  }

  function invalidateCache(): void {
    cachedSignature = "";
    cachedEntries = [];
    renderedCache.clear();
  }

  return {
    buildIndex,
    loadSkill: (skillName: string) => loadSkill(roots, skillName),
    readResource: (
      skillName: string,
      relativePath: string,
      options?: { maxBytes?: number },
    ) => {
      const skill = loadSkill(roots, skillName);
      return readSkillResource(skill.skillDir, relativePath, options);
    },
    invalidateCache,
  };
}

/** One-shot Tier-1 `<available_skills>` index builder capped at `<= 4,000` chars. */
export function buildAvailableSkillsIndex(
  roots: readonly string[],
  options?: SkillIndexOptions,
): SkillIndexResult {
  return createSkillLoader(roots, options).buildIndex(options);
}
