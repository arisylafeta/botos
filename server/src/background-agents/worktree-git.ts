import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { redactSecrets } from "@openbot/shared/run-error";
import type { BackgroundAgentDiffSummary } from "../db/schema/background-agents";

const execFileAsync = promisify(execFile);

export const MAX_PATCH_PREVIEW_BYTES = 64 * 1024;
const GIT_EXEC_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export type GitRunner = (
  cwd: string,
  args: readonly string[],
) => Promise<{ stdout: string; stderr: string }>;

export function createGitRunner(gitBinary: string): GitRunner {
  return (cwd, args) =>
    execFileAsync(gitBinary, [...args], {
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

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  const buf = Buffer.from(input, "utf8");
  if (buf.byteLength <= maxBytes) return input;
  const marker = "\n... [diff truncated at 64 KiB]";
  const budget = Math.max(0, maxBytes - Buffer.byteLength(marker, "utf8"));
  return `${buf.subarray(0, budget).toString("utf8")}${marker}`;
}

async function readDiffStatusMap(
  runGit: GitRunner,
  safeWorktree: string,
  baseRef: string,
): Promise<Map<string, "added" | "modified" | "deleted" | "renamed">> {
  const statusByPath = new Map<
    string,
    "added" | "modified" | "deleted" | "renamed"
  >();
  try {
    const { stdout } = await runGit(safeWorktree, [
      "diff",
      "--name-status",
      baseRef,
    ]);
    for (const line of stdout.split("\n")) {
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
        statusByPath.set(
          p,
          code === "A" ? "added" : code === "D" ? "deleted" : "modified",
        );
      }
    }
  } catch {
    // Optional enrichment: fall back to "modified" if --name-status fails.
  }
  return statusByPath;
}

export async function snapshotWorktreeDiff(
  runGit: GitRunner,
  input: {
    worktreePath: string;
    baseCommit?: string | null;
    prUrl?: string;
  },
): Promise<BackgroundAgentDiffSummary> {
  const { worktreePath, baseCommit, prUrl } = input;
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
  const statusByPath = await readDiffStatusMap(runGit, safeWorktree, baseRef);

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
        files.push({
          path: filePath.slice(0, 260),
          status:
            statusByPath.get(filePath) ??
            (filePath.includes(" => ") ? "renamed" : "modified"),
          additions: Math.min(1_000_000, safeAdd),
          deletions: Math.min(1_000_000, safeDel),
        });
      }
    }
  }

  for (const untracked of untrackedFiles) {
    if (!untracked) continue;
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
    const { stdout: diffOut } = await runGit(safeWorktree, ["diff", baseRef]);
    const pieces: string[] = [];
    if (diffOut.trim()) pieces.push(diffOut.trimEnd());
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
}

export async function cleanupRegisteredWorktree(
  runGit: GitRunner,
  input: {
    repoRoot: string;
    worktreePath: string;
    branch?: string | null;
    force?: boolean;
  },
): Promise<{ removed: boolean }> {
  const { repoRoot, worktreePath, branch, force = false } = input;
  if (!existsSync(repoRoot)) return { removed: false };
  const realRepoRoot = realpathSync(repoRoot);
  const targetResolved = existsSync(worktreePath)
    ? realpathSync(worktreePath)
    : path.resolve(worktreePath);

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
  if (!isRegistered) return { removed: false };

  await runGit(
    realRepoRoot,
    force
      ? ["worktree", "remove", "--force", targetResolved]
      : ["worktree", "remove", targetResolved],
  );
  await runGit(realRepoRoot, ["worktree", "prune"]).catch(() => {});

  if (branch?.startsWith("supabots/")) {
    await runGit(realRepoRoot, ["branch", force ? "-D" : "-d", branch]).catch(
      () => {},
    );
  }
  return { removed: true };
}

export async function checkWorktreeCleanAndMerged(
  runGit: GitRunner,
  input: {
    repoRoot: string;
    worktreePath: string;
    branch?: string | null;
    baseCommit?: string | null;
  },
): Promise<boolean> {
  const { repoRoot, worktreePath, branch, baseCommit } = input;
  if (!existsSync(worktreePath) || !existsSync(repoRoot)) return true;
  try {
    const { stdout: statusOut } = await runGit(worktreePath, [
      "status",
      "--porcelain",
    ]);
    if (statusOut.trim().length > 0) return false;
    if (branch && baseCommit) {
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
}
