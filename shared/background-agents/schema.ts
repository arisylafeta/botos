import { z } from "zod";

/**
 * Canonical 11-value Background Agent driver enum shared across SQL CHECK constraints,
 * TypeScript runtime/drivers, and 1-file OSS registry manifests.
 */
export const BACKGROUND_AGENT_DRIVERS = [
  "acp_stdio",
  "desktop_acp",
  "acp_remote",
  "a2a_http",
  "http_async",
  "cli_jsonl",
  "hermes_gateway",
  "openclaw_gateway",
  "codex_app_server",
  "claude_native",
  "pi_rpc",
] as const;

export const BackgroundAgentDriverSchema = z.enum(BACKGROUND_AGENT_DRIVERS);
export type BackgroundAgentDriverId = z.infer<
  typeof BackgroundAgentDriverSchema
>;
/** Canonical Background Agent driver identifier. */
export type BackgroundAgentDriver = BackgroundAgentDriverId;

export const EXECUTION_LOCALITIES = [
  "local_host",
  "desktop_bridge",
  "sandbox",
  "remote_http",
] as const;

export const ExecutionLocalitySchema = z.enum(EXECUTION_LOCALITIES);
export type ExecutionLocality = z.infer<typeof ExecutionLocalitySchema>;

/**
 * Authoritative driver <-> execution locality compatibility matrix shared across
 * API route guards, store persistence, pre-save probe, and runtime.
 *
 * - `cli_jsonl`, `codex_app_server`, `claude_native`, and `pi_rpc` ALWAYS spawn local host
 *   subprocesses directly and are strictly restricted to `local_host`.
 * - `acp_stdio` supports local host stdio, Desktop outbox bridge, and container sandbox exec.
 * - `desktop_acp` supports Desktop outbox bridge and sandbox.
 * - Remote-only protocol drivers (`acp_remote`, `a2a_http`, `hermes_gateway`,
 *   `openclaw_gateway`, `http_async`) are strictly restricted to `remote_http`.
 */
export const ALLOWED_LOCALITIES_BY_DRIVER: Readonly<
  Record<BackgroundAgentDriverId, readonly ExecutionLocality[]>
> = {
  acp_stdio: ["local_host", "desktop_bridge", "sandbox"],
  desktop_acp: ["desktop_bridge", "sandbox"],
  acp_remote: ["remote_http"],
  a2a_http: ["remote_http"],
  http_async: ["remote_http"],
  cli_jsonl: ["local_host"],
  hermes_gateway: ["remote_http"],
  openclaw_gateway: ["remote_http"],
  codex_app_server: ["local_host"],
  claude_native: ["local_host"],
  pi_rpc: ["local_host"],
};

export const LOCAL_HOST_SUBPROCESS_DRIVERS: readonly BackgroundAgentDriverId[] =
  ["acp_stdio", "cli_jsonl", "codex_app_server", "claude_native", "pi_rpc"];

export const LOCAL_ONLY_HOST_DRIVERS: readonly BackgroundAgentDriverId[] = [
  "cli_jsonl",
  "codex_app_server",
  "claude_native",
  "pi_rpc",
];

export function isDriverLocalityCompatible(
  driver: BackgroundAgentDriverId,
  locality: ExecutionLocality,
): boolean {
  return ALLOWED_LOCALITIES_BY_DRIVER[driver].includes(locality);
}

export function driverRunsHostSubprocess(
  driver: BackgroundAgentDriverId,
  locality: ExecutionLocality,
): boolean {
  return locality === "local_host" || LOCAL_ONLY_HOST_DRIVERS.includes(driver);
}

export const MANIFEST_LOCALITIES = [...EXECUTION_LOCALITIES, "hybrid"] as const;
export const ManifestLocalitySchema = z.enum(MANIFEST_LOCALITIES);
export type ManifestLocality = z.infer<typeof ManifestLocalitySchema>;

export const AUTH_MODES = [
  "consumer_oauth",
  "api_key",
  "enterprise_cloud",
  "service_token",
  "none",
] as const;

export const AuthModeSchema = z.enum(AUTH_MODES);
export type AuthMode = z.infer<typeof AuthModeSchema>;

export const BACKGROUND_AGENT_STATUSES = [
  "online",
  "busy",
  "needs_auth",
  "pending_pairing",
  "offline",
  "paused",
  "error",
] as const;

export const BackgroundAgentStatusSchema = z.enum(BACKGROUND_AGENT_STATUSES);
export type BackgroundAgentStatus = z.infer<typeof BackgroundAgentStatusSchema>;

export const SESSION_STATUSES = [
  "active",
  "running",
  "waiting_permission",
  "waiting_bot",
  "waiting_human",
  "completed",
  "failed",
  "cancelled",
] as const;

export const SessionStatusSchema = z.enum(SESSION_STATUSES);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const OPEN_SESSION_STATUSES = [
  "active",
  "running",
  "waiting_permission",
  "waiting_bot",
  "waiting_human",
] as const;

/**
 * Canonical 10-state run lifecycle shared verbatim by TypeScript and SQL `bg_runs_status_check`.
 * Includes all 5 active (non-terminal) states plus all 5 terminal outcomes.
 */
export const RUN_STATUSES = [
  "queued",
  "dispatching",
  "running",
  "waiting_input",
  "waiting_permission",
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "budget_exceeded",
] as const;

export const RunStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const ACTIVE_RUN_STATUSES = [
  "queued",
  "dispatching",
  "running",
  "waiting_input",
  "waiting_permission",
] as const;
export type ActiveRunStatus = (typeof ACTIVE_RUN_STATUSES)[number];

export const CALLBACK_MODES = [
  "wake_bot",
  "notify_only",
  "action_card_only",
] as const;

export const CallbackModeSchema = z.enum(CALLBACK_MODES);
export type CallbackMode = z.infer<typeof CallbackModeSchema>;

export const PERMISSION_MODES = [
  "worktree_auto",
  "ask_always",
  "read_only",
  "full_auto_sandbox",
] as const;

export const PermissionModeSchema = z.enum(PERMISSION_MODES);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

export const WORKTREE_STATES = [
  "none",
  "active",
  "retained_for_review",
  "cleaned",
] as const;

export const WorktreeStateSchema = z.enum(WORKTREE_STATES);
export type WorktreeState = z.infer<typeof WorktreeStateSchema>;

export const MESSAGE_DIRECTIONS = [
  "bot_to_agent",
  "agent_to_bot",
  "human_to_agent",
  "system",
] as const;

export const MessageDirectionSchema = z.enum(MESSAGE_DIRECTIONS);
export type MessageDirection = z.infer<typeof MessageDirectionSchema>;

export const MESSAGE_KINDS = [
  "dispatch",
  "steer",
  "reply",
  "progress",
  "permission_request",
  "permission_decision",
  "question",
  "decision_needed",
  "artifact",
  "completed",
  "failed",
  "cancelled",
  "usage_snapshot",
  "proactive_notify",
] as const;

export const MessageKindSchema = z.enum(MESSAGE_KINDS);
export type MessageKind = z.infer<typeof MessageKindSchema>;

export const HOST_COMMAND_KINDS = [
  "detect",
  "probe",
  "start_run",
  "steer",
  "permission_reply",
  "input_reply",
  "cancel",
  "worktree_diff",
  "worktree_cleanup",
] as const;

export const HostCommandKindSchema = z.enum(HOST_COMMAND_KINDS);
export type HostCommandKind = z.infer<typeof HostCommandKindSchema>;

export const HOST_COMMAND_STATUSES = [
  "pending",
  "leased",
  "acked",
  "failed",
  "expired",
] as const;

export const HostCommandStatusSchema = z.enum(HOST_COMMAND_STATUSES);
export type HostCommandStatus = z.infer<typeof HostCommandStatusSchema>;

/** Lowercase kebab-case slug shared across SQL CHECK and registry IDs. */
export const BACKGROUND_AGENT_SLUG_REGEX = /^[a-z0-9-]+$/;
export const BackgroundAgentSlugSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    BACKGROUND_AGENT_SLUG_REGEX,
    "Slug must contain only lowercase letters, digits, and hyphens.",
  );

/** Strict Hermes profile segment for `/p/<profile>` URL routing (blocks path traversal). */
export const HERMES_PROFILE_REGEX = /^[a-zA-Z0-9._-]{1,64}$/;
export const HermesProfileSchema = z
  .string()
  .regex(
    HERMES_PROFILE_REGEX,
    "Profile must be 1-64 characters of letters, digits, dots, underscores, or hyphens.",
  )
  .refine(
    (profile) => profile !== "." && profile !== "..",
    'Profile cannot be "." or "..".',
  );

/**
 * Server-secret environment variables that MUST NEVER leak into any local or sandbox
 * background-agent subprocess, even if explicitly requested in `envAllowlist` or `extras`.
 * Enforced in schema validation, runtime env-guard, and CI registry tests.
 */
export const BANNED_SUBPROCESS_ENV_VARS = [
  // Database & cache credentials
  "DATABASE_URL",
  "DIRECT_DATABASE_URL",
  "POSTGRES_URL",
  "POSTGRES_PASSWORD",
  "PGPASSWORD",
  "REDIS_URL",
  // Auth, session, signing & encryption keys
  "KEY_ENCRYPTION_KEY",
  "ENCRYPTION_KEY",
  "CREDENTIAL_ENCRYPTION_KEY",
  "CREDENTIALS_MASTER_KEY",
  "MASTER_KEY",
  "VAULT_KEY",
  "VAULT_TOKEN",
  "VAULT_MASTER_KEY",
  "BETTER_AUTH_SECRET",
  "AUTH_SECRET",
  "JWT_SECRET",
  "SESSION_SECRET",
  "COOKIE_SECRET",
  "WEBHOOK_SIGNING_SECRET",
  "CALLBACK_SIGNING_SECRET",
  "WEB_BOT_AUTH_KEY",
  // Internal platform & runtime tokens
  "AGENT_TOOL_TOKEN",
  "MANAGED_AGENT_TOKEN",
  "DESKTOP_HOST_TOKEN",
  "INTERNAL_SERVICE_TOKEN",
  "INTERNAL_API_SECRET",
  "WORKER_SHARED_SECRET",
  "COMPUTER_TOKEN",
  "SUPERVISOR_TOKEN",
  "SCIM_BEARER_TOKEN",
  "SCIM_BEARER_TOKEN_NEXT",
  "OPENTAG_SHARED_SECRET",
  // SupaBots platform secrets
  "SUPABOTS_SECRET",
  "SUPABOTS_MASTER_KEY",
  "SUPABOTS_AUTH_SECRET",
  "SUPABOTS_ENCRYPTION_KEY",
  "SUPABOTS_INTERNAL_SECRET",
  "SUPABOTS_DATABASE_URL",
  "SUPABOTS_DESKTOP_HOST_TOKEN",
  // Broker, intelligence, cloud & third-party server secrets
  "INTELLIGENCE_API_KEY",
  "CPK_INTELLIGENCE_API_KEY",
  "INTELLIGENCE_SERVICE_TOKEN",
  "COPILOTKIT_LICENSE_TOKEN",
  "COMPOSIO_API_KEY",
  "ARCADE_API_KEY",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "R2_SECRET_ACCESS_KEY",
  "GCP_SERVICE_ACCOUNT_KEY",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "MICROSOFT_OAUTH_CLIENT_SECRET",
  "OKTA_OAUTH_CLIENT_SECRET",
  "GITHUB_APP_CLIENT_SECRET",
  "SLACK_BOT_TOKEN",
  "SLACK_SIGNING_SECRET",
  "STRIPE_SECRET_KEY",
  "LANGFUSE_SECRET_KEY",
  "TWILIO_AUTH_TOKEN",
  "EXPO_ACCESS_TOKEN",
] as const;

/**
 * Environment variable prefixes reserved for server infrastructure & secrets.
 * Matched case-insensitively after trimming; ephemeral run-scoped callback variables
 * listed in `SUBPROCESS_RUNTIME_CALLBACK_ENV_VARS` are explicitly excluded.
 */
export const BANNED_SUBPROCESS_ENV_PREFIXES = [
  "SUPABOTS_",
  "POSTGRES_",
  "PG",
  "DB_",
  "REDIS_",
  "VAULT_",
  "KEY_ENCRYPTION_",
  "BETTER_AUTH_",
  "COMPOSIO_",
  "ARCADE_",
  "STRIPE_",
  "GITHUB_APP_",
  "SENTRY_",
  "LANGFUSE_",
  "SLACK_SIGNING_",
  "TELEGRAM_BOT_",
] as const;

/**
 * Environment variable suffixes reserved for secrets, credentials, and signing keys.
 * Matched case-insensitively across all namespaces.
 */
export const BANNED_SUBPROCESS_ENV_SUFFIXES = [
  "_SECRET",
  "_PASSWORD",
  "_PRIVATE_KEY",
  "_DATABASE_URL",
  "_SIGNING_SECRET",
  "_ENCRYPTION_KEY",
  "_MASTER_KEY",
  "_SECRET_ACCESS_KEY",
] as const;

/**
 * Ephemeral, per-run callback variables injected into local subprocesses by the
 * runtime drivers (never deployment secrets).
 */
export const SUBPROCESS_RUNTIME_CALLBACK_ENV_VARS = [
  "SUPABOTS_CALLBACK_URL",
  "SUPABOTS_CALLBACK_TOKEN",
  "SUPABOTS_HOOK_TOKEN",
  "SUPABOTS_RUN_ASSERTION",
  "SUPABOTS_SESSION_ID",
  "SUPABOTS_RUN_ID",
] as const;

const BANNED_ENV_SET = new Set<string>(
  BANNED_SUBPROCESS_ENV_VARS.map((name) => name.toUpperCase()),
);
const RUNTIME_CALLBACK_ENV_SET = new Set<string>(
  SUBPROCESS_RUNTIME_CALLBACK_ENV_VARS.map((name) => name.toUpperCase()),
);

/**
 * Case-insensitive check determining whether an environment variable name is a banned
 * server secret that must never be exposed to a background-agent subprocess.
 */
export function isBannedSubprocessEnvVar(name: string): boolean {
  const upper = name.trim().toUpperCase();
  if (!upper) return true;
  if (RUNTIME_CALLBACK_ENV_SET.has(upper)) return false;
  if (BANNED_ENV_SET.has(upper)) return true;
  if (upper.includes("_INTERNAL_")) return true;
  for (const prefix of BANNED_SUBPROCESS_ENV_PREFIXES) {
    if (upper.startsWith(prefix)) return true;
  }
  for (const suffix of BANNED_SUBPROCESS_ENV_SUFFIXES) {
    if (upper.endsWith(suffix)) return true;
  }
  return false;
}

/**
 * Official ACP Registry `distribution` contract (`npx` / `uvx` / `binary`).
 * 100% compatible with `https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`.
 */
export const AcpPackageDistributionSchema = z.object({
  package: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
});
export type AcpPackageDistribution = z.infer<
  typeof AcpPackageDistributionSchema
>;

export const AcpBinaryTargetSchema = z.object({
  archive: z.string().url(),
  cmd: z.string().min(1),
  args: z.array(z.string()).optional(),
  sha256: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/, "sha256 must be a 64-character hex digest.")
    .optional(),
  env: z.record(z.string(), z.string()).optional(),
});
export type AcpBinaryTarget = z.infer<typeof AcpBinaryTargetSchema>;

export const AcpDistributionSchema = z
  .object({
    npx: AcpPackageDistributionSchema.optional(),
    uvx: AcpPackageDistributionSchema.optional(),
    binary: z.record(z.string(), AcpBinaryTargetSchema).optional(),
  })
  .refine(
    (dist) =>
      dist.npx !== undefined ||
      dist.uvx !== undefined ||
      (dist.binary !== undefined && Object.keys(dist.binary).length > 0),
    {
      message:
        "distribution must define at least one of npx, uvx, or binary targets.",
    },
  );
export type AcpDistribution = z.infer<typeof AcpDistributionSchema>;

export const DriverModelOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  efforts: z.array(z.string().min(1)).optional(),
});

export const DriverCapabilitiesSchema = z.object({
  streaming: z.boolean(),
  nativeMidTurnSteer: z.boolean(),
  sessionResume: z.boolean(),
  sessionFork: z.boolean(),
  gitWorktree: z.boolean(),
  interactivePermissions: z.boolean(),
  structuredDiffs: z.boolean(),
  mcpInjection: z.boolean(),
  httpPushHooks: z.boolean(),
  pushWebhooks: z.boolean(),
  costTelemetry: z.enum(["exact", "tokens_only", "none"]),
  resumableWatchCursor: z.boolean(),
  modes: z.array(z.string().min(1)).optional(),
  models: z.array(DriverModelOptionSchema).optional(),
});
export type DriverCapabilities = z.infer<typeof DriverCapabilitiesSchema>;

export const LocalAuthCheckSchema = z.object({
  commandArgs: z.array(z.string()).optional(),
  okExitCodes: z.array(z.number().int()).optional(),
  okStdoutRegex: z.string().optional(),
  notLoggedInRegex: z.string().optional(),
  jsonLoggedInKeys: z.array(z.string().min(1)).optional(),
  envVarsAny: z.array(z.string().min(1)).optional(),
  configFilesAny: z.array(z.string().min(1)).optional(),
  loginHint: z.string().min(1),
});

export const LocalInstallHintsSchema = z.object({
  brew: z.string().min(1).optional(),
  npm: z.string().min(1).optional(),
  uvx: z.string().min(1).optional(),
  curl: z.string().min(1).optional(),
  docsUrl: z.string().url().optional(),
});

export const LocalJsonlConfigSchema = z.object({
  textPath: z.string().min(1).optional(),
  thoughtPath: z.string().min(1).optional(),
  toolNamePath: z.string().min(1).optional(),
  toolCallIdPath: z.string().min(1).optional(),
  toolInputPath: z.string().min(1).optional(),
  toolOutputPath: z.string().min(1).optional(),
  sessionIdPath: z.string().min(1).optional(),
  costPath: z.string().min(1).optional(),
  costUsdPath: z.string().min(1).optional(),
  errorPath: z.string().min(1).optional(),
  doneCondition: z
    .object({
      path: z.string().min(1),
      equals: z.union([z.string(), z.boolean()]),
    })
    .optional(),
});

export const LocalManifestConfigSchema = z.object({
  detect: z.object({
    binaries: z.array(z.string().min(1)).min(1),
    fallbackPaths: z.array(z.string().min(1)).optional(),
    versionArgs: z.array(z.string()),
    versionRegex: z.string().optional(),
    authCheck: LocalAuthCheckSchema.optional(),
    installHints: LocalInstallHintsSchema.optional(),
  }),
  spawn: z.object({
    command: z.string().min(1),
    args: z.array(z.string()),
    cancelSignal: z.enum(["acp_cancel", "SIGINT", "SIGTERM"]).optional(),
    envAllowlist: z.array(z.string().min(1)).superRefine((vars, ctx) => {
      for (let i = 0; i < vars.length; i += 1) {
        const envVar = vars[i];
        if (envVar && isBannedSubprocessEnvVar(envVar)) {
          ctx.addIssue({
            code: "custom",
            path: [i],
            message: `Environment variable "${envVar}" is a banned server secret and cannot appear in envAllowlist.`,
          });
        }
      }
    }),
    jsonl: LocalJsonlConfigSchema.optional(),
  }),
  worktree: z
    .object({
      supported: z.boolean(),
      defaultEnabled: z.boolean().optional(),
    })
    .optional(),
});

export const RemoteHttpEndpointSpecSchema = z.object({
  health: z
    .object({
      method: z.enum(["GET", "POST"]),
      path: z.string().min(1),
    })
    .optional(),
  createRun: z.object({
    method: z.enum(["POST", "PUT", "PATCH"]),
    path: z.string().min(1),
    bodyTemplate: z.record(z.string(), z.unknown()).optional(),
    runIdPath: z.string().min(1),
    sessionIdPath: z.string().min(1).optional(),
  }),
  getRun: z.object({
    method: z.enum(["GET", "POST"]),
    path: z.string().min(1),
    statusPath: z.string().min(1),
    statusMap: z.record(z.string(), z.string()),
    summaryPath: z.string().min(1).optional(),
    outputPath: z.string().min(1).optional(),
    prUrlPath: z.string().min(1).optional(),
    errorPath: z.string().min(1).optional(),
  }),
  streamEvents: z
    .object({
      path: z.string().min(1),
      format: z.enum(["sse", "ndjson"]).optional(),
    })
    .optional(),
  steerRun: z
    .object({
      method: z.enum(["POST", "PUT", "PATCH"]),
      path: z.string().min(1),
      bodyTemplate: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  respondInput: z
    .object({
      method: z.enum(["POST", "PUT", "PATCH"]),
      path: z.string().min(1),
      bodyTemplate: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  resolvePermission: z
    .object({
      method: z.enum(["POST", "PUT", "PATCH"]),
      path: z.string().min(1),
      bodyTemplate: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  cancelRun: z
    .object({
      method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
      path: z.string().min(1),
    })
    .optional(),
});

export const RemoteManifestConfigSchema = z.object({
  defaultBaseUrl: z.string().min(1).nullable(),
  auth: z.object({
    type: z.enum([
      "none",
      "bearer",
      "api_key_header",
      "ed25519_pairing",
      "oauth2",
      "standard_webhook",
    ]),
    headerName: z.string().min(1).optional(),
    prefix: z.string().optional(),
    docsUrl: z.string().url().optional(),
  }),
  callbackSnippetTemplate: z
    .object({
      language: z.enum(["yaml", "json", "bash"]),
      title: z.string().min(1),
      template: z.string().min(1),
    })
    .optional(),
  endpoints: RemoteHttpEndpointSpecSchema.optional(),
});

export const ManifestConfigFieldSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  type: z.enum(["text", "secret", "url", "select", "boolean", "directory"]),
  required: z.boolean().optional(),
  default: z.union([z.string(), z.boolean()]).optional(),
  placeholder: z.string().optional(),
  options: z
    .array(z.object({ value: z.string(), label: z.string().min(1) }))
    .optional(),
  advanced: z.boolean().optional(),
});
export type ManifestConfigField = z.infer<typeof ManifestConfigFieldSchema>;

export const TosPolicySchema = z.object({
  allowConsumerOAuthInTeam: z.boolean(),
  notice: z.string().min(1).optional(),
});

export const BackgroundAgentManifestSchema = z
  .object({
    $schema: z.string().optional(),
    schemaVersion: z.literal(1),
    id: BackgroundAgentSlugSchema,
    name: z.string().min(1).max(80),
    version: z.string().min(1).max(40),
    description: z.string().min(1).max(400),
    maintainer: z.enum(["first-party", "partnership", "community"]),
    category: z.enum(["coding", "research", "ops", "browser", "general"]),
    locality: ManifestLocalitySchema,
    driver: BackgroundAgentDriverSchema,
    nativeUpgradeDriver: BackgroundAgentDriverSchema.optional(),
    mark: z.string().min(1).nullable(),
    website: z.string().url().optional(),
    repository: z.string().url().optional(),
    license: z.string().min(1).optional(),
    authors: z.array(z.string().min(1)).optional(),
    supportedAuthModes: z.array(AuthModeSchema).min(1),
    tosPolicy: TosPolicySchema,
    /** Convenience alias for callers inspecting `tosNotice`; mirrored from `tosPolicy.notice`. */
    tosNotice: z.string().min(1).optional(),
    distribution: AcpDistributionSchema.optional(),
    local: LocalManifestConfigSchema.optional(),
    remote: RemoteManifestConfigSchema.optional(),
    configFields: z.array(ManifestConfigFieldSchema),
    capabilities: DriverCapabilitiesSchema,
  })
  .superRefine((manifest, ctx) => {
    const allowsConsumer =
      manifest.supportedAuthModes.includes("consumer_oauth");
    if (allowsConsumer) {
      if (manifest.tosPolicy.allowConsumerOAuthInTeam) {
        ctx.addIssue({
          code: "custom",
          path: ["tosPolicy", "allowConsumerOAuthInTeam"],
          message:
            "Consumer OAuth cannot be allowed in team/shared deployments.",
        });
      }
      const notice = manifest.tosPolicy.notice ?? manifest.tosNotice;
      if (!notice?.trim()) {
        ctx.addIssue({
          code: "custom",
          path: ["tosPolicy", "notice"],
          message:
            "Manifests supporting consumer_oauth must declare a non-empty tosPolicy.notice.",
        });
      }
    }

    if (manifest.locality === "remote_http" && manifest.remote === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["remote"],
        message:
          'Manifests with locality "remote_http" must define remote config.',
      });
    }

    if (
      (manifest.locality === "local_host" ||
        manifest.locality === "desktop_bridge") &&
      manifest.local === undefined &&
      manifest.distribution === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["local"],
        message:
          "Local manifests must define local spawn/detect config or an ACP distribution.",
      });
    }
  });

export type BackgroundAgentManifest = z.infer<
  typeof BackgroundAgentManifestSchema
>;

/**
 * Persisted JSONB shape for `background_agents.command_config` (ZERO secrets).
 */
export const BackgroundAgentCommandConfigSchema = z.object({
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  allowedWorkspaces: z.array(z.string().min(1)).optional(),
  defaultWorkspace: z.string().min(1).optional(),
  worktreeEnabled: z.boolean().optional(),
  acpAdapterPackage: z.string().min(1).max(256).optional(),
  manifestId: BackgroundAgentSlugSchema.optional(),
  sandboxContainerId: z.string().min(1).max(128).optional(),
  promptMode: z
    .enum(["arg-flag", "positional", "stdin", "template"])
    .optional(),
  promptFlag: z.string().min(1).max(64).optional(),
  resumeArgs: z.array(z.string()).optional(),
  cancelSignal: z.enum(["acp_cancel", "SIGINT", "SIGTERM"]).optional(),
  versionArgs: z.array(z.string()).optional(),
  jsonl: LocalJsonlConfigSchema.optional(),
  envAllowlist: z
    .array(z.string().min(1))
    .superRefine((vars, ctx) => {
      for (let i = 0; i < vars.length; i += 1) {
        const envVar = vars[i];
        if (envVar && isBannedSubprocessEnvVar(envVar)) {
          ctx.addIssue({
            code: "custom",
            path: [i],
            message: `Banned server secret "${envVar}" cannot appear in command_config.envAllowlist.`,
          });
        }
      }
    })
    .optional(),
});
export type BackgroundAgentCommandConfig = z.infer<
  typeof BackgroundAgentCommandConfigSchema
>;

const HTTP_HEADER_NAME_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/;
const HttpHeaderNameSchema = z
  .string()
  .regex(
    HTTP_HEADER_NAME_REGEX,
    "Header name must be a valid HTTP token without whitespace or control characters.",
  );
const HttpHeaderValueSchema = z
  .string()
  .max(4096)
  .refine(
    (value) => !/[\r\n\0]/.test(value),
    "Header value must not contain CR, LF, or NUL control characters.",
  );

/**
 * Persisted JSONB shape for `background_agents.remote_config` (ZERO secrets).
 */
export const BackgroundAgentRemoteConfigSchema = z.object({
  profile: HermesProfileSchema.optional(),
  agentId: z.string().min(1).max(128).optional(),
  sessionKeyPrefix: z.string().min(1).max(64).optional(),
  transportMode: z
    .enum([
      "ws",
      "http_responses",
      "hooks_agent",
      "sse",
      "streamable_http",
      "a2a",
    ])
    .optional(),
  modelOverride: z.string().min(1).max(128).optional(),
  permissionMode: PermissionModeSchema.optional(),
  a2aVersion: z.enum(["1.0", "0.3", "auto"]).optional(),
  allowTokenOnlyPush: z.boolean().optional(),
  httpFallbackOnly: z.boolean().optional(),
  customHeaders: z
    .record(HttpHeaderNameSchema, HttpHeaderValueSchema)
    .refine(
      (headers) => Object.keys(headers).length <= 32,
      "customHeaders may contain at most 32 entries.",
    )
    .optional(),
  pollIntervalMs: z.number().int().min(250).max(300_000).optional(),
  authHeaderName: HttpHeaderNameSchema.optional(),
  authPrefix: z.string().max(64).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  endpoints: RemoteHttpEndpointSpecSchema.optional(),
});
export type BackgroundAgentRemoteConfig = z.infer<
  typeof BackgroundAgentRemoteConfigSchema
>;

/**
 * Persisted JSONB shape for `background_agents.limits_config`.
 */
export const BackgroundAgentLimitsConfigSchema = z.object({
  maxConcurrentRuns: z.number().int().min(1).max(100).default(4),
  defaultTimeoutSec: z.number().int().min(30).max(86_400).default(3600),
  maxRunCostUsd: z.number().positive().max(1_000).default(10),
  maxDailyCostUsd: z.number().positive().max(10_000).default(50),
  maxWakeupsPerSession: z.number().int().min(1).max(100).default(10),
  maxCallbacksPerMinute: z.number().int().min(1).max(600).default(30),
  maxDepth: z.number().int().min(1).max(10).default(3),
  botGrantPolicies: z
    .record(z.string().min(1), z.enum(["auto", "ask"]))
    .optional(),
});
export type BackgroundAgentLimitsConfig = z.infer<
  typeof BackgroundAgentLimitsConfigSchema
>;

export const DEFAULT_BACKGROUND_AGENT_LIMITS: BackgroundAgentLimitsConfig =
  BackgroundAgentLimitsConfigSchema.parse({});

/**
 * Minimal upstream ACP Registry entry schema (from `cdn.agentclientprotocol.com/registry/v1/latest/registry.json`).
 * Allows direct zero-translation import into a validated `BackgroundAgentManifest`.
 */
export const UpstreamAcpRegistryEntrySchema = z.object({
  id: BackgroundAgentSlugSchema,
  name: z.string().min(1).max(80),
  version: z.string().min(1).max(40),
  description: z.string().min(1).max(400),
  repository: z.string().url().optional(),
  website: z.string().url().optional(),
  license: z.string().min(1).optional(),
  authors: z.array(z.string().min(1)).optional(),
  icon: z.string().optional(),
  distribution: AcpDistributionSchema,
});
export type UpstreamAcpRegistryEntry = z.infer<
  typeof UpstreamAcpRegistryEntrySchema
>;

/**
 * Accepts either a full SupaBots `BackgroundAgentManifest` or a raw upstream ACP Registry
 * entry and returns a strictly validated `BackgroundAgentManifest`.
 */
export function parseOrAdaptBackgroundAgentManifest(
  raw: unknown,
):
  | { ok: true; manifest: BackgroundAgentManifest; adaptedFromAcp: boolean }
  | { ok: false; error: string } {
  const full = BackgroundAgentManifestSchema.safeParse(raw);
  if (full.success) {
    return { ok: true, manifest: full.data, adaptedFromAcp: false };
  }

  const upstream = UpstreamAcpRegistryEntrySchema.safeParse(raw);
  if (!upstream.success) {
    const firstIssue = full.error.issues[0];
    const path = firstIssue?.path.join(".") || "manifest";
    return {
      ok: false,
      error: `${path}: ${firstIssue?.message ?? "Invalid Background Agent manifest."}`,
    };
  }

  const entry = upstream.data;
  const adapted: BackgroundAgentManifest = {
    schemaVersion: 1,
    id: entry.id,
    name: entry.name,
    version: entry.version,
    description: entry.description,
    maintainer: "community",
    category: "coding",
    locality: "local_host",
    driver: "acp_stdio",
    mark: null,
    ...(entry.website ? { website: entry.website } : {}),
    ...(entry.repository ? { repository: entry.repository } : {}),
    ...(entry.license ? { license: entry.license } : {}),
    ...(entry.authors ? { authors: entry.authors } : {}),
    supportedAuthModes: ["api_key", "none"],
    tosPolicy: { allowConsumerOAuthInTeam: false },
    distribution: entry.distribution,
    configFields: [],
    capabilities: {
      streaming: true,
      nativeMidTurnSteer: false,
      sessionResume: true,
      sessionFork: false,
      gitWorktree: true,
      interactivePermissions: true,
      structuredDiffs: true,
      mcpInjection: true,
      httpPushHooks: false,
      pushWebhooks: false,
      costTelemetry: "none",
      resumableWatchCursor: false,
    },
  };

  const validated = BackgroundAgentManifestSchema.safeParse(adapted);
  if (!validated.success) {
    const firstIssue = validated.error.issues[0];
    return {
      ok: false,
      error: `${firstIssue?.path.join(".") || "manifest"}: ${firstIssue?.message ?? "Invalid adapted ACP manifest."}`,
    };
  }
  return { ok: true, manifest: validated.data, adaptedFromAcp: true };
}

/**
 * Generates the deterministic JSON Schema (Draft 2020-12) for 1-file Background Agent
 * manifests (`shared/background-agents/agent.schema.json`).
 */
export function getBackgroundAgentManifestJsonSchema(): Record<
  string,
  unknown
> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(
    BackgroundAgentManifestSchema,
    {
      target: "draft-2020-12",
      unrepresentable: "any",
    },
  ) as Record<string, unknown>;
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://supabots.dev/schemas/background-agent/v1.json",
    title: "SupaBots Background Agent Manifest v1",
    description:
      "Schema for 1-file Background Agent manifests under shared/background-agents/registry/<id>/agent.json.",
    ...rest,
  };
}
