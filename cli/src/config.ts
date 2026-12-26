import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import {
  MODEL_PROVIDERS,
  PI_KEY_PROVIDER_REGISTRY,
  PROVIDER_REGISTRY,
} from "@openbot/shared/providers";
import { CliError } from "./args.js";

export const DEFAULT_PORT = 3200;
export const DEFAULT_IMAGE = "ghcr.io/arisylafeta/supabots:latest";
export const DEFAULT_COMPUTER_IMAGE =
  "ghcr.io/arisylafeta/supabots-agent-computer:latest";
export const DEFAULT_OLLAMA_URL = "http://host.docker.internal:11434/v1";

export const PROVIDER_IDS = [
  "anthropic",
  "claude-oauth",
  "google",
  "openai",
  "openrouter",
  "ollama",
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

export interface ProviderSpec {
  id: ProviderId;
  label: string;
  /** What the server's runtime reads as `SUPABOTS_PROVIDER` (server/src/runtime/provider-auth.ts). */
  runtimeProvider: string;
  /** Canonical env key written to `.env`. Ollama has none; its base URL goes in `OLLAMA_BASE_URL`. */
  credentialKey?: string;
  /** Env keys accepted when reading shell environment or an existing `.env` (canonical first). */
  credentialEnvKeys?: readonly string[];
  /** How the wizard asks for the credential. */
  credentialPrompt?: string;
}

function dedupeEnvKeys(
  keys: readonly (string | undefined)[],
): readonly string[] {
  const seen = new Set<string>();
  for (const key of keys) {
    if (key) seen.add(key);
  }
  return [...seen];
}

const ANTHROPIC_KEY = MODEL_PROVIDERS.anthropic.keyVariable;
const CLAUDE_OAUTH_KEY = PROVIDER_REGISTRY.anthropic.envVars.apiKey?.[1];
const GOOGLE_KEY = MODEL_PROVIDERS.google.keyVariable;
const GOOGLE_ENV_KEYS = dedupeEnvKeys([
  GOOGLE_KEY,
  ...(PROVIDER_REGISTRY.google.envVars.apiKey ?? []),
]);
const OPENAI_KEY = MODEL_PROVIDERS.openai.keyVariable;
const OPENROUTER_KEY = PI_KEY_PROVIDER_REGISTRY.openrouter.envVars[0];

export const PROVIDERS: Record<ProviderId, ProviderSpec> = {
  anthropic: {
    id: "anthropic",
    label: "Claude (Anthropic API key)",
    runtimeProvider: "anthropic",
    credentialKey: ANTHROPIC_KEY,
    credentialEnvKeys: [ANTHROPIC_KEY],
    credentialPrompt: "Anthropic API key (sk-ant-...)",
  },
  "claude-oauth": {
    id: "claude-oauth",
    label: "Claude subscription (OAuth token from `claude setup-token`)",
    runtimeProvider: "anthropic",
    credentialKey: CLAUDE_OAUTH_KEY,
    credentialEnvKeys: dedupeEnvKeys([CLAUDE_OAUTH_KEY]),
    credentialPrompt: "Claude OAuth token (sk-ant-oat...)",
  },
  google: {
    id: "google",
    label: "Gemini (Google AI Studio API key)",
    runtimeProvider: "google",
    credentialKey: GOOGLE_KEY,
    credentialEnvKeys: GOOGLE_ENV_KEYS,
    credentialPrompt: "Gemini API key",
  },
  openai: {
    id: "openai",
    label: "OpenAI (API key)",
    runtimeProvider: "openai",
    credentialKey: OPENAI_KEY,
    credentialEnvKeys: [OPENAI_KEY],
    credentialPrompt: "OpenAI API key (sk-...)",
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter (API key)",
    runtimeProvider: "openrouter",
    credentialKey: OPENROUTER_KEY,
    credentialEnvKeys: dedupeEnvKeys([OPENROUTER_KEY]),
    credentialPrompt: "OpenRouter API key (sk-or-...)",
  },
  ollama: {
    id: "ollama",
    label: "Ollama (local models, no key)",
    runtimeProvider: "ollama",
  },
};

/** Ordered env var names checked for a provider's credential (canonical first). */
export function credentialEnvKeysFor(spec: ProviderSpec): readonly string[] {
  if (spec.credentialEnvKeys && spec.credentialEnvKeys.length > 0) {
    return spec.credentialEnvKeys;
  }
  return spec.credentialKey ? [spec.credentialKey] : [];
}

/** Reads the first non-empty credential for `spec` from `env`, in canonical-then-fallback order. */
export function readProviderCredential(
  spec: ProviderSpec,
  env: Record<string, string | undefined>,
): { key: string; value: string } | undefined {
  for (const key of credentialEnvKeysFor(spec)) {
    const value = env[key]?.trim();
    if (value) return { key, value };
  }
  return undefined;
}

export function isProviderId(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

/** `--home`, else `SUPABOTS_HOME`, else `~/.botos`. */
export function resolveHome(
  flag: string | undefined,
  env: NodeJS.ProcessEnv,
  cwd = process.cwd(),
): string {
  const raw =
    flag?.trim() || env.SUPABOTS_HOME?.trim() || join(homedir(), ".botos");
  const expanded =
    raw === "~"
      ? homedir()
      : raw.startsWith("~/")
        ? join(homedir(), raw.slice(2))
        : raw;
  return isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
}

export function parsePort(
  value: string | undefined,
  fallback = DEFAULT_PORT,
): number {
  if (value === undefined || value.trim() === "") return fallback;
  const port = Number(value);
  if (
    !/^\d+$/.test(value.trim()) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new CliError(
      `Port must be a whole number between 1 and 65535 (got "${value}")`,
    );
  }
  return port;
}

const HOSTNAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/i;

/** Accepts `bots.example.com`, and forgives a pasted `https://bots.example.com/`. */
export function normalizeDomain(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const host = value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  if (host === "") return undefined;
  if (!HOSTNAME.test(host)) {
    throw new CliError(
      `"${value}" is not a domain name. Pass the bare host, for example --domain bots.example.com`,
    );
  }
  return host;
}

function requireToken(
  name: string,
  value: string | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (/\s/.test(trimmed))
    throw new CliError(`${name} must not contain whitespace`);
  return trimmed;
}

/** Everything `botos setup` decides. Secrets are filled by `resolveSecrets`. */
export interface SetupConfig {
  home: string;
  provider: ProviderId;
  model?: string;
  /** The provider's credential, or for Ollama its base URL. */
  credential?: string;
  ollamaUrl?: string;
  domain?: string;
  port: number;
  image: string;
  computerImage: string;
  /** A local BotOS checkout to build images from instead of pulling them. */
  source?: string;
  withComputer: boolean;
  googleClientId?: string;
  googleClientSecret?: string;
}

export interface Secrets {
  POSTGRES_PASSWORD: string;
  KEY_ENCRYPTION_KEY: string;
  BETTER_AUTH_SECRET: string;
  COMPUTER_TOKEN: string;
}

export const SECRET_KEYS = [
  "POSTGRES_PASSWORD",
  "KEY_ENCRYPTION_KEY",
  "BETTER_AUTH_SECRET",
  "COMPUTER_TOKEN",
] as const satisfies readonly (keyof Secrets)[];

export function generateSecrets(): Secrets {
  return {
    // Hex, because it is interpolated into DATABASE_URL and must need no escaping there.
    POSTGRES_PASSWORD: randomBytes(32).toString("hex"),
    // The server requires a base64-encoded 32-byte key (server/src/config.ts).
    KEY_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
    COMPUTER_TOKEN: randomBytes(32).toString("hex"),
  };
}

/**
 * Re-running setup must keep the secrets already in `.env`: a new POSTGRES_PASSWORD locks the
 * server out of the existing database volume, and a new KEY_ENCRYPTION_KEY makes every stored
 * credential unreadable.
 */
export function resolveSecrets(existing: Record<string, string>): Secrets {
  const fresh = generateSecrets();
  const keep = (key: keyof Secrets) => existing[key]?.trim() || fresh[key];
  return {
    POSTGRES_PASSWORD: keep("POSTGRES_PASSWORD"),
    KEY_ENCRYPTION_KEY: keep("KEY_ENCRYPTION_KEY"),
    BETTER_AUTH_SECRET: keep("BETTER_AUTH_SECRET"),
    COMPUTER_TOKEN: keep("COMPUTER_TOKEN"),
  };
}

export function validateSetupConfig(config: SetupConfig): SetupConfig {
  return {
    ...config,
    model: requireToken("--model", config.model),
    credential: requireToken("API key", config.credential),
    image: requireToken("--image", config.image) ?? DEFAULT_IMAGE,
    computerImage:
      requireToken("computer image", config.computerImage) ??
      DEFAULT_COMPUTER_IMAGE,
    ollamaUrl: requireToken("--ollama-url", config.ollamaUrl),
    googleClientId: requireToken("--google-client-id", config.googleClientId),
    googleClientSecret: requireToken(
      "--google-client-secret",
      config.googleClientSecret,
    ),
  };
}

/** Whether a domain deployment has a sign-in provider; without one the server refuses to start. */
export function hasSignIn(
  config: Pick<SetupConfig, "googleClientId" | "googleClientSecret">,
): boolean {
  return Boolean(config.googleClientId && config.googleClientSecret);
}

export function publicUrl(
  config: Pick<SetupConfig, "domain" | "port">,
): string {
  return config.domain
    ? `https://${config.domain}`
    : `http://127.0.0.1:${config.port}`;
}

export function localUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}
