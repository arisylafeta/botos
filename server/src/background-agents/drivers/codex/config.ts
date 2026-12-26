import { buildSafeChildEnv } from "../env-guard";
import { errorMessage } from "../shared/json-utils";
import { resolveCommandParts, runQuickCommand } from "../shared/process-utils";
import type {
  DriverCapabilities,
  DriverConnectionContext,
  DriverProbeResult,
} from "../types";

const CODEX_EXTRA_SAFE_ENV_KEYS = [
  "CODEX_HOME",
  "CODEX_PATH",
  "OPENAI_BASE_URL",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
] as const;

const CODEX_API_KEY_ENV_KEYS = ["OPENAI_API_KEY", "CODEX_API_KEY"] as const;
const CODEX_OAUTH_INSTRUCTIONS =
  "Run `codex login` (or `codex login --device-auth`) to authenticate.";

export const CODEX_APP_SERVER_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: true,
  sessionResume: true,
  sessionFork: true,
  gitWorktree: true,
  interactivePermissions: true,
  structuredDiffs: true,
  mcpInjection: false,
  httpPushHooks: false,
  pushWebhooks: false,
  costTelemetry: "tokens_only",
  resumableWatchCursor: false,
  modes: ["read-only", "workspace-write", "danger-full-access"],
};

export interface CodexAppServerDriverOptions {
  binary?: string;
  binaryArgs?: readonly string[];
  rpcTimeoutMs?: number;
  probeTimeoutMs?: number;
}

export function buildCodexChildEnv(
  ctx: Pick<DriverConnectionContext, "authMode" | "commandConfig" | "secrets">,
  sourceEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const allowlist = [
    ...CODEX_EXTRA_SAFE_ENV_KEYS,
    ...(ctx.authMode !== "consumer_oauth" ? CODEX_API_KEY_ENV_KEYS : []),
    ...(ctx.commandConfig?.envAllowlist ?? []),
  ];
  const extras: Record<string, string | undefined> = {};
  if (ctx.authMode === "api_key" && ctx.secrets?.outboundToken) {
    extras.CODEX_API_KEY = ctx.secrets.outboundToken;
    extras.OPENAI_API_KEY = ctx.secrets.outboundToken;
  }
  return buildSafeChildEnv(
    allowlist,
    extras,
    ctx.authMode,
    sourceEnv,
    ctx.authMode === "consumer_oauth" ? CODEX_API_KEY_ENV_KEYS : undefined,
  );
}

export function buildAppServerArgv(
  ctx: DriverConnectionContext,
  options: CodexAppServerDriverOptions,
): string[] {
  const { command, prefixArgs } = resolveCommandParts(ctx, {
    binary: options.binary,
    binaryArgs: options.binaryArgs,
    fallbackBinary: "codex",
  });
  const argv = [command, ...prefixArgs];
  if (!prefixArgs.includes("app-server")) {
    argv.push("app-server", "--listen", "stdio://");
  } else if (
    !prefixArgs.includes("--listen") &&
    !prefixArgs.includes("--stdio")
  ) {
    argv.push("--listen", "stdio://");
  }
  return argv;
}

export async function probeCodexAppServer(
  ctx: DriverConnectionContext,
  options: CodexAppServerDriverOptions,
): Promise<DriverProbeResult> {
  const { command, prefixArgs } = resolveCommandParts(ctx, {
    binary: options.binary,
    binaryArgs: options.binaryArgs,
    fallbackBinary: "codex",
  });
  const env = buildCodexChildEnv(ctx);
  const timeoutMs = options.probeTimeoutMs ?? 5_000;
  const fail = (
    status: DriverProbeResult["status"],
    extra: Partial<DriverProbeResult>,
  ): DriverProbeResult => ({
    ok: false,
    status,
    capabilities: CODEX_APP_SERVER_CAPABILITIES,
    ...extra,
  });

  let versionOutput: Awaited<ReturnType<typeof runQuickCommand>>;
  try {
    versionOutput = await runQuickCommand(
      [command, ...prefixArgs, "--version"],
      env,
      timeoutMs,
    );
  } catch (err) {
    return fail("offline", { error: errorMessage(err) });
  }
  if (versionOutput.timedOut) {
    return fail("offline", { error: `Command timed out after ${timeoutMs}ms` });
  }
  if (versionOutput.exitCode !== 0) {
    return fail("error", {
      binaryPath: command,
      error:
        versionOutput.stderr ||
        versionOutput.stdout ||
        `codex --version exited with code ${versionOutput.exitCode}`,
    });
  }

  const version = versionOutput.stdout.split("\n")[0]?.trim() || undefined;
  const needsAuth = (authInstructions: string) =>
    fail("needs_auth", { version, binaryPath: command, authInstructions });

  if (
    ctx.authMode === "api_key" &&
    !(env.CODEX_API_KEY || env.OPENAI_API_KEY)
  ) {
    return needsAuth(
      "Provide OPENAI_API_KEY or CODEX_API_KEY to authenticate Codex in api_key mode.",
    );
  }
  if (ctx.authMode === "consumer_oauth") {
    try {
      const loginCheck = await runQuickCommand(
        [command, ...prefixArgs, "login", "status"],
        env,
        timeoutMs,
      );
      if (loginCheck.timedOut || loginCheck.exitCode !== 0) {
        return needsAuth(CODEX_OAUTH_INSTRUCTIONS);
      }
    } catch {
      return needsAuth(CODEX_OAUTH_INSTRUCTIONS);
    }
  }

  return {
    ok: true,
    status: "online",
    version,
    binaryPath: command,
    capabilities: CODEX_APP_SERVER_CAPABILITIES,
  };
}
