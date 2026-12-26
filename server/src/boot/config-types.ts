import type { ActionPolicy } from "../computer/policy";
import type { TranscriptionConfig } from "../dictation/config";
import type { Edition } from "../edition";
import type { BrokerProvider } from "../plugins/access";
import type { SingleUserAccess } from "../security/trust-types";
import type { VoiceConfig } from "../voice/config";
import type { WebBotAuth } from "../web-bot-auth";

export type { SingleUserAccess };

export type Environment = Record<string, string | undefined>;

export type RuntimeCapabilities = {
  mode: "intelligence";
  durableHistory: true;
  intelligence: IntelligenceSettings;
};

export type IntelligenceSettings = {
  apiUrl: string;
  gatewayWsUrl: string;
  apiKey: string;
  browserGatewayWsUrl?: string;
  gatewayProxy?: true;
  embedded?: true;
  embeddedSchema?: string;
  embeddedPort?: number;
};

export type DockerComputerConfig = {
  provider: "docker";
  baseUrl: string;
  supervisorToken?: string;
  token?: string;
  allowPrivateHosts: boolean;
  policy?: ActionPolicy;
};

export type SharedComputerConfig = {
  provider: "shared";
  baseUrl: string;
  token?: string;
  allowPrivateHosts: boolean;
  policy?: ActionPolicy;
};

export type SandboxComputerConfig = {
  provider: "sandbox";
  namespace: string;
  idleAfterMs: number;
  templateFile: string;
  token?: string;
  allowPrivateHosts: boolean;
  policy?: ActionPolicy;
};

export type ComputerConfig =
  | DockerComputerConfig
  | SharedComputerConfig
  | SandboxComputerConfig;

export type AuthProviderId = "google" | "microsoft" | "okta";

export type OAuthClient = { clientId: string; clientSecret: string };

export type MicrosoftAuthConfig = OAuthClient & {
  tenantId: string;
  apiScope: string;
  allowedClients: string[];
};

export type GithubAppConfig = {
  clientId: string;
  clientSecret: string;
};

export type AuthConfig = {
  baseUrl: string;
  secret: string;
  trustedOrigins: string[];
  initialAdminEmails: string[];
  allowedEmails: string[];
  allowedEmailDomains: string[];
  google?: OAuthClient;
  microsoft?: MicrosoftAuthConfig;
  okta?: OAuthClient & { issuer: string };
};

export function configuredAuthProviders(
  auth: AuthConfig | undefined,
): AuthProviderId[] {
  if (!auth) return [];
  const providers: AuthProviderId[] = [];
  if (auth.google) providers.push("google");
  if (auth.microsoft) providers.push("microsoft");
  if (auth.okta) providers.push("okta");
  return providers;
}

export type HandoffCaps = {
  maxDepth: number;
  maxPerRun: number;
};

export type LoopbackDevInfo = {
  readonly enabled: true;
  readonly bindHost: string;
  readonly devKeyPath: string;
  readonly demoLlmFallback: boolean;
  readonly demoProvider: "faux" | null;
  readonly banner: string;
};

export type DeploymentConfig = {
  recorder: { extraExtensionIds: string[] };
  memoryDefaults: { sources: boolean; research: boolean };
  transcription?: TranscriptionConfig;
  voice?: VoiceConfig;
  port: number;
  bindHost?: string;
  databaseUrl: string;
  keyEncryptionKey: string;
  agentEndpointAllowedHosts: ReadonlySet<string>;
  thisMachineHost?: string;
  deploymentId: string | undefined;
  version?: string;
  composioApiKey: string | undefined;
  githubApp?: GithubAppConfig;
  arcadeApiKey: string | undefined;
  brokerProvider: BrokerProvider | undefined;
  publicUrl: string | undefined;
  webBotAuth?: WebBotAuth;
  appUrl: string | undefined;
  tenantPackageDirectory: string;
  runtime: RuntimeCapabilities;
  agentStallTimeoutMs: number;
  auditRetentionDays: number | undefined;
  oauth: {
    google?: { clientId: string; clientSecret: string };
  };
  auth?: AuthConfig;
  organizationAuthUrl?: string;
  singleUser: boolean;
  singleUserAccess?: SingleUserAccess;
  browserOrigins: string[];
  edition: Edition;
  backgroundAgentsEnabled: boolean;
  accessibility: boolean;
  generativeUi: boolean;
  selfHostBanner: boolean;
  appDistDir?: string;
  computer?: ComputerConfig;
  browser?: { url: string; token?: string };
  handoff: HandoffCaps;
  workerSharedSecret?: string;
  loopbackDev?: LoopbackDevInfo;
};

export type LoadConfigOptions = {
  /** Override `.supabots/` state directory for loopback dev key persistence (used in tests). */
  readonly stateDir?: string;
  /** Suppress writing the loopback dev banner to stdout/stderr during tests. */
  readonly silentBanner?: boolean;
};
