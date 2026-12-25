import { realpathSync } from "node:fs";
import path from "node:path";
import type { AuthMode, DriverCommandConfig } from "./types";

/**
 * Server secrets that must NEVER leak into any local/sandbox background-agent subprocess,
 * even if explicitly requested in `envAllowlist` or `extras`.
 */
export const BANNED_SERVER_ENV_VARS: ReadonlySet<string> = new Set([
  "DATABASE_URL",
  "DIRECT_DATABASE_URL",
  "POSTGRES_URL",
  "POSTGRES_PASSWORD",
  "PGPASSWORD",
  "KEY_ENCRYPTION_KEY",
  "ENCRYPTION_KEY",
  "BETTER_AUTH_SECRET",
  "AGENT_TOOL_TOKEN",
  "MANAGED_AGENT_TOKEN",
  "DESKTOP_HOST_TOKEN",
  "INTERNAL_SERVICE_TOKEN",
  "OPENBOT_ENCRYPTION_KEY",
  "OPENBOT_INTERNAL_SECRET",
  "SUPABOTS_ENCRYPTION_KEY",
  "SUPABOTS_INTERNAL_SECRET",
  "SUPABOTS_DATABASE_URL",
  "SESSION_SECRET",
  "COOKIE_SECRET",
  "VAULT_KEY",
  "VAULT_TOKEN",
]);

const BANNED_SERVER_ENV_PREFIXES: readonly string[] = [
  "BETTER_AUTH_",
  "KEY_ENCRYPTION_",
  "OPENBOT_INTERNAL_",
  "SUPABOTS_INTERNAL_",
];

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

export function isBannedServerEnvVar(name: string): boolean {
  const upper = name.trim().toUpperCase();
  if (!upper) return true;
  if (BANNED_SERVER_ENV_VARS.has(upper)) return true;
  for (const prefix of BANNED_SERVER_ENV_PREFIXES) {
    if (upper.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * Constructs a stripped child process environment.
 *
 * Security invariants:
 * 1. Never inherits arbitrary `process.env` variables. Only `SAFE_BASELINE_ENV_VARS` plus
 *    explicitly allowlisted keys are copied from `sourceEnv`.
 * 2. Hard-blocks all `BANNED_SERVER_ENV_VARS` / prefixes from both `envAllowlist` and `extras`.
 * 3. When `authMode === "consumer_oauth"`, explicitly strips `ANTHROPIC_API_KEY` (case-insensitive)
 *    because Claude Code prioritizes API keys over consumer OAuth logins.
 */
export function buildSafeChildEnv(
  envAllowlist?: readonly string[],
  extras?: Record<string, string | undefined>,
  authMode?: AuthMode,
  sourceEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const result: Record<string, string> = {};

  for (const key of SAFE_BASELINE_ENV_VARS) {
    if (isBannedServerEnvVar(key)) continue;
    const val = sourceEnv[key];
    if (typeof val === "string") {
      result[key] = val;
    }
  }

  if (envAllowlist) {
    for (const rawKey of envAllowlist) {
      const key = rawKey.trim();
      if (!key || isBannedServerEnvVar(key)) continue;
      const val = sourceEnv[key];
      if (typeof val === "string") {
        result[key] = val;
      }
    }
  }

  if (extras) {
    for (const [rawKey, val] of Object.entries(extras)) {
      const key = rawKey.trim();
      if (!key || typeof val !== "string" || isBannedServerEnvVar(key))
        continue;
      result[key] = val;
    }
  }

  // Final defense-in-depth sweep: strip banned server secrets and OAuth-conflicting keys.
  for (const key of Object.keys(result)) {
    if (isBannedServerEnvVar(key)) {
      delete result[key];
      continue;
    }
    if (
      authMode === "consumer_oauth" &&
      key.toUpperCase() === "ANTHROPIC_API_KEY"
    ) {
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

function isPathInsideRoot(target: string, root: string): boolean {
  if (target === root) return true;
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return target.startsWith(prefix);
}

/**
 * Resolves `targetPath` via `fs.realpathSync` and verifies it resides strictly inside at least
 * one `realpathSync`-resolved directory in `allowedWorkspaces`.
 *
 * Prevents `..` traversal, prefix collisions (`/tmp/ws` vs `/tmp/ws-evil`), and symlink escapes.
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

  let resolvedTarget: string;
  try {
    resolvedTarget = realpathSync(targetPath);
  } catch {
    throw new WorkspaceConfinementError(
      `Workspace path does not exist or cannot be resolved: ${targetPath}`,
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
      resolvedRoot = realpathSync(rawRoot);
    } catch {
      continue;
    }
    if (isPathInsideRoot(resolvedTarget, resolvedRoot)) {
      return resolvedTarget;
    }
  }

  throw new WorkspaceConfinementError(
    `Workspace path "${resolvedTarget}" escapes configured allowedWorkspaces.`,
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
