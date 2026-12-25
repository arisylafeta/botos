import { realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BANNED_SUBPROCESS_ENV_PREFIXES,
  BANNED_SUBPROCESS_ENV_SUFFIXES,
  BANNED_SUBPROCESS_ENV_VARS,
  isBannedSubprocessEnvVar,
  SUBPROCESS_RUNTIME_CALLBACK_ENV_VARS,
} from "@openbot/shared/background-agents";
import type { AuthMode, DriverCommandConfig } from "./types";

export {
  BANNED_SUBPROCESS_ENV_PREFIXES,
  BANNED_SUBPROCESS_ENV_SUFFIXES,
  BANNED_SUBPROCESS_ENV_VARS,
  isBannedSubprocessEnvVar,
  SUBPROCESS_RUNTIME_CALLBACK_ENV_VARS,
};

/**
 * Canonical set of server secrets that must NEVER leak into any local or sandbox
 * background-agent subprocess, derived directly from `@openbot/shared/background-agents`.
 */
export const BANNED_SERVER_ENV_VARS: ReadonlySet<string> = new Set(
  BANNED_SUBPROCESS_ENV_VARS,
);

/**
 * Safe non-secret OS/runtime baseline variables required for local CLI binaries to locate
 * executables, resolve HOME/XDG config directories, handle locale/TLS certs, and respect proxies.
 */
export const SAFE_BASELINE_ENV_VARS: readonly string[] = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "COLORTERM",
  "TMPDIR",
  "TMP",
  "TEMP",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  "SSH_AUTH_SOCK",
  "NO_COLOR",
  "FORCE_COLOR",
  "CI",
  "TZ",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
];

/**
 * Case-insensitive check against the canonical shared banned subprocess env policy
 * (exact secret names, reserved prefixes, reserved secret suffixes, and internal markers).
 */
export function isBannedServerEnvVar(name: string): boolean {
  return isBannedSubprocessEnvVar(name);
}

/**
 * Constructs a stripped child process environment.
 *
 * Security invariants:
 * 1. Never inherits arbitrary `process.env` variables. Only `SAFE_BASELINE_ENV_VARS` plus
 *    explicitly allowlisted keys are copied from `sourceEnv`.
 * 2. Hard-blocks all `BANNED_SUBPROCESS_ENV_VARS`, prefixes, and suffixes from both
 *    `envAllowlist` and `extras` (while allowing ephemeral run-scoped callback vars in
 *    `SUBPROCESS_RUNTIME_CALLBACK_ENV_VARS`).
 * 3. When `authMode === "consumer_oauth"`, explicitly strips `ANTHROPIC_API_KEY`
 *    (case-insensitive) plus any caller-specified `extraBlockedKeys` so API keys never
 *    override consumer OAuth logins.
 */
export function buildSafeChildEnv(
  envAllowlist?: readonly string[],
  extras?: Record<string, string | undefined>,
  authMode?: AuthMode,
  sourceEnv: Record<string, string | undefined> = process.env,
  extraBlockedKeys?: readonly string[],
): Record<string, string> {
  const blockedUpper = new Set<string>(
    (extraBlockedKeys ?? []).map((key) => key.trim().toUpperCase()),
  );
  if (authMode === "consumer_oauth") {
    blockedUpper.add("ANTHROPIC_API_KEY");
  }

  const isDisallowed = (key: string): boolean => {
    const upper = key.trim().toUpperCase();
    return !upper || isBannedSubprocessEnvVar(key) || blockedUpper.has(upper);
  };

  const result: Record<string, string> = {};

  for (const key of SAFE_BASELINE_ENV_VARS) {
    if (isDisallowed(key)) continue;
    const val = sourceEnv[key];
    if (typeof val === "string") {
      result[key] = val;
    }
  }

  if (envAllowlist) {
    for (const rawKey of envAllowlist) {
      const key = rawKey.trim();
      if (!key || isDisallowed(key)) continue;
      const val = sourceEnv[key];
      if (typeof val === "string") {
        result[key] = val;
      }
    }
  }

  if (extras) {
    for (const [rawKey, val] of Object.entries(extras)) {
      const key = rawKey.trim();
      if (!key || typeof val !== "string" || isDisallowed(key)) continue;
      result[key] = val;
    }
  }

  // Final defense-in-depth sweep: strip banned server secrets and OAuth-conflicting keys.
  for (const key of Object.keys(result)) {
    if (isDisallowed(key)) {
      delete result[key];
    }
  }

  return result;
}

export class WorkspaceConfinementError extends Error {
  readonly code = "WORKSPACE_CONFINEMENT_VIOLATION";

  constructor(message: string) {
    super(message);
    this.name = "WorkspaceConfinementError";
  }
}

export function expandHomePath(
  rawPath: string,
  homeDir: string = os.homedir(),
): string {
  if (rawPath === "~") return homeDir;
  if (rawPath.startsWith("~/")) {
    return path.join(homeDir, rawPath.slice(2));
  }
  return rawPath;
}

function isPathInsideRoot(target: string, root: string): boolean {
  if (target === root) return true;
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return target.startsWith(prefix);
}

/**
 * Resolves `targetPath` via `fs.realpathSync` and verifies it is an existing directory
 * strictly inside at least one `realpathSync`-resolved directory in `allowedWorkspaces`.
 *
 * Fails closed on empty `allowedWorkspaces`, NUL bytes, non-directories, `..` traversal,
 * prefix collisions (`/tmp/ws` vs `/tmp/ws-evil`), and symlink escapes.
 */
export function resolveConfinedWorkspace(
  targetPath: string,
  allowedWorkspaces: readonly string[],
): string {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    throw new WorkspaceConfinementError("Workspace path must be non-empty.");
  }
  if (targetPath.includes("\0")) {
    throw new WorkspaceConfinementError(
      "Workspace path contains illegal NUL byte.",
    );
  }
  if (!allowedWorkspaces || allowedWorkspaces.length === 0) {
    throw new WorkspaceConfinementError(
      "No allowedWorkspaces configured for workspace confinement.",
    );
  }

  const expandedTarget = expandHomePath(targetPath.trim());

  let resolvedTarget: string;
  try {
    resolvedTarget = realpathSync(expandedTarget);
  } catch {
    throw new WorkspaceConfinementError(
      `Workspace path does not exist or cannot be resolved: ${targetPath}`,
    );
  }

  try {
    if (!statSync(resolvedTarget).isDirectory()) {
      throw new WorkspaceConfinementError(
        `Workspace path is not a directory: ${targetPath}`,
      );
    }
  } catch (error) {
    if (error instanceof WorkspaceConfinementError) {
      throw error;
    }
    throw new WorkspaceConfinementError(
      `Workspace path could not be inspected: ${targetPath}`,
    );
  }

  for (const rawRoot of allowedWorkspaces) {
    if (
      typeof rawRoot !== "string" ||
      !rawRoot.trim() ||
      rawRoot.includes("\0")
    ) {
      continue;
    }
    let resolvedRoot: string;
    try {
      resolvedRoot = realpathSync(expandHomePath(rawRoot.trim()));
      if (!statSync(resolvedRoot).isDirectory()) {
        continue;
      }
    } catch {
      continue;
    }
    if (isPathInsideRoot(resolvedTarget, resolvedRoot)) {
      return resolvedTarget;
    }
  }

  throw new WorkspaceConfinementError(
    `Workspace path "${resolvedTarget}" is outside allowedWorkspaces.`,
  );
}

/**
 * Resolves the working directory for a local driver invocation, failing closed whenever a path
 * is requested without a matching confined root in `commandConfig`.
 */
export function resolveDriverWorkspace(
  requestedCwd: string | undefined,
  commandConfig: DriverCommandConfig | null | undefined,
): string | undefined {
  const candidate =
    requestedCwd ??
    commandConfig?.defaultWorkspace ??
    commandConfig?.allowedWorkspaces?.[0];

  if (!candidate) {
    return undefined;
  }

  const effectiveAllowed =
    commandConfig?.allowedWorkspaces !== undefined
      ? commandConfig.allowedWorkspaces
      : commandConfig?.defaultWorkspace
        ? [commandConfig.defaultWorkspace]
        : [];

  return resolveConfinedWorkspace(candidate, effectiveAllowed);
}
