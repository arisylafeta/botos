import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { BackgroundAgentDiffSummary } from "../db/schema/background-agents";
import { BgAgentForbiddenError, BgAgentValidationError } from "./errors";
import {
  checkWorktreeCleanAndMerged,
  cleanupRegisteredWorktree,
  createGitRunner,
  MAX_PATCH_PREVIEW_BYTES,
  snapshotWorktreeDiff,
} from "./worktree-git";

export { MAX_PATCH_PREVIEW_BYTES };

export type ProvisionedWorktree = {
  repoRoot: string;
  worktreePath: string;
  branch: string;
  baseCommit: string;
};

export type GitWorktreeManagerOptions = {
  /** Base directory where isolated worktrees are created (defaults to `<tmpdir>/supabots-worktrees`). */
  worktreeBaseDir?: string;
  /** Override git binary path (defaults to `"git"`). */
  gitBinary?: string;
};

export type GitWorktreeManager = {
  resolveConfinedWorkspace(
    requestedWorkspace: string | undefined,
    config?: {
      allowedWorkspaces?: readonly string[];
      defaultWorkspace?: string;
    } | null,
  ): string | null;
  isGitRepo(dir: string): Promise<boolean>;
  createWorktree(input: {
    repoDir: string;
    agentSlug: string;
    sessionId: string;
    allowedWorkspaces?: readonly string[];
  }): Promise<ProvisionedWorktree>;
  snapshotDiff(input: {
    worktreePath: string;
    baseCommit?: string | null;
    prUrl?: string;
  }): Promise<BackgroundAgentDiffSummary>;
  cleanupWorktree(input: {
    repoRoot: string;
    worktreePath: string;
    branch?: string | null;
    force?: boolean;
  }): Promise<{ removed: boolean }>;
  isWorktreeCleanAndMerged(input: {
    repoRoot: string;
    worktreePath: string;
    branch?: string | null;
    baseCommit?: string | null;
  }): Promise<boolean>;
};

/**
 * Checks whether `candidateRealPath` equals `allowedRealRoot` or is strictly inside it.
 * Both inputs MUST already be resolved via `realpathSync`.
 */
export function isPathWithinRoot(
  candidateRealPath: string,
  allowedRealRoot: string,
): boolean {
  const normalizedRoot = path.resolve(allowedRealRoot);
  const normalizedCandidate = path.resolve(candidateRealPath);
  if (normalizedCandidate === normalizedRoot) return true;
  const prefix = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : `${normalizedRoot}${path.sep}`;
  return normalizedCandidate.startsWith(prefix);
}

/**
 * Resolves `targetPath` safely even when its leaf does not yet exist by resolving the
 * nearest existing ancestor via `realpathSync` and appending the remaining relative segments.
 */
export function resolvePathPreservingSymlinks(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  if (existsSync(resolved)) return realpathSync(resolved);
  const missingSegments: string[] = [];
  let cursor = resolved;
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) return resolved;
    missingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }
  return path.join(realpathSync(cursor), ...missingSegments);
}

function expandHomePath(raw: string): string {
  if (raw === "~") return homedir();
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return path.join(homedir(), raw.slice(2));
  }
  return raw;
}

function assertNoNulByte(raw: string, label: string): void {
  if (raw.includes("\0")) {
    throw new BgAgentValidationError(`${label} contains an illegal NUL byte.`);
  }
}

function resolveAllowedWorkspaceRoots(
  allowedWorkspaces: readonly string[] | undefined,
): string[] {
  const roots: string[] = [];
  for (const rawEntry of allowedWorkspaces ?? []) {
    const trimmed = rawEntry.trim();
    if (!trimmed) continue;
    assertNoNulByte(trimmed, "Allowed workspace path");
    const expanded = expandHomePath(trimmed);
    if (!existsSync(expanded)) continue;
    try {
      const real = realpathSync(expanded);
      if (statSync(real).isDirectory()) roots.push(real);
    } catch {
      // Skip unreadable/invalid allowed roots; confinement still fails closed below.
    }
  }
  return roots;
}

function sanitizeBranchSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || fallback;
}

function ensurePrivateDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dirPath, 0o700);
  } catch {
    // Best-effort tightening when reusing an existing directory.
  }
}

export function createGitWorktreeManager(
  options: GitWorktreeManagerOptions = {},
): GitWorktreeManager {
  const runGit = createGitRunner(options.gitBinary ?? "git");
  const defaultWorktreeBaseDir =
    options.worktreeBaseDir ?? path.join(tmpdir(), "supabots-worktrees");

  function resolveConfinedWorkspace(
    requestedWorkspace: string | undefined,
    config?: {
      allowedWorkspaces?: readonly string[];
      defaultWorkspace?: string;
    } | null,
  ): string | null {
    const allowedList = (config?.allowedWorkspaces ?? [])
      .map((entry) => entry.trim())
      .filter(Boolean);
    const rawChosen =
      requestedWorkspace?.trim() ||
      config?.defaultWorkspace?.trim() ||
      allowedList[0];
    if (!rawChosen) return null;

    assertNoNulByte(rawChosen, "Workspace path");
    if (allowedList.length === 0) {
      throw new BgAgentForbiddenError(
        "No allowedWorkspaces configured for local host workspace confinement.",
      );
    }

    const chosen = expandHomePath(rawChosen);
    if (!existsSync(chosen)) {
      throw new BgAgentValidationError(
        `Workspace path "${rawChosen}" does not exist on this host.`,
      );
    }

    let candidateReal: string;
    try {
      candidateReal = realpathSync(chosen);
    } catch {
      throw new BgAgentValidationError(
        `Workspace path "${rawChosen}" cannot be resolved on this host.`,
      );
    }

    if (!statSync(candidateReal).isDirectory()) {
      throw new BgAgentValidationError(
        `Workspace path "${rawChosen}" is not a directory.`,
      );
    }

    const allowedRoots = resolveAllowedWorkspaceRoots(allowedList);
    if (!allowedRoots.some((root) => isPathWithinRoot(candidateReal, root))) {
      throw new BgAgentForbiddenError(
        `Workspace "${rawChosen}" is outside the configured allowedWorkspaces boundary.`,
      );
    }

    return candidateReal;
  }

  return {
    resolveConfinedWorkspace,

    async isGitRepo(dir) {
      if (!existsSync(dir)) return false;
      try {
        const { stdout } = await runGit(dir, [
          "rev-parse",
          "--is-inside-work-tree",
        ]);
        return stdout.trim() === "true";
      } catch {
        return false;
      }
    },

    async createWorktree({ repoDir, agentSlug, sessionId, allowedWorkspaces }) {
      const confinedDir = resolveConfinedWorkspace(
        repoDir,
        allowedWorkspaces ? { allowedWorkspaces } : undefined,
      );
      if (!confinedDir) {
        throw new BgAgentValidationError("A workspace directory is required.");
      }

      const { stdout: topLevelRaw } = await runGit(confinedDir, [
        "rev-parse",
        "--show-toplevel",
      ]);
      const repoRoot = realpathSync(topLevelRaw.trim());

      const allowedRoots = resolveAllowedWorkspaceRoots(allowedWorkspaces);
      if (!allowedRoots.some((root) => isPathWithinRoot(repoRoot, root))) {
        throw new BgAgentForbiddenError(
          `Git repository root "${repoRoot}" is outside allowedWorkspaces.`,
        );
      }

      const { stdout: baseCommitRaw } = await runGit(repoRoot, [
        "rev-parse",
        "HEAD",
      ]);
      const baseCommit = baseCommitRaw.trim();
      if (!baseCommit) {
        throw new BgAgentValidationError(
          "Git repository has no HEAD commit; cannot create an isolated worktree.",
        );
      }

      const slugSegment = sanitizeBranchSegment(agentSlug, "agent");
      const sessionTail = sanitizeBranchSegment(
        sessionId.replace(/^bgs_/, "").slice(0, 12),
        randomBytes(4).toString("hex"),
      );
      const uniqueSuffix = randomBytes(3).toString("hex");
      const branch = `supabots/${slugSegment}/${sessionTail}-${uniqueSuffix}`;

      const repoHash = createHash("sha256")
        .update(repoRoot)
        .digest("hex")
        .slice(0, 12);
      ensurePrivateDir(defaultWorktreeBaseDir);
      const repoWorktreeParent = path.join(defaultWorktreeBaseDir, repoHash);
      ensurePrivateDir(repoWorktreeParent);
      const worktreeTarget = path.join(
        repoWorktreeParent,
        `${slugSegment}-${sessionTail}-${uniqueSuffix}`,
      );

      await runGit(repoRoot, [
        "worktree",
        "add",
        "-b",
        branch,
        worktreeTarget,
        baseCommit,
      ]);

      return {
        repoRoot,
        worktreePath: realpathSync(worktreeTarget),
        branch,
        baseCommit,
      };
    },

    snapshotDiff: (input) => snapshotWorktreeDiff(runGit, input),
    cleanupWorktree: (input) => cleanupRegisteredWorktree(runGit, input),
    isWorktreeCleanAndMerged: (input) =>
      checkWorktreeCleanAndMerged(runGit, input),
  };
}
