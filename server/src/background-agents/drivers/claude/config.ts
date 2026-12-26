import {
  buildClaudeHookSettings,
  CLAUDE_STOP_HOOK_MAX_ACTIVE,
} from "../claude-hooks";
import { buildSafeChildEnv } from "../env-guard";
import { errorMessage, parseJsonObject } from "../shared/json-utils";
import { resolveCommandParts, runQuickCommand } from "../shared/process-utils";
import type {
  DriverCapabilities,
  DriverConnectionContext,
  DriverProbeResult,
  DriverStartInput,
} from "../types";

const CLAUDE_EXTRA_SAFE_ENV_KEYS = [
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_STOP_HOOK_BLOCK_CAP",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_MODEL",
  "AWS_REGION",
  "AWS_PROFILE",
  "CLOUD_ML_REGION",
  "ANTHROPIC_VERTEX_PROJECT_ID",
] as const;

const CLAUDE_STRIPPED_VALUE_FLAGS = [
  "--permission-mode",
  "--permission-prompts",
  "--permission-prompt-tool",
] as const;
const CLAUDE_STRIPPED_VALUE_SET = new Set<string>(CLAUDE_STRIPPED_VALUE_FLAGS);
const CLAUDE_STRIPPED_BOOLEAN_FLAGS = new Set([
  "--dangerously-skip-permissions",
  "--allow-dangerously-skip-permissions",
]);
const CLAUDE_PERMISSION_MODES: Record<string, string> = {
  read_only: "plan",
  ask_always: "default",
  full_auto_sandbox: "bypassPermissions",
};
const CLAUDE_OAUTH_INSTRUCTIONS =
  "Run `claude auth login --claudeai` (or `claude setup-token`) to authenticate.";

export const CLAUDE_NATIVE_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: false,
  sessionResume: true,
  sessionFork: true,
  gitWorktree: true,
  interactivePermissions: true,
  structuredDiffs: true,
  mcpInjection: false,
  httpPushHooks: true,
  pushWebhooks: true,
  costTelemetry: "exact",
  resumableWatchCursor: false,
  modes: [
    "plan",
    "default",
    "acceptEdits",
    "auto",
    "dontAsk",
    "bypassPermissions",
  ],
};

export interface ClaudeNativeDriverOptions {
  binary?: string;
  binaryArgs?: readonly string[];
  initTimeoutMs?: number;
  interruptWaitMs?: number;
  probeTimeoutMs?: number;
}

export function buildClaudeChildEnv(
  ctx: Pick<DriverConnectionContext, "authMode" | "commandConfig" | "secrets">,
  callbacks?: DriverStartInput["callbacks"],
  sourceEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const allowlist = [
    ...CLAUDE_EXTRA_SAFE_ENV_KEYS,
    ...(ctx.authMode !== "consumer_oauth" ? ["ANTHROPIC_API_KEY"] : []),
    ...(ctx.commandConfig?.envAllowlist ?? []),
  ];
  const extras: Record<string, string | undefined> = {};
  if (ctx.authMode === "api_key" && ctx.secrets?.outboundToken) {
    extras.ANTHROPIC_API_KEY = ctx.secrets.outboundToken;
  }
  if (callbacks?.claudeHookBaseUrl) {
    extras.SUPABOTS_HOOK_TOKEN = callbacks.ephemeralToken;
    extras.SUPABOTS_RUN_ASSERTION = callbacks.runAssertion;
    extras.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP = String(
      CLAUDE_STOP_HOOK_MAX_ACTIVE,
    );
  }
  return buildSafeChildEnv(allowlist, extras, ctx.authMode, sourceEnv);
}

/**
 * Strips permission-escalation flags (and `--bare` / `--settings` when forbidden)
 * so runtime permission enforcement can never be bypassed via `commandConfig.args`.
 */
function sanitizeClaudePrefixArgs(
  prefixArgs: readonly string[],
  opts: { forbidBare: boolean; useHooks: boolean },
): string[] {
  const out: string[] = [];
  for (let i = 0; i < prefixArgs.length; i += 1) {
    const arg = prefixArgs[i];
    if (arg === undefined) continue;
    if (opts.forbidBare && arg === "--bare") continue;
    if (CLAUDE_STRIPPED_BOOLEAN_FLAGS.has(arg)) continue;

    if (
      CLAUDE_STRIPPED_VALUE_SET.has(arg) ||
      (opts.useHooks && arg === "--settings")
    ) {
      const next = prefixArgs[i + 1];
      if (next !== undefined && !next.startsWith("-")) i += 1;
      continue;
    }
    if (
      CLAUDE_STRIPPED_VALUE_FLAGS.some((flag) => arg.startsWith(`${flag}=`)) ||
      (opts.useHooks && arg.startsWith("--settings="))
    ) {
      continue;
    }
    out.push(arg);
  }
  return out;
}

export function buildClaudeArgv(
  ctx: DriverConnectionContext,
  input: DriverStartInput,
  options: ClaudeNativeDriverOptions,
): string[] {
  const { command, prefixArgs } = resolveCommandParts(ctx, {
    binary: options.binary,
    binaryArgs: options.binaryArgs,
    fallbackBinary: "claude",
  });
  const useHooks = Boolean(input.callbacks.claudeHookBaseUrl);
  const sanitized = sanitizeClaudePrefixArgs(prefixArgs, {
    forbidBare: useHooks || ctx.authMode === "consumer_oauth",
    useHooks,
  });

  const argv = [command, ...sanitized];
  if (!sanitized.includes("-p") && !sanitized.includes("--print")) {
    argv.push("-p");
  }
  const defaultFlags: Array<readonly string[]> = [
    ["--input-format", "stream-json"],
    ["--output-format", "stream-json"],
    ["--verbose"],
    ["--include-partial-messages"],
  ];
  for (const flag of defaultFlags) {
    if (!sanitized.includes(flag[0] ?? "")) argv.push(...flag);
  }

  // Always emit authoritative permission flags after stripping user-supplied copies.
  argv.push(
    "--permission-prompts",
    "host",
    "--permission-mode",
    CLAUDE_PERMISSION_MODES[input.permissionMode] ?? "acceptEdits",
  );

  if (input.model && !sanitized.includes("--model")) {
    argv.push("--model", input.model);
  }
  if (input.effort && !sanitized.includes("--effort")) {
    argv.push("--effort", input.effort);
  }
  if (
    input.maxBudgetUsd !== undefined &&
    input.maxBudgetUsd > 0 &&
    !sanitized.includes("--max-budget-usd")
  ) {
    argv.push("--max-budget-usd", String(input.maxBudgetUsd));
  }
  if (input.forkFromExternalSessionId) {
    argv.push("--resume", input.forkFromExternalSessionId, "--fork-session");
  } else if (input.externalSessionId) {
    argv.push("--resume", input.externalSessionId);
  }
  if (input.instructions) {
    argv.push("--append-system-prompt", input.instructions);
  }
  if (useHooks) {
    argv.push(
      "--settings",
      JSON.stringify(
        buildClaudeHookSettings(input.callbacks.claudeHookBaseUrl),
      ),
    );
  }
  return argv;
}

export async function probeClaudeNative(
  ctx: DriverConnectionContext,
  options: ClaudeNativeDriverOptions,
): Promise<DriverProbeResult> {
  const { command, prefixArgs } = resolveCommandParts(ctx, {
    binary: options.binary,
    binaryArgs: options.binaryArgs,
    fallbackBinary: "claude",
  });
  const env = buildClaudeChildEnv(ctx);
  const timeoutMs = options.probeTimeoutMs ?? 5_000;
  const fail = (
    status: DriverProbeResult["status"],
    extra: Partial<DriverProbeResult>,
  ): DriverProbeResult => ({
    ok: false,
    status,
    capabilities: CLAUDE_NATIVE_CAPABILITIES,
    ...extra,
  });

  let versionOut: Awaited<ReturnType<typeof runQuickCommand>>;
  try {
    versionOut = await runQuickCommand(
      [command, ...prefixArgs, "--version"],
      env,
      timeoutMs,
    );
  } catch (err) {
    return fail("offline", { error: errorMessage(err) });
  }
  if (versionOut.timedOut) {
    return fail("offline", { error: `Command timed out after ${timeoutMs}ms` });
  }
  if (versionOut.exitCode !== 0) {
    return fail("error", {
      binaryPath: command,
      error:
        versionOut.stderr ||
        versionOut.stdout ||
        `claude --version exited with code ${versionOut.exitCode}`,
    });
  }

  const version = versionOut.stdout.split("\n")[0]?.trim() || undefined;
  const needsAuth = (authInstructions: string) =>
    fail("needs_auth", { version, binaryPath: command, authInstructions });

  if (ctx.authMode === "api_key" && !env.ANTHROPIC_API_KEY) {
    return needsAuth(
      "Provide ANTHROPIC_API_KEY to authenticate Claude Code in api_key mode.",
    );
  }
  if (ctx.authMode === "consumer_oauth") {
    try {
      const authCheck = await runQuickCommand(
        [command, ...prefixArgs, "auth", "status", "--json"],
        env,
        timeoutMs,
      );
      if (
        authCheck.timedOut ||
        authCheck.exitCode !== 0 ||
        parseJsonObject(authCheck.stdout)?.loggedIn === false
      ) {
        return needsAuth(CLAUDE_OAUTH_INSTRUCTIONS);
      }
    } catch {
      return needsAuth(CLAUDE_OAUTH_INSTRUCTIONS);
    }
  }

  return {
    ok: true,
    status: "online",
    version,
    binaryPath: command,
    capabilities: CLAUDE_NATIVE_CAPABILITIES,
  };
}
