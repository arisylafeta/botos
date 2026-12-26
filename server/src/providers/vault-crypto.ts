/**
 * AES-256-GCM credential vault encryption, types, error taxonomy, and model key resolution.
 */

import { PI_KEY_PROVIDER_REGISTRY } from "@openbot/shared/provider-registry";
import type { Database } from "../db/client";
import type { credentialKind } from "../db/schema";
import type { PiProviderId } from "../runtime/provider-auth";

type CredentialEnvelope = {
  version: 1;
  iv: string;
  ciphertext: string;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type CredentialKind = (typeof credentialKind.enumValues)[number];

export type CredentialStatus = {
  id: string;
  kind: CredentialKind;
  provider: string;
  keyId: string;
  metadata: Record<string, unknown>;
  revokedAt: Date | null;
};

export type StoredCredential = {
  id: string;
  revokedAt: Date | null;
};

export type CredentialStoreValue = {
  kind: CredentialKind;
  provider: string;
  keyId: string;
  metadata: Record<string, unknown>;
  encryptedValue: string;
};

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type CredentialExecutor =
  | Pick<Database, "select" | "insert" | "update">
  | Pick<Transaction, "select" | "insert" | "update">;

export type CredentialStore = {
  create: (
    value: CredentialStoreValue,
    executor?: CredentialExecutor,
  ) => Promise<StoredCredential>;
  updateSecret: (
    id: string,
    encryptedValue: string,
    executor?: CredentialExecutor,
  ) => Promise<void>;
  rotate: (
    input: CredentialStoreValue & { previousCredentialId: string },
    executor?: CredentialExecutor,
  ) => Promise<StoredCredential>;
  revoke: (id: string, executor?: CredentialExecutor) => Promise<Date>;
  isLive: (id: string, executor?: CredentialExecutor) => Promise<boolean>;
  findLiveByKey: (
    key: { kind: CredentialKind; provider: string; keyId: string },
    executor?: CredentialExecutor,
  ) => Promise<{ id: string } | null>;
};

export type CredentialSecretReader = {
  readSecret: (id: string) => Promise<{
    encryptedValue: string;
    revokedAt: Date | null;
  } | null>;
};

export type CredentialStatusReader = {
  list: () => Promise<CredentialStatus[]>;
};

export type ModelCredentialSecretReader = {
  readModelSecret: (input: {
    provider: string;
    keyId: string;
  }) => Promise<{ encryptedValue: string } | null>;
};

export type CredentialInput = {
  kind: CredentialKind;
  provider: string;
  keyId: string;
  metadata: Record<string, unknown>;
  plaintext: string;
  actorUserId?: string;
};

export type ModelKeyName = {
  provider: PiProviderId;
  keyId: string;
};

export type CredentialAdminService = CredentialStatusReader & {
  modelKey?: ModelKeyName;
  create: (input: CredentialInput) => Promise<CredentialStatus>;
  rotate: (
    input: CredentialInput & { previousCredentialId: string },
  ) => Promise<CredentialStatus>;
  revoke: (
    credentialId: string,
    actorUserId?: string,
  ) => Promise<{ id: string; revokedAt: Date }>;
};

/** Raised when a vault row is absent or revoked (never for DB/decrypt faults). */
export class CredentialUnusableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialUnusableError";
  }
}

/** Raised when a revoke/rotate targets a missing, already-revoked, or mismatched credential. */
export class CredentialRefusedError extends Error {
  readonly status: 404 | 409;

  constructor(message: string, status: 404 | 409) {
    super(message);
    this.name = "CredentialRefusedError";
    this.status = status;
  }
}

async function aesKey(encodedKey: string) {
  return crypto.subtle.importKey(
    "raw",
    Buffer.from(encodedKey, "base64"),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}

function parseEnvelope(value: string): CredentialEnvelope {
  try {
    const envelope = JSON.parse(value) as CredentialEnvelope;
    if (
      envelope.version !== 1 ||
      typeof envelope.iv !== "string" ||
      typeof envelope.ciphertext !== "string"
    ) {
      throw new Error("invalid envelope");
    }
    return envelope;
  } catch {
    throw new Error("Credential envelope is invalid");
  }
}

export async function encryptSecret(encodedKey: string, plaintext: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await aesKey(encodedKey),
    encoder.encode(plaintext),
  );
  return JSON.stringify({
    version: 1,
    iv: Buffer.from(iv).toString("base64"),
    ciphertext: Buffer.from(ciphertext).toString("base64"),
  } satisfies CredentialEnvelope);
}

export async function decryptSecret(encodedKey: string, value: string) {
  const envelope = parseEnvelope(value);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: Buffer.from(envelope.iv, "base64") },
    await aesKey(encodedKey),
    Buffer.from(envelope.ciphertext, "base64"),
  );
  return decoder.decode(plaintext);
}

export async function decryptCredentialForUse(
  encodedKey: string,
  reader: CredentialSecretReader,
  credentialId: string,
) {
  const credential = await reader.readSecret(credentialId);
  if (!credential) {
    throw new CredentialUnusableError("Credential was not found");
  }
  if (credential.revokedAt) {
    throw new CredentialUnusableError("Credential is revoked");
  }
  return decryptSecret(encodedKey, credential.encryptedValue);
}

const MODEL_PROVIDER_ENV_KEYS: Record<PiProviderId, readonly string[]> = {
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GOOGLE_API_KEY", "GEMINI_API_KEY"],
  "openai-codex": [
    "OPENAI_CODEX_OAUTH_TOKEN",
    "CHATGPT_OAUTH_TOKEN",
    "OPENAI_OAUTH_TOKEN",
  ],
  "github-copilot": ["GITHUB_COPILOT_OAUTH_TOKEN", "COPILOT_GITHUB_TOKEN"],
  openrouter: PI_KEY_PROVIDER_REGISTRY.openrouter.envVars,
  opencode: PI_KEY_PROVIDER_REGISTRY.opencode.envVars,
  "opencode-go": [
    ...PI_KEY_PROVIDER_REGISTRY["opencode-go"].envVars,
    ...(PI_KEY_PROVIDER_REGISTRY["opencode-go"].runtimeFallbackEnvVars ?? []),
  ],
  xai: ["XAI_API_KEY"],
  groq: PI_KEY_PROVIDER_REGISTRY.groq.envVars,
  deepseek: PI_KEY_PROVIDER_REGISTRY.deepseek.envVars,
  mistral: PI_KEY_PROVIDER_REGISTRY.mistral.envVars,
  fireworks: PI_KEY_PROVIDER_REGISTRY.fireworks.envVars,
  cerebras: PI_KEY_PROVIDER_REGISTRY.cerebras.envVars,
  together: PI_KEY_PROVIDER_REGISTRY.together.envVars,
  minimax: PI_KEY_PROVIDER_REGISTRY.minimax.envVars,
  moonshotai: PI_KEY_PROVIDER_REGISTRY.moonshotai.envVars,
  "kimi-coding": PI_KEY_PROVIDER_REGISTRY["kimi-coding"].envVars,
  zai: PI_KEY_PROVIDER_REGISTRY.zai.envVars,
  huggingface: PI_KEY_PROVIDER_REGISTRY.huggingface.envVars,
  "vercel-ai-gateway": PI_KEY_PROVIDER_REGISTRY["vercel-ai-gateway"].envVars,
  "amazon-bedrock": PI_KEY_PROVIDER_REGISTRY["amazon-bedrock"].envVars,
  "azure-openai-responses":
    PI_KEY_PROVIDER_REGISTRY["azure-openai-responses"].envVars,
  xiaomi: PI_KEY_PROVIDER_REGISTRY.xiaomi.envVars,
  ollama: ["OLLAMA_API_KEY"],
};

export async function resolveModelApiKey(input: {
  encryptionKey: string;
  reader: ModelCredentialSecretReader;
  provider: PiProviderId;
  keyId: string;
  environment: Record<string, string | undefined>;
}) {
  const stored = await input.reader.readModelSecret({
    provider: input.provider,
    keyId: input.keyId,
  });
  if (stored) {
    return decryptSecret(input.encryptionKey, stored.encryptedValue);
  }
  for (const envName of MODEL_PROVIDER_ENV_KEYS[input.provider] ?? []) {
    const value = input.environment[envName]?.trim();
    if (value) return value;
  }
  return null;
}

export async function resolveVaultProviderApiKey(input: {
  encryptionKey: string;
  reader: ModelCredentialSecretReader;
  provider: string;
  keyId: string;
}): Promise<string | null> {
  const stored = await input.reader.readModelSecret({
    provider: input.provider,
    keyId: input.keyId,
  });
  if (!stored) return null;
  return decryptSecret(input.encryptionKey, stored.encryptedValue);
}
