import { accessSync, constants, existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type BackgroundAgentManifest,
  BUILTIN_BACKGROUND_AGENT_MANIFESTS,
} from "@openbot/shared/background-agents";
import { buildSafeChildEnv, expandHomePath } from "./env-guard";
import { isRecord } from "./shared/json-utils";
import {
  type QuickCommandResult,
  runQuickCommand,
} from "./shared/process-utils";
import type { BackgroundAgentDriverId } from "./types";

export type LocalAuthStatus = "ready" | "needs_auth" | "unknown";

export interface LocalAuthProbeSpec {
  /** Safe read-only subcommand args (e.g. ["login", "--status"]). Never prints secrets in return. */
  commandArgs?: readonly string[];
  /** Exit codes indicating authenticated status (default [0]). */
  okExitCodes?: readonly number[];
  /** Optional regex on stdout/stderr required for authenticated status. */
  okStdoutRegex?: RegExp;
  /** Optional JSON boolean field keys indicating logged-in state (e.g. ["loggedIn", "authenticated"]). */
  jsonLoggedInKeys?: readonly string[];
  /** Optional regex on stdout that means NOT logged in even if exit code is 0. */
  notLoggedInRegex?: RegExp;
  /** Env var names whose presence indicates API-key auth is configured. */
  envVarsAny?: readonly string[];
  /** Config/credential paths checked strictly via `existsSync` (contents are NEVER read!). */
  configFilesAny?: readonly string[];
  /** Actionable human login hint when authStatus === "needs_auth". */
  loginHint: string;
}

export interface LocalAgentDetectTarget {
  id: string;
  name: string;
  binaries: readonly string[];
  fallbackPaths: readonly string[];
  versionArgs: readonly string[];
  versionRegex?: RegExp;
  driver: BackgroundAgentDriverId;
  nativeUpgradeDriver?: BackgroundAgentDriverId;
  defaultArgs: readonly string[];
  authCheck: LocalAuthProbeSpec;
}

export interface DetectedLocalAgent {
  id: string;
  name: string;
  installed: boolean;
  binary?: string;
  binaryPath?: string;
  version?: string;
  authStatus: LocalAuthStatus;
  authSource?: "cli_status" | "env_var" | "config_file" | "none";
  loginHint?: string;
  driver: BackgroundAgentDriverId;
  nativeUpgradeDriver?: BackgroundAgentDriverId;
  defaultArgs: readonly string[];
}

export interface DetectLocalOptions {
  env?: Record<string, string | undefined>;
  homeDir?: string;
  timeoutMs?: number;
  agentIds?: readonly string[];
  targets?: readonly LocalAgentDetectTarget[];
  includeFallbackPaths?: boolean;
}

const SEMVER_RE = /([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/;
const DEFAULT_PROBE_TIMEOUT_MS = 3_000;

function compileOptionalRegex(
  pattern: string | undefined,
  flags?: string,
): RegExp | undefined {
  if (!pattern) return undefined;
  try {
    return new RegExp(pattern, flags);
  } catch {
    return undefined;
  }
}

function manifestToDetectTarget(
  manifest: BackgroundAgentManifest,
): LocalAgentDetectTarget | null {
  const local = manifest.local;
  if (!local) return null;

  // Hybrid manifests (e.g. Hermes, OpenClaw) declare their remote gateway as `driver`
  // while their local CLI runs over ACP stdio (`<cli> acp`).
  const isHybridRemote =
    manifest.locality === "hybrid" && manifest.driver !== "acp_stdio";
  const driver: BackgroundAgentDriverId = isHybridRemote
    ? "acp_stdio"
    : manifest.driver;
  const nativeUpgradeDriver: BackgroundAgentDriverId | undefined =
    isHybridRemote
      ? (manifest.nativeUpgradeDriver ?? manifest.driver)
      : manifest.nativeUpgradeDriver;

  const ac = local.detect.authCheck;
  const authCheck: LocalAuthProbeSpec = {
    ...(ac?.commandArgs ? { commandArgs: ac.commandArgs } : {}),
    ...(ac?.okExitCodes ? { okExitCodes: ac.okExitCodes } : {}),
    ...(ac?.okStdoutRegex
      ? { okStdoutRegex: compileOptionalRegex(ac.okStdoutRegex, "i") }
      : {}),
    ...(ac?.jsonLoggedInKeys ? { jsonLoggedInKeys: ac.jsonLoggedInKeys } : {}),
    ...(ac?.notLoggedInRegex
      ? { notLoggedInRegex: compileOptionalRegex(ac.notLoggedInRegex, "i") }
      : {}),
    ...(ac?.envVarsAny ? { envVarsAny: ac.envVarsAny } : {}),
    ...(ac?.configFilesAny ? { configFilesAny: ac.configFilesAny } : {}),
    loginHint:
      ac?.loginHint ?? `Configure authentication for ${manifest.name}.`,
  };

  return {
    id: manifest.id,
    name: manifest.name,
    binaries: local.detect.binaries,
    fallbackPaths: local.detect.fallbackPaths ?? [],
    versionArgs: local.detect.versionArgs,
    ...(local.detect.versionRegex
      ? { versionRegex: compileOptionalRegex(local.detect.versionRegex) }
      : {}),
    driver,
    ...(nativeUpgradeDriver ? { nativeUpgradeDriver } : {}),
    defaultArgs: local.spawn.args,
    authCheck,
  };
}

/**
 * Local CLI detection targets derived directly from the canonical 1-file OSS
 * registry (`BUILTIN_BACKGROUND_AGENT_MANIFESTS`) so adding a new manifest
 * automatically enables local detection without duplicating catalog tables.
 */
export const LOCAL_AGENT_TARGETS: readonly LocalAgentDetectTarget[] =
  Object.freeze(
    BUILTIN_BACKGROUND_AGENT_MANIFESTS.map(manifestToDetectTarget).filter(
      (target): target is LocalAgentDetectTarget => target !== null,
    ),
  );

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findBinaryOnPath(
  binaries: readonly string[],
  fallbackPaths: readonly string[],
  pathEnv: string,
  homeDir: string,
  includeFallbackPaths: boolean,
): { binary: string; binaryPath: string } | null {
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);

  for (const bin of binaries) {
    for (const dir of dirs) {
      const full = path.join(dir, bin);
      if (isExecutableFile(full)) {
        return { binary: bin, binaryPath: full };
      }
    }
  }

  if (includeFallbackPaths) {
    for (const rawFallback of fallbackPaths) {
      const expanded = expandHomePath(rawFallback, homeDir);
      if (isExecutableFile(expanded)) {
        return { binary: path.basename(expanded), binaryPath: expanded };
      }
    }
  }

  return null;
}

/**
 * Runs a short-timeout read-only CLI probe with a strictly stripped child environment.
 * Output is kept internal to this module and NEVER returned verbatim to callers.
 */
async function runShortProbe(
  binaryPath: string,
  args: readonly string[],
  env: Record<string, string>,
  timeoutMs: number,
): Promise<QuickCommandResult> {
  try {
    return await runQuickCommand([binaryPath, ...args], env, timeoutMs);
  } catch {
    return { exitCode: null, stdout: "", stderr: "", timedOut: false };
  }
}

async function probeAuthStatus(
  binaryPath: string,
  spec: LocalAuthProbeSpec,
  sourceEnv: Record<string, string | undefined>,
  safeEnv: Record<string, string>,
  homeDir: string,
  timeoutMs: number,
): Promise<{
  authStatus: LocalAuthStatus;
  authSource: "cli_status" | "env_var" | "config_file" | "none";
}> {
  // 1. Safe CLI auth status subcommand when supported (e.g. `agy login --status`, `claude auth status --json`, `codex login status`).
  let cliExplicitlyReportedNotLoggedIn = false;
  if (spec.commandArgs && spec.commandArgs.length > 0) {
    const out = await runShortProbe(
      binaryPath,
      spec.commandArgs,
      safeEnv,
      timeoutMs,
    );
    if (!out.timedOut && out.exitCode !== null) {
      const okCodes = spec.okExitCodes ?? [0];
      const combined = `${out.stdout}\n${out.stderr}`;

      let jsonAuthDetermined = false;
      if (spec.jsonLoggedInKeys && spec.jsonLoggedInKeys.length > 0) {
        try {
          const parsed: unknown = JSON.parse(out.stdout.trim());
          if (isRecord(parsed)) {
            for (const key of spec.jsonLoggedInKeys) {
              if (typeof parsed[key] === "boolean") {
                jsonAuthDetermined = true;
                if (parsed[key]) {
                  return { authStatus: "ready", authSource: "cli_status" };
                }
                cliExplicitlyReportedNotLoggedIn = true;
                break;
              }
            }
          }
        } catch {
          // Non-JSON output; fall through to exit code + regex check below.
        }
      }

      if (!jsonAuthDetermined) {
        if (okCodes.includes(out.exitCode)) {
          const matchesRequired =
            !spec.okStdoutRegex || spec.okStdoutRegex.test(combined);
          if (matchesRequired && !spec.notLoggedInRegex?.test(combined)) {
            return { authStatus: "ready", authSource: "cli_status" };
          }
          cliExplicitlyReportedNotLoggedIn = true;
        } else {
          cliExplicitlyReportedNotLoggedIn = true;
        }
      }
    }
  }

  // 2. Check existence of agent-specific auth/config files (stat only — NEVER read file contents),
  //    unless the CLI's own auth status command explicitly reported the user is not logged in.
  if (!cliExplicitlyReportedNotLoggedIn && spec.configFilesAny) {
    for (const rawFile of spec.configFilesAny) {
      const expanded = expandHomePath(rawFile, homeDir);
      if (existsSync(expanded)) {
        return { authStatus: "ready", authSource: "config_file" };
      }
    }
  }

  // 3. Check configured env var presence (boolean presence only — NEVER inspect or print value).
  if (spec.envVarsAny) {
    for (const key of spec.envVarsAny) {
      const val = sourceEnv[key];
      if (typeof val === "string" && val.trim().length > 0) {
        return { authStatus: "ready", authSource: "env_var" };
      }
    }
  }

  return { authStatus: "needs_auth", authSource: "none" };
}

/**
 * Probes locally installed coding-agent CLIs derived from `BUILTIN_BACKGROUND_AGENT_MANIFESTS`
 * in parallel.
 *
 * Security guarantees:
 * - Child probes receive strictly stripped env via `buildSafeChildEnv` (zero server secrets).
 * - Short timeouts with deterministic SIGTERM -> SIGKILL cleanup.
 * - NEVER reads credential file contents or echoes auth stdout/tokens in its output.
 */
export async function detectLocalBackgroundAgents(
  options: DetectLocalOptions = {},
): Promise<DetectedLocalAgent[]> {
  const sourceEnv = options.env ?? process.env;
  const homeDir = options.homeDir ?? sourceEnv.HOME ?? os.homedir();
  const pathEnv = sourceEnv.PATH ?? "";
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const includeFallbackPaths = options.includeFallbackPaths ?? true;

  const allTargets = options.targets ?? LOCAL_AGENT_TARGETS;
  const targets =
    options.agentIds && options.agentIds.length > 0
      ? allTargets.filter((t) => options.agentIds?.includes(t.id))
      : allTargets;

  // Build stripped child env for probe commands (never leaks server secrets).
  const probeSafeEnv = buildSafeChildEnv(
    undefined,
    { HOME: homeDir, PATH: pathEnv },
    undefined,
    sourceEnv,
  );

  return await Promise.all(
    targets.map(async (target): Promise<DetectedLocalAgent> => {
      const found = findBinaryOnPath(
        target.binaries,
        target.fallbackPaths,
        pathEnv,
        homeDir,
        includeFallbackPaths,
      );

      if (!found) {
        return {
          id: target.id,
          name: target.name,
          installed: false,
          authStatus: "unknown",
          authSource: "none",
          loginHint: target.authCheck.loginHint,
          driver: target.driver,
          ...(target.nativeUpgradeDriver
            ? { nativeUpgradeDriver: target.nativeUpgradeDriver }
            : {}),
          defaultArgs: target.defaultArgs,
        };
      }

      const [versionProbe, authProbe] = await Promise.all([
        runShortProbe(
          found.binaryPath,
          target.versionArgs,
          probeSafeEnv,
          timeoutMs,
        ),
        probeAuthStatus(
          found.binaryPath,
          target.authCheck,
          sourceEnv,
          probeSafeEnv,
          homeDir,
          timeoutMs,
        ),
      ]);

      const versionOutput = `${versionProbe.stdout}\n${versionProbe.stderr}`;
      const versionMatch =
        SEMVER_RE.exec(versionOutput) ??
        target.versionRegex?.exec(versionOutput);

      return {
        id: target.id,
        name: target.name,
        installed: true,
        binary: found.binary,
        binaryPath: found.binaryPath,
        ...(versionMatch
          ? { version: versionMatch[1] ?? versionMatch[0] }
          : {}),
        authStatus: authProbe.authStatus,
        authSource: authProbe.authSource,
        ...(authProbe.authStatus !== "ready"
          ? { loginHint: target.authCheck.loginHint }
          : {}),
        driver: target.driver,
        ...(target.nativeUpgradeDriver
          ? { nativeUpgradeDriver: target.nativeUpgradeDriver }
          : {}),
        defaultArgs: target.defaultArgs,
      };
    }),
  );
}
