import { execFile } from "node:child_process";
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
import { promisify } from "node:util";
import { redactSecrets } from "@openbot/shared/run-error";
import type { BackgroundAgentDiffSummary } from "../db/schema/background-agents";
import { BgAgentForbiddenError, BgAgentValidationError } from "./errors";

const execFileAsync = promisify(execFile);

export const MAX_PATCH_PREVIEW_BYTES = 64 * 1024;
const GIT_EXEC_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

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
 * Defeats symlink escapes for not-yet-created files inside a worktree.
 */
export function resolvePathPreservingSymlinks(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  if (existsSync(resolved)) {
    return realpathSync(resolved);
  }
  const missingSegments: string[] = [];
  let cursor = resolved;
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return resolved;
    }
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
      if (statSync(real).isDirectory()) {
        roots.push(real);
      }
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

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  const buf = Buffer.from(input, "utf8");
  if (buf.byteLength <= maxBytes) return input;
  const marker = "\n... [diff truncated at 64 KiB]";
  const budget = Math.max(0, maxBytes - Buffer.byteLength(marker, "utf8"));
  const sliced = buf.subarray(0, budget).toString("utf8");
  return `${sliced}${marker}`;
}

export function createGitWorktreeManager(
  options: GitWorktreeManagerOptions = {},
): GitWorktreeManager {
  const gitBinary = options.gitBinary ?? "git";
  const defaultWorktreeBaseDir =
    options.worktreeBaseDir ?? path.join(tmpdir(), "supabots-worktrees");

  async function runGit(
    cwd: string,
    args: readonly string[],
  ): Promise<{ stdout: string; stderr: string }> {
    return execFileAsync(gitBinary, [...args], {
      cwd,
      timeout: GIT_EXEC_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      env: {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        HOME: process.env.HOME ?? tmpdir(),
        GIT_TERMINAL_PROMPT: "0",
      },
    });
  }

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

    // Fail closed when no `allowedWorkspaces` roots are configured (matches `env-guard.ts`).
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
    const permitted = allowedRoots.some((root) =>
      isPathWithinRoot(candidateReal, root),
    );
    if (!permitted) {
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
      mkdirSync(defaultWorktreeBaseDir, { recursive: true, mode: 0o700 });
      try {
        chmodSync(defaultWorktreeBaseDir, 0o700);
      } catch {
        // Best-effort tightening when reusing an existing base directory.
      }
      const repoWorktreeParent = path.join(defaultWorktreeBaseDir, repoHash);
      mkdirSync(repoWorktreeParent, { recursive: true, mode: 0o700 });
      try {
        chmodSync(repoWorktreeParent, 0o700);
      } catch {
        // Best-effort tightening when reusing an existing repo parent directory.
      }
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

    async snapshotDiff({ worktreePath, baseCommit, prUrl }) {
      if (!existsSync(worktreePath)) {
        return {
          filesChanged: 0,
          insertions: 0,
          deletions: 0,
          commits: [],
          dirty: false,
          ...(prUrl ? { prUrl } : {}),
        };
      }

      const safeWorktree = realpathSync(worktreePath);
      const { stdout: statusOut } = await runGit(safeWorktree, [
        "status",
        "--porcelain",
      ]);
      const statusLines = statusOut
        .split("\n")
        .map((line) => line.trimEnd())
        .filter(Boolean);
      const dirty = statusLines.length > 0;
      const untrackedFiles = statusLines
        .filter((line) => line.startsWith("?? "))
        .map((line) => line.slice(3).trim());

      const baseRef = baseCommit?.trim() || "HEAD";
      const { stdout: numstatOut } = await runGit(safeWorktree, [
        "diff",
        "--numstat",
        baseRef,
      ]);

      const statusByPath = new Map<
        string,
        "added" | "modified" | "deleted" | "renamed"
      >();
      try {
        const { stdout: nameStatusOut } = await runGit(safeWorktree, [
          "diff",
          "--name-status",
          baseRef,
        ]);
        for (const line of nameStatusOut.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const parts = trimmed.split("\t");
          const code = parts[0] ?? "";
          if (code.startsWith("R") && parts.length >= 3) {
            const renamedTo = parts[2]?.trim();
            if (renamedTo) statusByPath.set(renamedTo, "renamed");
          } else if (parts.length >= 2) {
            const p = parts[1]?.trim();
            if (!p) continue;
            if (code === "A") statusByPath.set(p, "added");
            else if (code === "D") statusByPath.set(p, "deleted");
            else statusByPath.set(p, "modified");
          }
        }
      } catch {
        // Optional enrichment: fall back to "modified" if --name-status fails.
      }

      const changedFiles = new Set<string>();
      const files: NonNullable<BackgroundAgentDiffSummary["files"]> = [];
      let insertions = 0;
      let deletions = 0;

      for (const line of numstatOut.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parts = trimmed.split("\t");
        if (parts.length < 3) continue;
        const add = Number.parseInt(parts[0] ?? "0", 10);
        const del = Number.parseInt(parts[1] ?? "0", 10);
        const filePath = parts.slice(2).join("\t");
        const safeAdd = Number.isFinite(add) && add >= 0 ? add : 0;
        const safeDel = Number.isFinite(del) && del >= 0 ? del : 0;
        insertions += safeAdd;
        deletions += safeDel;
        if (filePath) {
          changedFiles.add(filePath);
          if (files.length < 12) {
            const status =
              statusByPath.get(filePath) ??
              (filePath.includes(" => ") ? "renamed" : "modified");
            files.push({
              path: filePath.slice(0, 260),
              status,
              additions: Math.min(1_000_000, safeAdd),
              deletions: Math.min(1_000_000, safeDel),
            });
          }
        }
      }

      for (const untracked of untrackedFiles) {
        if (untracked) {
          const isNew = !changedFiles.has(untracked);
          changedFiles.add(untracked);
          if (isNew && files.length < 12) {
            files.push({
              path: untracked.slice(0, 260),
              status: "added",
              additions: 0,
              deletions: 0,
            });
          }
        }
      }

      let commits: string[] = [];
      if (baseCommit?.trim()) {
        try {
          const { stdout: logOut } = await runGit(safeWorktree, [
            "log",
            "--oneline",
            `${baseCommit.trim()}..HEAD`,
          ]);
          commits = logOut
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean);
        } catch {
          commits = [];
        }
      }

      let patchPreview: string | undefined;
      try {
        const { stdout: diffOut } = await runGit(safeWorktree, [
          "diff",
          baseRef,
        ]);
        const pieces: string[] = [];
        if (diffOut.trim()) {
          pieces.push(diffOut.trimEnd());
        }
        if (untrackedFiles.length > 0) {
          pieces.push(
            `Untracked files:\n${untrackedFiles.map((f) => `+ ${f}`).join("\n")}`,
          );
        }
        const combined = pieces.join("\n\n");
        if (combined) {
          patchPreview = truncateUtf8Bytes(
            redactSecrets(combined),
            MAX_PATCH_PREVIEW_BYTES,
          );
        }
      } catch {
        patchPreview = undefined;
      }

      return {
        filesChanged: changedFiles.size,
        insertions,
        deletions,
        commits,
        dirty,
        ...(files.length > 0 ? { files } : {}),
        ...(patchPreview ? { patchPreview } : {}),
        ...(prUrl ? { prUrl } : {}),
      };
    },

    async cleanupWorktree({ repoRoot, worktreePath, branch, force = false }) {
      if (!existsSync(repoRoot)) {
        return { removed: false };
      }
      const realRepoRoot = realpathSync(repoRoot);
      const targetResolved = existsSync(worktreePath)
        ? realpathSync(worktreePath)
        : path.resolve(worktreePath);

      // Verify `worktreePath` is an actual registered worktree of `repoRoot` before removing!
      const { stdout: listOut } = await runGit(realRepoRoot, [
        "worktree",
        "list",
        "--porcelain",
      ]);
      const registeredPaths = listOut
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => {
          const raw = line.slice("worktree ".length).trim();
          return existsSync(raw) ? realpathSync(raw) : path.resolve(raw);
        });

      const isRegistered = registeredPaths.some(
        (registered) =>
          registered === targetResolved && registered !== realRepoRoot,
      );
      if (!isRegistered) {
        return { removed: false };
      }

      const removeArgs = force
        ? ["worktree", "remove", "--force", targetResolved]
        : ["worktree", "remove", targetResolved];
      await runGit(realRepoRoot, removeArgs);
      await runGit(realRepoRoot, ["worktree", "prune"]).catch(() => {});

      if (branch?.startsWith("supabots/")) {
        await runGit(realRepoRoot, [
          "branch",
          force ? "-D" : "-d",
          branch,
        ]).catch(() => {});
      }

      return { removed: true };
    },

    async isWorktreeCleanAndMerged({
      repoRoot,
      worktreePath,
      branch,
      baseCommit,
    }) {
      if (!existsSync(worktreePath) || !existsSync(repoRoot)) {
        return true;
      }
      try {
        const { stdout: statusOut } = await runGit(worktreePath, [
          "status",
          "--porcelain",
        ]);
        if (statusOut.trim().length > 0) return false;

        if (branch && baseCommit) {
          // If branch has unmerged commits not reachable from baseCommit/HEAD of main repo, keep it!
          const { stdout: aheadOut } = await runGit(repoRoot, [
            "rev-list",
            "--count",
            `HEAD..${branch}`,
          ]);
          const ahead = Number.parseInt(aheadOut.trim(), 10);
          if (Number.isFinite(ahead) && ahead > 0) return false;
        }
        return true;
      } catch {
        return false;
      }
    },
  };
}
