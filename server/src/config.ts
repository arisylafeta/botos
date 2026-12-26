/**
 * Boot configuration core (`<= 200 LOC`).
 *
 * Composes modular slices from `server/src/boot/config-*.ts` and enforces the
 * Loopback-Dev vs. Network/Prod Iron Wall (`server/src/boot/loopback-dev.ts`).
 *
 * NOTE: `guardrail:allow-legacy-env-guard-start/end` MUST remain in this file
 * (`tests/botos-guardrails.test.ts`).
 */
import { organizationAuthority } from "./auth/organization";
import {
  authConfig,
  browserOrigins,
  githubAppConfig,
  namesNoDirectory,
  oauthClient,
  singleUserAccess,
  singleUserAllowed,
} from "./boot/config-auth";
import {
  accessibilityEnabled,
  agentStallTimeoutMs,
  auditRetentionDays,
  botosModel,
  brokerProvider,
  commaSeparated,
  durationMs,
  generativeUiEnabled,
  handoffCaps,
  keyEncryptionKey,
  optional,
  publicUrlSetting,
  recorderExtraExtensionIds,
  required,
  selfHostBannerEnabled,
  serverPort,
  switchedOn,
} from "./boot/config-env";
import {
  agentEndpointAllowedHosts,
  browserConfig,
  computerConfig,
  personalEditionRequirements,
  runtimeCapabilities,
  thisMachineHost,
} from "./boot/config-infra";
import {
  type AuthConfig,
  type AuthProviderId,
  type ComputerConfig,
  configuredAuthProviders,
  type DeploymentConfig,
  type DockerComputerConfig,
  type Environment,
  type GithubAppConfig,
  type HandoffCaps,
  type IntelligenceSettings,
  type LoadConfigOptions,
  type LoopbackDevInfo,
  type MicrosoftAuthConfig,
  type OAuthClient,
  type RuntimeCapabilities,
  type SandboxComputerConfig,
  type SharedComputerConfig,
  type SingleUserAccess,
} from "./boot/config-types";
import { resolveLoopbackOrFailClosed } from "./boot/loopback-dev";
import { transcriptionConfig } from "./dictation/config";
import { parseEdition } from "./edition";
import { voiceConfig } from "./voice/config";
import { webBotAuthFromEnv } from "./web-bot-auth";

export type {
  AuthConfig,
  AuthProviderId,
  ComputerConfig,
  DeploymentConfig,
  DockerComputerConfig,
  GithubAppConfig,
  HandoffCaps,
  IntelligenceSettings,
  LoadConfigOptions,
  LoopbackDevInfo,
  MicrosoftAuthConfig,
  OAuthClient,
  RuntimeCapabilities,
  SandboxComputerConfig,
  SharedComputerConfig,
  SingleUserAccess,
};
export { botosModel, configuredAuthProviders, durationMs, namesNoDirectory };

// guardrail:allow-legacy-env-guard-start
const LEGACY_ENV_RENAMES: ReadonlyArray<
  readonly [legacy: string, replacement: string]
> = [
  ["BOTOS_ALLOWED_EMAILS", "SUPABOTS_ALLOWED_EMAILS"],
  ["OPENBOT_SINGLE_USER", "SUPABOTS_SINGLE_USER"],
  ["OPENBOT_DEV_NO_AUTH", "SUPABOTS_SINGLE_USER"],
  ["OPENBOT_APP_URL", "SUPABOTS_APP_URL"],
  ["OPENBOT_PUBLIC_URL", "SUPABOTS_PUBLIC_URL"],
  ["BOTOS_PUBLIC_URL", "SUPABOTS_PUBLIC_URL"],
  ["BOTOS_PROVIDER", "SUPABOTS_PROVIDER"],
  ["BOTOS_MODEL", "SUPABOTS_MODEL"],
  ["BOTOS_HTTP_PORT", "SUPABOTS_HTTP_PORT"],
  ["BOTOS_VOICE_PROVIDER", "SUPABOTS_VOICE_PROVIDER"],
  ["BOTOS_VOICE_MODEL", "SUPABOTS_VOICE_MODEL"],
  ["BOTOS_VOICE_API_KEY", "SUPABOTS_VOICE_API_KEY"],
  ["OPENBOT_SELF_HOST_BANNER", "SUPABOTS_SELF_HOST_BANNER"],
  ["OPENBOT_PRODUCT_TELEMETRY", "SUPABOTS_PRODUCT_TELEMETRY"],
];
// guardrail:allow-legacy-env-guard-end

function rejectLegacyEnvironmentVariables(environment: Environment): void {
  const unmigrated: string[] = [];
  for (const [legacy, replacement] of LEGACY_ENV_RENAMES) {
    if (
      optional(environment, legacy) !== undefined &&
      optional(environment, replacement) === undefined
    ) {
      unmigrated.push(`${legacy} -> ${replacement}`);
    }
  }
  if (unmigrated.length > 0) {
    throw new Error(
      `[Unmigrated legacy environment variable(s): ${unmigrated.join(", ")}] — Unmigrated legacy environment names are refused to prevent silent fail-open — Fix: rename them to SUPABOTS_* in your .env before starting the server.`,
    );
  }
}

export function loadConfig(
  environment: Environment = process.env,
  options: LoadConfigOptions = {},
): DeploymentConfig {
  rejectLegacyEnvironmentVariables(environment);
  const loopback = resolveLoopbackOrFailClosed(environment, options);
  const isLoopbackDev = loopback.kind === "loopback-dev";

  const google = oauthClient(environment, "GOOGLE");
  const auth = authConfig(environment, google);
  const organizationAuthValue = optional(
    environment,
    "SUPABOTS_ORGANIZATION_AUTH_URL",
  );
  const organizationAuthUrl = organizationAuthValue
    ? organizationAuthority(organizationAuthValue)
    : undefined;
  const githubApp = githubAppConfig(environment);
  const publicUrl = (publicUrlSetting(environment) ?? auth?.baseUrl)?.replace(
    /\/+$/,
    "",
  );
  if (githubApp && !publicUrl) {
    throw new Error(
      "GITHUB_APP_CLIENT_ID needs SUPABOTS_PUBLIC_URL (or BETTER_AUTH_URL) so GitHub can send people back to this server.",
    );
  }
  const workerSharedSecret = optional(environment, "WORKER_SHARED_SECRET");
  const deploymentKey = isLoopbackDev
    ? loopback.keyEncryptionKey
    : keyEncryptionKey(environment);
  const databaseUrl = isLoopbackDev
    ? loopback.databaseUrl
    : required(environment, "DATABASE_URL");
  const webBotAuth = webBotAuthFromEnv(environment, {
    publicUrl,
    keyEncryptionKey: deploymentKey,
  });
  const appUrl = (
    optional(environment, "SUPABOTS_APP_URL") ??
    commaSeparated(environment, "TRUSTED_ORIGINS")[0] ??
    publicUrlSetting(environment) ??
    auth?.baseUrl
  )?.replace(/\/+$/, "");

  const edition = isLoopbackDev
    ? "personal"
    : parseEdition(optional(environment, "SUPABOTS_EDITION"));
  const singleUser = isLoopbackDev
    ? true
    : !organizationAuthUrl &&
      singleUserAllowed(environment, configuredAuthProviders(auth).length > 0);
  const rawBg = optional(
    environment,
    "SUPABOTS_BACKGROUND_AGENTS_ENABLED",
  )?.toLowerCase();
  const backgroundAgentsEnabled =
    rawBg === "true" || rawBg === "1"
      ? true
      : rawBg === "false" || rawBg === "0"
        ? false
        : edition === "personal";

  const version = optional(environment, "SUPABOTS_BUILD_VERSION");
  const appDistDir = optional(environment, "APP_DIST_DIR");
  const config: DeploymentConfig = {
    port: serverPort(environment),
    bindHost: isLoopbackDev ? loopback.info.bindHost : loopback.bindHost,
    transcription: transcriptionConfig(environment),
    voice: voiceConfig(environment),
    databaseUrl,
    keyEncryptionKey: deploymentKey,
    ...(webBotAuth ? { webBotAuth } : {}),
    ...(githubApp ? { githubApp } : {}),
    agentEndpointAllowedHosts: agentEndpointAllowedHosts(environment),
    ...thisMachineHost(environment),
    deploymentId: optional(environment, "DEPLOYMENT_ID"),
    ...(version ? { version } : {}),
    composioApiKey: optional(environment, "COMPOSIO_API_KEY"),
    arcadeApiKey: optional(environment, "ARCADE_API_KEY"),
    brokerProvider: brokerProvider(environment),
    publicUrl,
    appUrl,
    tenantPackageDirectory: isLoopbackDev
      ? loopback.tenantPackageDirectory
      : (optional(environment, "TENANT_PACKAGE_DIR") ?? "defaults/fintech"),
    runtime: runtimeCapabilities(environment),
    recorder: { extraExtensionIds: recorderExtraExtensionIds(environment) },
    memoryDefaults: {
      sources: switchedOn(environment, "SUPABOTS_MEMORY_SOURCE_DEFAULTS"),
      research: ["true", "1"].includes(
        optional(environment, "SUPABOTS_PROACTIVE_DEFAULTS") ?? "",
      ),
    },
    agentStallTimeoutMs: agentStallTimeoutMs(environment),
    auditRetentionDays: auditRetentionDays(environment),
    oauth: { google },
    auth,
    ...(organizationAuthUrl ? { organizationAuthUrl } : {}),
    singleUser,
    ...(singleUser
      ? {
          singleUserAccess: isLoopbackDev
            ? { thisMachineOnly: true, hosts: [] }
            : singleUserAccess(environment),
        }
      : {}),
    browserOrigins: browserOrigins(environment, {
      publicUrl,
      appUrl,
      auth,
      singleUser,
    }),
    edition,
    backgroundAgentsEnabled,
    accessibility: accessibilityEnabled(environment),
    generativeUi: generativeUiEnabled(environment),
    selfHostBanner: selfHostBannerEnabled(environment),
    ...(appDistDir ? { appDistDir } : {}),
    computer: computerConfig(environment),
    ...browserConfig(environment),
    handoff: handoffCaps(environment),
    ...(workerSharedSecret ? { workerSharedSecret } : {}),
    ...(isLoopbackDev ? { loopbackDev: loopback.info } : {}),
  };

  if (edition === "personal") personalEditionRequirements(environment, config);
  return config;
}
