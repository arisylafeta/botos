import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import type { PermissionMode } from "@openbot/shared/background-agents";
import type { BgAgentEvent } from "./drivers/types";
import {
  isPathWithinRoot,
  resolvePathPreservingSymlinks,
} from "./worktree-manager";

export type PermissionEvent = Extract<
  BgAgentEvent,
  { type: "permission.requested" }
>;

export type InputRequestEvent = Extract<
  BgAgentEvent,
  { type: "input.requested" }
>;

export type PermissionPolicyVerdict =
  | {
      tier: 0;
      decision: "allow_once";
      reason: string;
    }
  | {
      tier: 2;
      decision: "escalate_board";
      reason: string;
      safetyFloor: string;
      requiresSlideToConfirm: true;
    };

export type InputPolicyVerdict =
  | {
      tier: 1;
      route: "bot_triage";
      reason: string;
    }
  | {
      tier: 2;
      route: "escalate_board";
      reason: string;
    };

export type BgPermissionPolicy = {
  evaluatePermission(input: {
    permissionMode: PermissionMode;
    worktreePath?: string | null;
    event: PermissionEvent;
    autoReviewed?: boolean;
  }): PermissionPolicyVerdict;
  evaluateInputRequest(input: { event: InputRequestEvent }): InputPolicyVerdict;
};

/** Shell operators that could smuggle a destructive command behind an allowlisted prefix. */
const SHELL_CHAIN_OR_REDIRECT_RE = /[;&|`$<>()\n\r]/;

/** High-blast-radius destructive / exfiltration / privilege-escalation command patterns. */
const DESTRUCTIVE_COMMAND_PATTERNS: readonly RegExp[] = [
  /\brm\s+-[a-z]*r[a-z]*f\b|\brm\s+-[a-z]*f[a-z]*r\b/i,
  /\bgit\s+push\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\bgit\s+config\b/i,
  /\bsudo\b/i,
  /\bchmod\b|\bchown\b/i,
  /\bcurl\b|\bwget\b|\bssh\b|\bscp\b|\brsync\b|\bnc\b|\bncat\b/i,
  /\bdocker\b|\bkubectl\b|\bhelm\b|\bterraform\b/i,
  /\bpsql\b|\bdrop\s+table\b|\btruncate\s+table\b|\bdelete\s+from\b/i,
  /\bmigrate\b|\bdb:push\b|\bdrizzle-kit\s+push\b/i,
  /\.env\b|id_rsa|id_ed25519|\/etc\/|keychain|security\s+find-/i,
];

/** Read-only `git branch` listing flags (blocks `-D`, `-d`, `-f`, `-m`, branch creation, etc.). */
const READ_ONLY_GIT_BRANCH_RE =
  /^git\s+branch(\s+(--show-current|--list|-l|--all|-a|--remotes|-r|-v|-vv|--verbose|--no-color|--color=never))*$/;

/** Strict allowlist of safe, read-only, test, and lint commands for Tier-0 worktree auto-allow. */
const SAFE_WORKTREE_COMMAND_PATTERNS: readonly RegExp[] = [
  /^git\s+(status|diff|log|show|rev-parse)(\s|$)/,
  READ_ONLY_GIT_BRANCH_RE,
  /^(bun|npm|pnpm|yarn)\s+(test|run\s+(test|typecheck|lint|check))(\s|$)/,
  /^bun\s+test(\s|$)/,
  /^(bunx|npx)\s+(biome\s+check|tsc\s+--noEmit|eslint|vitest\s+run|jest)(\s|$)/,
  /^(tsc\s+--noEmit|biome\s+check|eslint|pytest|ruff\s+check|cargo\s+(test|check|clippy)|go\s+test|go\s+vet)(\s|$)/,
  /^(pwd|ls|wc)(\s|$)/,
];

/** Strictly read-only commands allowed even in `read_only` permission mode. */
const STRICT_READ_ONLY_COMMAND_PATTERNS: readonly RegExp[] = [
  /^git\s+(status|diff|log|show|rev-parse)(\s|$)/,
  READ_ONLY_GIT_BRANCH_RE,
  /^(pwd|ls|wc)(\s|$)/,
];

/** Sensitive file paths that are NEVER auto-allowed even inside a worktree. */
const SENSITIVE_FILE_PATTERNS: readonly RegExp[] = [
  /(^|\/)\.env($|\.)/i,
  /(^|\/)\.git\/(config|hooks\/)/i,
  /\.(pem|key|p12|pfx)$/i,
  /(^|\/)(id_rsa|id_ed25519)(\.pub)?$/i,
];

function isSensitivePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  return SENSITIVE_FILE_PATTERNS.some((pattern) => pattern.test(normalized));
}

function isDestructiveCommand(command: string): boolean {
  return DESTRUCTIVE_COMMAND_PATTERNS.some((pattern) => pattern.test(command));
}

function isCommandAllowlisted(
  command: string,
  patterns: readonly RegExp[],
): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  if (SHELL_CHAIN_OR_REDIRECT_RE.test(trimmed)) return false;
  if (isDestructiveCommand(trimmed)) return false;
  // Block git flags that can execute arbitrary binaries or write files (`-c`, `--exec`,
  // `--upload-pack`, `--output`, `--ext-diff`, `--textconv`).
  if (
    /^git\s+/.test(trimmed) &&
    /(^|\s)(-c|--config|--exec|--upload-pack|--receive-pack|--output|-o|--ext-diff|--textconv)(\s|=|$)/.test(
      trimmed,
    )
  ) {
    return false;
  }
  return patterns.some((pattern) => pattern.test(trimmed));
}

function resolveVerifiedWorktreeTarget(
  filePath: string,
  worktreePath: string,
): { inside: boolean; resolvedTarget: string; relPath: string } | null {
  if (!existsSync(worktreePath)) return null;
  const realWorktree = realpathSync(worktreePath);
  const resolvedTarget = path.isAbsolute(filePath)
    ? resolvePathPreservingSymlinks(filePath)
    : resolvePathPreservingSymlinks(path.join(realWorktree, filePath));
  const inside = isPathWithinRoot(resolvedTarget, realWorktree);
  const relPath = path.relative(realWorktree, resolvedTarget);
  return { inside, resolvedTarget, relPath };
}

function escalate(
  reason: string,
  safetyFloor: string,
): PermissionPolicyVerdict {
  return {
    tier: 2,
    decision: "escalate_board",
    reason,
    safetyFloor,
    requiresSlideToConfirm: true,
  };
}

/**
 * 3-Tier Anti-Rubber-Stamp `BgPermissionPolicy`:
 * - Tier 0: Verified isolated worktree file edits & strict read-only/test/lint commands auto-allow.
 * - Tier 1: Non-destructive mid-run questions route to Bot triage (`ask_bot` / `input.requested`).
 * - Tier 2: Destructive, network, secret, out-of-worktree, or `ask_always` actions escalate to
 *   a `/board` Action Card with `SlideToConfirm` (and ZERO Bot tool to approve Tier-2 actions!).
 */
export function createBgPermissionPolicy(): BgPermissionPolicy {
  return {
    evaluatePermission({
      permissionMode,
      worktreePath,
      event,
      autoReviewed = false,
    }) {
      // `ask_always` always escalates every permission request to human `/board` review.
      if (permissionMode === "ask_always") {
        return escalate(
          "Session is configured in ask_always mode; human approval is required.",
          "Human confirmation required for every action in ask_always mode.",
        );
      }

      // Network & arbitrary MCP escalations are always Tier 2 unless in full_auto_sandbox.
      // Even in `full_auto_sandbox`, destructive commands AND sensitive files (`.env`, `.git/hooks/*`,
      // private keys) are NEVER auto-allowed.
      if (permissionMode === "full_auto_sandbox") {
        if (event.filePath) {
          if (isSensitivePath(event.filePath)) {
            return escalate(
              `Sensitive file "${event.filePath}" requires human confirmation even in sandbox.`,
              "Secret, credential, or git-hook file edits always require human confirmation.",
            );
          }
          if (worktreePath && existsSync(worktreePath)) {
            const resolved = resolveVerifiedWorktreeTarget(
              event.filePath,
              worktreePath,
            );
            if (
              resolved &&
              (isSensitivePath(resolved.resolvedTarget) ||
                isSensitivePath(resolved.relPath))
            ) {
              return escalate(
                `Resolved target "${resolved.relPath}" for "${event.filePath}" is a sensitive file and cannot be auto-edited.`,
                "Secret, credential, or git-hook file edits always require human confirmation.",
              );
            }
          }
        }
        if (event.command && isDestructiveCommand(event.command)) {
          return escalate(
            `High-blast-radius command requires human confirmation even in sandbox: ${event.command.slice(0, 120)}`,
            "Destructive or credential-touching command blocked from auto-approval.",
          );
        }
        return {
          tier: 0,
          decision: "allow_once",
          reason: "Auto-allowed inside isolated full_auto_sandbox session.",
        };
      }

      if (permissionMode === "read_only") {
        if (
          event.kind === "command" &&
          event.command &&
          isCommandAllowlisted(event.command, STRICT_READ_ONLY_COMMAND_PATTERNS)
        ) {
          return {
            tier: 0,
            decision: "allow_once",
            reason: "Read-only inspection command allowed in read_only mode.",
          };
        }
        return escalate(
          `Action "${event.title}" is outside read_only permission mode.`,
          "Session is restricted to read-only operations; human approval required.",
        );
      }

      // `worktree_auto`: requires a verified isolated worktree on disk.
      const hasVerifiedWorktree =
        typeof worktreePath === "string" &&
        worktreePath.trim().length > 0 &&
        existsSync(worktreePath);

      if (!hasVerifiedWorktree || !worktreePath) {
        return escalate(
          "No verified isolated git worktree is bound to this session.",
          "Tier-0 auto-allow requires an isolated git worktree.",
        );
      }

      // (a) File read/edit strictly inside `realpath(worktreePath)` and non-sensitive
      // (checking BOTH raw path AND symlink-resolved target so worktree-local symlinks
      // like `safe.ts -> .env` or `.git/hooks/pre-commit` cannot bypass Tier-2 escalation).
      if (event.kind === "edit") {
        if (!event.filePath?.trim()) {
          return escalate(
            "File edit request did not provide a verifiable filePath.",
            "Unverified file edit escalated for human review.",
          );
        }
        if (isSensitivePath(event.filePath)) {
          return escalate(
            `Sensitive file "${event.filePath}" cannot be auto-edited.`,
            "Secret, credential, or git-hook file edits always require human confirmation.",
          );
        }
        const resolved = resolveVerifiedWorktreeTarget(
          event.filePath,
          worktreePath,
        );
        if (!resolved?.inside) {
          return escalate(
            `File path "${event.filePath}" escapes the isolated worktree boundary.`,
            "Out-of-worktree file modification requires human confirmation.",
          );
        }
        if (
          isSensitivePath(resolved.resolvedTarget) ||
          isSensitivePath(resolved.relPath)
        ) {
          return escalate(
            `Resolved target "${resolved.relPath}" for "${event.filePath}" is a sensitive file and cannot be auto-edited.`,
            "Secret, credential, or git-hook file edits always require human confirmation.",
          );
        }
        return {
          tier: 0,
          decision: "allow_once",
          reason: `Worktree-confined edit inside ${path.basename(worktreePath)}.`,
        };
      }

      // (b) Strict read-only / test / lint command allowlist (zero shell chaining).
      if (event.kind === "command") {
        if (
          event.command &&
          isCommandAllowlisted(event.command, SAFE_WORKTREE_COMMAND_PATTERNS)
        ) {
          return {
            tier: 0,
            decision: "allow_once",
            reason: "Allowlisted read-only/test/lint command inside worktree.",
          };
        }
        return escalate(
          `Command requires human approval: ${(event.command ?? event.title).slice(0, 160)}`,
          "Shell command is outside the safe worktree test/lint allowlist.",
        );
      }

      // (c) `_meta.antigravity.autoReview` in `worktree_auto` mode (never for network/destructive/sensitive).
      if (
        autoReviewed &&
        event.kind !== "network" &&
        (!event.command || !isDestructiveCommand(event.command))
      ) {
        if (event.filePath) {
          const resolved = resolveVerifiedWorktreeTarget(
            event.filePath,
            worktreePath,
          );
          if (
            isSensitivePath(event.filePath) ||
            !resolved?.inside ||
            isSensitivePath(resolved.resolvedTarget) ||
            isSensitivePath(resolved.relPath)
          ) {
            return escalate(
              `Auto-reviewed file operation "${event.filePath}" touches a sensitive or out-of-worktree path.`,
              "Secret, credential, git-hook, or out-of-worktree edits always require human confirmation.",
            );
          }
        }
        return {
          tier: 0,
          decision: "allow_once",
          reason: "Auto-reviewed safe worktree operation.",
        };
      }

      return escalate(
        `High-blast-radius ${event.kind} permission "${event.title}" requires human decision.`,
        "External network, MCP, or unverified tool actions require human confirmation.",
      );
    },

    evaluateInputRequest({ event }) {
      if (event.inputKind === "auth") {
        return {
          tier: 2,
          route: "escalate_board",
          reason: "Authentication prompts always require direct human action.",
        };
      }
      return {
        tier: 1,
        route: "bot_triage",
        reason: "Non-destructive worker question routed to supervising Bot.",
      };
    },
  };
}
