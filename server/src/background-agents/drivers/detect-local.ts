import { accessSync, constants, existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildSafeChildEnv } from "./env-guard";
import type { BackgroundAgentDriverId } from "./types";

export type LocalAuthStatus = "ready" | "needs_auth" | "unknown";

export interface LocalAuthProbeSpec {
  /** Safe read-only subcommand args (e.g. ["login", "--status"]). Never prints secrets in return. */
  commandArgs?: readonly string[];
  /** Exit codes indicating authenticated status (default [0]). */
  okExitCodes?: readonly number[];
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

export const LOCAL_AGENT_TARGETS: readonly LocalAgentDetectTarget[] = [
  {
    id: "antigravity",
    name: "Google Antigravity",
    binaries: ["agy"],
    fallbackPaths: ["~/.antigravity/bin/agy", "~/.local/bin/agy"],
    versionArgs: ["--version"],
    driver: "acp_stdio",
    defaultArgs: ["acp", "--process-per-session"],
    authCheck: {
      commandArgs: ["login", "--status"],
      okExitCodes: [0],
      notLoggedInRegex: /\bnot\s+logged\s+in\b|\bunauthenticated\b/i,
      envVarsAny: ["GEMINI_API_KEY"],
      loginHint:
        "Run `agy login` to sign in with Google, or provide GEMINI_API_KEY.",
    },
  },
  {
    id: "claude-code",
    name: "Claude Code",
    binaries: ["claude"],
    fallbackPaths: ["~/.local/bin/claude", "~/.claude/local/claude"],
    versionArgs: ["--version"],
    driver: "acp_stdio",
    nativeUpgradeDriver: "claude_native",
    defaultArgs: ["-y", "@agentclientprotocol/claude-agent-acp"],
    authCheck: {
      commandArgs: ["auth", "status", "--json"],
      okExitCodes: [0],
      jsonLoggedInKeys: ["loggedIn", "authenticated"],
      notLoggedInRegex: /\bnot\s+logged\s+in\b/i,
      envVarsAny: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"],
      configFilesAny: ["~/.claude/.credentials.json"],
      loginHint: "Run `claude auth login` or provide ANTHROPIC_API_KEY.",
    },
  },
  {
    id: "codex",
    name: "OpenAI Codex",
    binaries: ["codex"],
    fallbackPaths: ["~/.bun/bin/codex", "~/.local/bin/codex"],
    versionArgs: ["--version"],
    driver: "acp_stdio",
    nativeUpgradeDriver: "codex_app_server",
    defaultArgs: ["-y", "@agentclientprotocol/codex-acp"],
    authCheck: {
      commandArgs: ["login", "status"],
      okExitCodes: [0],
      notLoggedInRegex: /\bnot\s+logged\s+in\b|\bunauthenticated\b/i,
      envVarsAny: ["OPENAI_API_KEY", "CODEX_API_KEY"],
      configFilesAny: ["~/.codex/auth.json"],
      loginHint: "Run `codex login` or provide OPENAI_API_KEY.",
    },
  },
  {
    id: "pi",
    name: "Pi Coding Agent",
    binaries: ["pi"],
    fallbackPaths: ["~/.bun/bin/pi", "~/.local/bin/pi"],
    versionArgs: ["--version"],
    driver: "acp_stdio",
    nativeUpgradeDriver: "pi_rpc",
    defaultArgs: ["-y", "pi-acp"],
    authCheck: {
      envVarsAny: [
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "OPENROUTER_API_KEY",
      ],
      configFilesAny: ["~/.pi/agent/auth.json"],
      loginHint: "Run `pi` and `/login`, or configure a provider API key.",
    },
  },
  {
    id: "opencode",
    name: "OpenCode",
    binaries: ["opencode"],
    fallbackPaths: ["~/.opencode/bin/opencode", "~/.local/bin/opencode"],
    versionArgs: ["--version"],
    driver: "acp_stdio",
    defaultArgs: ["acp"],
    authCheck: {
      envVarsAny: [
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "OPENROUTER_API_KEY",
      ],
      configFilesAny: [
        "~/.local/share/opencode/opencode.db",
        "~/.local/share/opencode/auth.json",
      ],
      loginHint: "Run `opencode auth login` or set a provider API key.",
    },
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    binaries: ["gemini"],
    fallbackPaths: ["~/.bun/bin/gemini", "~/.local/bin/gemini"],
    versionArgs: ["--version"],
    driver: "acp_stdio",
    defaultArgs: ["--acp"],
    authCheck: {
      envVarsAny: ["GEMINI_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI"],
      configFilesAny: [
        "~/.gemini/oauth_creds.json",
        "~/.gemini/google_accounts.json",
      ],
      loginHint:
        "Run `gemini` once to sign in with Google, or set GEMINI_API_KEY.",
    },
  },
  {
    id: "hermes",
    name: "Hermes Agent",
    binaries: ["hermes"],
    fallbackPaths: ["~/.local/bin/hermes"],
    versionArgs: ["--version"],
    driver: "acp_stdio",
    nativeUpgradeDriver: "hermes_gateway",
    defaultArgs: ["acp"],
    authCheck: {
      envVarsAny: ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"],
      configFilesAny: ["~/.hermes/.env", "~/.hermes/config.yaml"],
      loginHint: "Run `hermes setup` or configure ~/.hermes/.env.",
    },
  },
  {
    id: "goose",
    name: "Goose",
    binaries: ["goose"],
    fallbackPaths: ["~/.local/bin/goose"],
    versionArgs: ["--version"],
    driver: "acp_stdio",
    defaultArgs: ["acp"],
    authCheck: {
      envVarsAny: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GOOGLE_API_KEY"],
      configFilesAny: ["~/.config/goose/config.yaml"],
      loginHint: "Run `goose configure` to choose a model provider.",
    },
  },
  {
    id: "cursor-cli",
    name: "Cursor CLI",
    binaries: ["agent", "cursor-agent"],
    fallbackPaths: ["~/.local/bin/agent", "~/.local/bin/cursor-agent"],
    versionArgs: ["--version"],
    driver: "acp_stdio",
    defaultArgs: ["acp"],
    authCheck: {
      commandArgs: ["status"],
      okExitCodes: [0],
      notLoggedInRegex: /\bnot\s+logged\s+in\b|\bunauthenticated\b/i,
      envVarsAny: ["CURSOR_API_KEY"],
      loginHint: "Run `agent login` or provide CURSOR_API_KEY.",
    },
  },
  {
    id: "factory-droid",
    name: "Factory Droid",
    binaries: ["droid"],
    fallbackPaths: ["~/.local/bin/droid"],
    versionArgs: ["--version"],
    driver: "acp_stdio",
    defaultArgs: ["exec", "--output-format", "acp"],
    authCheck: {
      envVarsAny: ["FACTORY_API_KEY"],
      configFilesAny: ["~/.factory/auth.json"],
      loginHint: "Run `droid` to sign in or provide FACTORY_API_KEY.",
    },
  },
];

const SEMVER_RE = /([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/;
const DEFAULT_PROBE_TIMEOUT_MS = 3_000;

function expandTilde(rawPath: string, homeDir: string): string {
  if (rawPath === "~") return homeDir;
  if (rawPath.startsWith("~/")) {
    return path.join(homeDir, rawPath.slice(2));
  }
  return rawPath;
}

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
      const expanded = expandTilde(rawFallback, homeDir);
      if (isExecutableFile(expanded)) {
        return { binary: path.basename(expanded), binaryPath: expanded };
      }
    }
  }

  return null;
}

interface ProbeOutput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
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
): Promise<ProbeOutput> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const proc = Bun.spawn([binaryPath, ...args], {
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });

    const timedOut = await Promise.race([
      proc.exited.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs);
      }),
    ]);

    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }

    if (timedOut) {
      try {
        proc.kill("SIGTERM");
      } catch {
        // Ignore already exited
      }
      const exitedAfterTerm = await Promise.race([
        proc.exited.then(() => true),
        new Promise<boolean>((resolve) => {
          killTimer = setTimeout(() => resolve(false), 200);
        }),
      ]);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      if (!exitedAfterTerm) {
        try {
          proc.kill("SIGKILL");
        } catch {
          // Ignore already exited
        }
        await proc.exited.catch(() => {});
      }
      return { exitCode: null, stdout: "", stderr: "", timedOut: true };
    }

    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text().catch(() => ""),
      new Response(proc.stderr).text().catch(() => ""),
    ]);

    return {
      exitCode: proc.exitCode,
      stdout,
      stderr,
      timedOut: false,
    };
  } catch {
    return { exitCode: null, stdout: "", stderr: "", timedOut: false };
  } finally {
    if (timer) clearTimeout(timer);
    if (killTimer) clearTimeout(killTimer);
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
          const parsed = JSON.parse(out.stdout.trim()) as Record<
            string,
            unknown
          >;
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
        } catch {
          // Non-JSON output; fall through to exit code + regex check below.
        }
      }

      if (!jsonAuthDetermined) {
        if (okCodes.includes(out.exitCode)) {
          if (!spec.notLoggedInRegex?.test(combined)) {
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
      const expanded = expandTilde(rawFile, homeDir);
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
 * Probes locally installed coding-agent CLIs (`agy`, `claude`, `codex`, `pi`, `opencode`,
 * `gemini`, `hermes`, `goose`, `agent`, `droid`) in parallel.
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

  // Build stripped child env for probe commands (never leaks DATABASE_URL, KEY_ENCRYPTION_KEY, etc.)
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

      const versionMatch = SEMVER_RE.exec(
        `${versionProbe.stdout}\n${versionProbe.stderr}`,
      );

      return {
        id: target.id,
        name: target.name,
        installed: true,
        binary: found.binary,
        binaryPath: found.binaryPath,
        ...(versionMatch ? { version: versionMatch[1] } : {}),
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
