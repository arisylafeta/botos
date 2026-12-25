import { describe, expect, test } from "bun:test";
import {
  type Api,
  type BedrockOptions,
  createAssistantMessageEventStream,
  type Model,
  registerApiProvider,
  unregisterApiProviders,
} from "@mariozechner/pi-ai";
import {
  PI_KEY_PROVIDER_IDS,
  vaultKeyIdForProvider,
} from "@openbot/shared/provider-registry";
import { Hono, type MiddlewareHandler } from "hono";
import { resolveModelForRun } from "../src/agent-builder";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "../src/chat/types";
import {
  type CredentialAdminService,
  type CredentialStatus,
  type CredentialStatusReader,
  type CredentialStore,
  createCredentialAdminService,
  decryptSecret,
  type ModelCredentialSecretReader,
  resolveModelApiKey,
  resolveVaultProviderApiKey,
} from "../src/credentials";
import { createMemoryMediaSettingsStore } from "../src/media/media-settings";
import { createMediaSettingsRoutes } from "../src/media/routes";
import { createModelCatalogue, parseListing } from "../src/model-catalogue";
import { createProviderKeyRoutes } from "../src/provider-keys";
import {
  buildBedrockStreamOptions,
  createBedrockBearerStreamFn,
  isBedrockBearerModel,
} from "../src/runtime/bedrock-stream";
import {
  type PiProviderId,
  resolvePiProviderAuth,
} from "../src/runtime/provider-auth";

const TEST_ENCRYPTION_KEY = Buffer.from(
  "0123456789abcdef0123456789abcdef",
).toString("base64");

type StoredCredRow = CredentialStatus & { encryptedValue: string };

function createFakeVault() {
  const rows: StoredCredRow[] = [];
  const auditEvents: AuditEventInput[] = [];
  let seq = 0;

  const store: CredentialStore &
    CredentialStatusReader &
    ModelCredentialSecretReader = {
    create: async (value) => {
      seq += 1;
      const row: StoredCredRow = {
        id: `cred-${seq}`,
        kind: value.kind,
        provider: value.provider,
        keyId: value.keyId,
        metadata: value.metadata,
        encryptedValue: value.encryptedValue,
        revokedAt: null,
      };
      rows.push(row);
      return { id: row.id, revokedAt: null };
    },
    updateSecret: async (id, encryptedValue) => {
      const row = rows.find((r) => r.id === id && r.revokedAt === null);
      if (!row) throw new Error("not found");
      row.encryptedValue = encryptedValue;
    },
    rotate: async (input) => {
      const prev = rows.find(
        (r) => r.id === input.previousCredentialId && r.revokedAt === null,
      );
      if (!prev) throw new Error("not found");
      prev.revokedAt = new Date();
      seq += 1;
      const row: StoredCredRow = {
        id: `cred-${seq}`,
        kind: input.kind,
        provider: input.provider,
        keyId: input.keyId,
        metadata: input.metadata,
        encryptedValue: input.encryptedValue,
        revokedAt: null,
      };
      rows.push(row);
      return { id: row.id, revokedAt: null };
    },
    revoke: async (id) => {
      const row = rows.find((r) => r.id === id && r.revokedAt === null);
      if (!row) throw new Error("not found");
      row.revokedAt = new Date();
      return row.revokedAt;
    },
    isLive: async (id) => rows.some((r) => r.id === id && r.revokedAt === null),
    findLiveByKey: async ({ kind, provider, keyId }) => {
      const found = rows.find(
        (r) =>
          r.kind === kind &&
          r.provider === provider &&
          r.keyId === keyId &&
          r.revokedAt === null,
      );
      return found ? { id: found.id } : null;
    },
    readModelSecret: async ({ provider, keyId }) => {
      const found = [...rows]
        .reverse()
        .find(
          (r) =>
            r.kind === "model" &&
            r.provider === provider &&
            r.keyId === keyId &&
            r.revokedAt === null,
        );
      return found ? { encryptedValue: found.encryptedValue } : null;
    },
    list: async () =>
      rows.map(({ encryptedValue: _secret, ...status }) => status),
  };

  const auditStore: AuditStore = {
    insert: async (event) => {
      auditEvents.push(event);
    },
  };

  const credentialService: CredentialAdminService =
    createCredentialAdminService(TEST_ENCRYPTION_KEY, store, auditStore);

  return { rows, auditEvents, store, credentialService };
}

function buildTestApp(options: {
  role?: "admin" | "user";
  env?: Record<string, string | undefined>;
  onProviderKeyChanged?: () => void;
}) {
  const vault = createFakeVault();
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: "admin-1",
      email: "admin@example.com",
      name: "Admin",
      role: options.role ?? "admin",
    });
    await next();
  };

  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/",
    createProviderKeyRoutes({
      requireUser,
      credentialService: vault.credentialService,
      env: options.env ?? {},
      onProviderKeyChanged: options.onProviderKeyChanged,
    }),
  );

  return { app, vault };
}

describe("Provider API key routes & encryption invariants", () => {
  test("GET /api/providers/keys lists all core and Pi key-first providers without leaking env secrets", async () => {
    const { app } = buildTestApp({
      env: {
        OPENCODE_API_KEY: "oc-secret-never-leak",
        GROQ_API_KEY: "gsk-secret-never-leak",
        HF_TOKEN: "hf_secret_never_leak",
      },
    });

    const response = await app.request("/api/providers/keys");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const raw = await response.text();
    expect(raw).not.toContain("oc-secret-never-leak");
    expect(raw).not.toContain("gsk-secret-never-leak");
    expect(raw).not.toContain("hf_secret_never_leak");

    const body = JSON.parse(raw) as {
      providers: Array<{
        id: string;
        connected: boolean;
        source: string;
        hasVaultKey: boolean;
        hasEnvKey: boolean;
      }>;
      canEdit: boolean;
    };
    expect(body.canEdit).toBe(true);
    for (const id of PI_KEY_PROVIDER_IDS) {
      expect(body.providers.some((p) => p.id === id)).toBe(true);
    }
    expect(body.providers.find((p) => p.id === "opencode")).toMatchObject({
      connected: true,
      source: "env",
      hasVaultKey: false,
      hasEnvKey: true,
    });
    expect(body.providers.find((p) => p.id === "groq")).toMatchObject({
      connected: true,
      source: "env",
      hasVaultKey: false,
      hasEnvKey: true,
    });
    expect(body.providers.find((p) => p.id === "huggingface")).toMatchObject({
      connected: true,
      source: "env",
      hasVaultKey: false,
      hasEnvKey: true,
    });
    expect(body.providers.find((p) => p.id === "deepseek")).toMatchObject({
      connected: false,
      source: "none",
      hasVaultKey: false,
      hasEnvKey: false,
    });
  });

  test("PUT and DELETE enforce admin role, CSRF header, and input validation", async () => {
    const nonAdmin = buildTestApp({ role: "user" });
    const deniedPut = await nonAdmin.app.request(
      "/api/providers/keys/opencode",
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
        },
        body: JSON.stringify({ apiKey: "oc-user-attempt" }),
      },
    );
    expect(deniedPut.status).toBe(403);

    const { app } = buildTestApp({ role: "admin" });

    // Missing CSRF header -> 403
    const noCsrfPut = await app.request("/api/providers/keys/opencode", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: "oc-valid-key" }),
    });
    expect(noCsrfPut.status).toBe(403);

    const noCsrfDelete = await app.request("/api/providers/keys/opencode", {
      method: "DELETE",
    });
    expect(noCsrfDelete.status).toBe(403);

    // Unknown provider -> 404
    const unknownRes = await app.request("/api/providers/keys/not-a-provider", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
      },
      body: JSON.stringify({ apiKey: "secret-123" }),
    });
    expect(unknownRes.status).toBe(404);

    // Empty or control-character key -> 400
    for (const badKey of ["", "   ", "bad\nkey", "a".repeat(600)]) {
      const badRes = await app.request("/api/providers/keys/opencode", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
        },
        body: JSON.stringify({ apiKey: badKey }),
      });
      expect(badRes.status).toBe(400);
    }
  });

  test("PUT saves/rotates encrypted Pi provider key and DELETE revokes while preserving env fallback and OAuth", async () => {
    let changedCount = 0;
    const { app, vault } = buildTestApp({
      env: { OPENCODE_API_KEY: "oc-env-fallback-key" },
      onProviderKeyChanged: () => {
        changedCount += 1;
      },
    });

    const secret1 = "oc-vault-key-first-12345";
    const secret2 = "oc-vault-key-rotated-67890";

    // Save OpenCode key -> overrides env
    const save1 = await app.request("/api/providers/keys/opencode", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
      },
      body: JSON.stringify({ apiKey: secret1 }),
    });
    expect(save1.status).toBe(200);
    expect(save1.headers.get("cache-control")).toBe("no-store");
    const raw1 = await save1.text();
    expect(raw1).not.toContain(secret1);
    expect(raw1).not.toContain("oc-env-fallback-key");
    expect(JSON.parse(raw1)).toMatchObject({
      provider: {
        id: "opencode",
        connected: true,
        source: "vault",
        hasVaultKey: true,
        hasEnvKey: true,
      },
    });
    expect(changedCount).toBe(1);

    // Stored encrypted at rest, never plaintext
    expect(vault.rows).toHaveLength(1);
    expect(vault.rows[0]?.keyId).toBe("opencode-api-key");
    expect(vault.rows[0]?.encryptedValue).not.toContain(secret1);
    expect(
      await decryptSecret(
        TEST_ENCRYPTION_KEY,
        vault.rows[0]?.encryptedValue ?? "",
      ),
    ).toBe(secret1);

    // Rotate key -> old row revoked, new row live, zero plaintext in audit log
    const save2 = await app.request("/api/providers/keys/opencode", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
      },
      body: JSON.stringify({ apiKey: secret2 }),
    });
    expect(save2.status).toBe(200);
    expect(vault.rows).toHaveLength(2);
    expect(vault.rows[0]?.revokedAt).not.toBeNull();
    expect(vault.rows[1]?.revokedAt).toBeNull();
    expect(
      await resolveVaultProviderApiKey({
        encryptionKey: TEST_ENCRYPTION_KEY,
        reader: vault.store,
        provider: "opencode",
        keyId: vaultKeyIdForProvider("opencode"),
      }),
    ).toBe(secret2);
    expect(JSON.stringify(vault.auditEvents)).not.toContain(secret1);
    expect(JSON.stringify(vault.auditEvents)).not.toContain(secret2);

    // Delete Vault key -> cleanly falls back to env!
    const del = await app.request("/api/providers/keys/opencode", {
      method: "DELETE",
      headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
    });
    expect(del.status).toBe(200);
    const delBody = (await del.json()) as {
      removed: boolean;
      provider: {
        connected: boolean;
        source: string;
        hasVaultKey: boolean;
        hasEnvKey: boolean;
      };
    };
    expect(delBody.removed).toBe(true);
    expect(delBody.provider).toMatchObject({
      connected: true,
      source: "env",
      hasVaultKey: false,
      hasEnvKey: true,
    });
    expect(changedCount).toBe(3);

    // resolveModelApiKey now falls back to env!
    const fallbackResolved = await resolveModelApiKey({
      encryptionKey: TEST_ENCRYPTION_KEY,
      reader: vault.store,
      provider: "opencode",
      keyId: vaultKeyIdForProvider("opencode"),
      environment: { OPENCODE_API_KEY: "oc-env-fallback-key" },
    });
    expect(fallbackResolved).toBe("oc-env-fallback-key");

    // Seed an OpenRouter OAuth credential alongside an OpenRouter Vault API key;
    // deleting the API key must NOT revoke the OAuth grant.
    await vault.credentialService.create({
      kind: "model",
      provider: "openrouter",
      keyId: "openrouter-oauth",
      metadata: { source: "web_oauth" },
      plaintext: JSON.stringify({ apiKey: "or-oauth-secret" }),
    });
    await app.request("/api/providers/keys/openrouter", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
      },
      body: JSON.stringify({ apiKey: "or-api-key-secret" }),
    });
    const delOr = await app.request("/api/providers/keys/openrouter", {
      method: "DELETE",
      headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
    });
    expect(delOr.status).toBe(200);
    const liveCreds = (await vault.credentialService.list()).filter(
      (c) => c.revokedAt === null,
    );
    expect(
      liveCreds.some(
        (c) => c.provider === "openrouter" && c.keyId === "openrouter-oauth",
      ),
    ).toBe(true);
    expect(
      liveCreds.some(
        (c) => c.provider === "openrouter" && c.keyId === "openrouter-api-key",
      ),
    ).toBe(false);
  });
});

describe("Pi runtime auth & model catalogue integration for all key-first Pi providers", () => {
  test("resolvePiProviderAuth resolves saved Vault keys and env fallbacks across all key-first Pi providers", async () => {
    const cases: Array<{
      provider: PiProviderId;
      envVar: string;
      modelSpec: string;
      expectedModelId: string;
    }> = [
      {
        provider: "opencode",
        envVar: "OPENCODE_API_KEY",
        modelSpec: "opencode/claude-sonnet-4-5",
        expectedModelId: "claude-sonnet-4-5",
      },
      {
        provider: "opencode-go",
        envVar: "OPENCODE_GO_API_KEY",
        modelSpec: "opencode-go/glm-5",
        expectedModelId: "glm-5",
      },
      {
        provider: "groq",
        envVar: "GROQ_API_KEY",
        modelSpec: "groq/openai/gpt-oss-120b",
        expectedModelId: "openai/gpt-oss-120b",
      },
      {
        provider: "deepseek",
        envVar: "DEEPSEEK_API_KEY",
        modelSpec: "deepseek/deepseek-chat",
        expectedModelId: "deepseek-chat",
      },
      {
        provider: "mistral",
        envVar: "MISTRAL_API_KEY",
        modelSpec: "mistral/mistral-large-latest",
        expectedModelId: "mistral-large-latest",
      },
      {
        provider: "cerebras",
        envVar: "CEREBRAS_API_KEY",
        modelSpec: "cerebras/gpt-oss-120b",
        expectedModelId: "gpt-oss-120b",
      },
      {
        provider: "together",
        envVar: "TOGETHER_API_KEY",
        modelSpec: "together/meta-llama/Llama-3.3-70B-Instruct-Turbo",
        expectedModelId: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
      },
      {
        provider: "minimax",
        envVar: "MINIMAX_API_KEY",
        modelSpec: "minimax/MiniMax-M2.7",
        expectedModelId: "MiniMax-M2.7",
      },
      {
        provider: "moonshotai",
        envVar: "MOONSHOT_API_KEY",
        modelSpec: "moonshotai/kimi-k2-0711-preview",
        expectedModelId: "kimi-k2-0711-preview",
      },
      {
        provider: "zai",
        envVar: "ZAI_API_KEY",
        modelSpec: "zai/glm-4.5-air",
        expectedModelId: "glm-4.5-air",
      },
      {
        provider: "huggingface",
        envVar: "HF_TOKEN",
        modelSpec: "huggingface/MiniMaxAI/MiniMax-M2.1",
        expectedModelId: "MiniMaxAI/MiniMax-M2.1",
      },
      {
        provider: "vercel-ai-gateway",
        envVar: "AI_GATEWAY_API_KEY",
        modelSpec: "vercel-ai-gateway/anthropic/claude-sonnet-4.5",
        expectedModelId: "anthropic/claude-sonnet-4.5",
      },
    ];

    for (const c of cases) {
      // 1. Explicit key (Vault-resolved key passed into resolvePiProviderAuth)
      const fromVault = await resolvePiProviderAuth({
        model: c.modelSpec,
        apiKey: `vault-key-${c.provider}`,
        env: {},
      });
      expect(fromVault.provider).toBe(c.provider);
      expect(fromVault.modelId).toBe(c.expectedModelId);
      expect(fromVault.apiKey).toBe(`vault-key-${c.provider}`);
      expect(fromVault.authSource).toBe("explicit");

      // 2. Env fallback when no Vault key is saved
      const fromEnv = await resolvePiProviderAuth({
        model: c.modelSpec,
        env: { [c.envVar]: `env-key-${c.provider}` },
      });
      expect(fromEnv.provider).toBe(c.provider);
      expect(fromEnv.apiKey).toBe(`env-key-${c.provider}`);
      expect(fromEnv.authSource).toBe(c.envVar);
    }
  });

  test("saving and removing a Pi provider key immediately adds and removes its models in modelCatalogue", async () => {
    const vault = createFakeVault();
    const resolveKey = async (provider: PiProviderId) =>
      resolveModelApiKey({
        encryptionKey: TEST_ENCRYPTION_KEY,
        reader: vault.store,
        provider,
        keyId: vaultKeyIdForProvider(provider),
        environment: { ANTHROPIC_API_KEY: "sk-ant-primary" },
      });

    const requestedUrls: string[] = [];
    const fakeFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("api.anthropic.com")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "claude-sonnet-5-5", display_name: "Claude Sonnet" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("opencode.ai/zen/v1/models")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "big-pickle", display_name: "Big Pickle" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("api.groq.com/openai/v1/models")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "llama-3.3-70b-versatile" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const catalogue = createModelCatalogue({
      model: {
        provider: "anthropic",
        defaultModel: "claude-sonnet-5-5",
        pinned: false,
      },
      apiKey: () => resolveKey("anthropic"),
      listVaultCredentials: () => vault.credentialService.list(),
      providerApiKey: resolveKey,
      environment: { ANTHROPIC_API_KEY: "sk-ant-primary" },
      capabilitiesUrl: null,
      fetch: fakeFetch,
    });

    // Initially only Anthropic is connected
    const initial = await catalogue.read();
    expect(initial.models.map((m) => m.provider)).toEqual(["anthropic"]);

    // Save OpenCode, Groq, and MiniMax keys via the HTTP routes with onProviderKeyChanged wired
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/",
      createProviderKeyRoutes({
        requireUser: async (c, next) => {
          c.set("actor", {
            id: "admin-1",
            email: "admin@example.com",
            name: "Admin",
            role: "admin",
          });
          await next();
        },
        credentialService: vault.credentialService,
        env: {},
        onProviderKeyChanged: () => {
          void catalogue.invalidate();
        },
      }),
    );

    for (const [provider, apiKey] of [
      ["opencode", "oc-live-secret"],
      ["groq", "gsk-live-secret"],
      ["minimax", "mm-live-secret"],
    ] as const) {
      const res = await app.request(`/api/providers/keys/${provider}`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
        },
        body: JSON.stringify({ apiKey }),
      });
      expect(res.status).toBe(200);
    }

    // Next read awaits the explicit refresh and immediately exposes OpenCode, Groq, and MiniMax!
    const afterSave = await catalogue.read();
    expect(
      afterSave.models.some(
        (m) => m.provider === "opencode" && m.id === "opencode/big-pickle",
      ),
    ).toBe(true);
    expect(
      afterSave.models.some(
        (m) =>
          m.provider === "groq" &&
          m.id === "groq/llama-3.3-70b-versatile" &&
          m.providerLabel === "Groq",
      ),
    ).toBe(true);
    expect(
      afterSave.models.some(
        (m) => m.provider === "minimax" && m.providerLabel === "MiniMax",
      ),
    ).toBe(true);

    // Removing the OpenCode key immediately drops OpenCode models from the next read
    const delRes = await app.request("/api/providers/keys/opencode", {
      method: "DELETE",
      headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
    });
    expect(delRes.status).toBe(200);

    const afterDelete = await catalogue.read();
    expect(afterDelete.models.some((m) => m.provider === "opencode")).toBe(
      false,
    );
    expect(afterDelete.models.some((m) => m.provider === "groq")).toBe(true);
  });

  test("Bedrock bearer StreamFn forwards bearerToken directly through pi-ai stream without streamSimple stripping", () => {
    const claudeModel: Model<Api> = {
      id: "us.anthropic.claude-sonnet-4-20250514-v1:0",
      name: "Claude Sonnet 4",
      api: "bedrock-converse-stream",
      provider: "amazon-bedrock",
      baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
      reasoning: true,
      input: ["text"],
      cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
      contextWindow: 200_000,
      maxTokens: 64_000,
    };
    const adaptiveModel: Model<Api> = {
      ...claudeModel,
      id: "us.anthropic.claude-opus-4-6-v1",
      name: "Claude Opus 4.6",
    };

    expect(isBedrockBearerModel(claudeModel, "bedrock-vault-token")).toBe(true);
    expect(isBedrockBearerModel(claudeModel, "")).toBe(false);
    expect(
      isBedrockBearerModel(
        { ...claudeModel, api: "openai-completions" },
        "bedrock-vault-token",
      ),
    ).toBe(false);

    // Non-adaptive Claude adjusts maxTokens + thinkingBudgets while preserving bearerToken
    const nonAdaptiveOpts = buildBedrockStreamOptions(
      claudeModel,
      { reasoning: "medium", cacheRetention: "short" },
      "bedrock-vault-token-123",
    );
    expect(nonAdaptiveOpts.bearerToken).toBe("bedrock-vault-token-123");
    expect(nonAdaptiveOpts.reasoning).toBe("medium");
    expect(nonAdaptiveOpts.maxTokens).toBe(32_000 + 8192);
    expect(nonAdaptiveOpts.thinkingBudgets?.medium).toBe(8192);
    expect(nonAdaptiveOpts.cacheRetention).toBe("short");

    // Adaptive Claude keeps base maxTokens (<= 32000) and forwards bearerToken
    const adaptiveOpts = buildBedrockStreamOptions(
      adaptiveModel,
      { reasoning: "high" },
      "bedrock-vault-token-456",
    );
    expect(adaptiveOpts.bearerToken).toBe("bedrock-vault-token-456");
    expect(adaptiveOpts.maxTokens).toBe(32_000);
    expect(adaptiveOpts.reasoning).toBe("high");

    // Default dispatch calls pi-ai `stream(...)` directly (never `streamSimple`), preserving `bearerToken`
    const testApi = "test-bedrock-bearer-api" as Api;
    let capturedStreamOpts: BedrockOptions | undefined;
    let calledStreamSimple = false;
    registerApiProvider(
      {
        api: testApi,
        stream: (_model, _context, options) => {
          capturedStreamOpts = options as BedrockOptions;
          return createAssistantMessageEventStream();
        },
        streamSimple: () => {
          calledStreamSimple = true;
          return createAssistantMessageEventStream();
        },
      },
      "test-bedrock-bearer",
    );
    try {
      const fn = createBedrockBearerStreamFn("aws-bedrock-secret-bearer");
      fn(
        { ...claudeModel, api: testApi },
        { messages: [] },
        { reasoning: "low", sessionId: "sess-1" },
      );
      expect(calledStreamSimple).toBe(false);
      expect(capturedStreamOpts?.bearerToken).toBe("aws-bedrock-secret-bearer");
      expect(capturedStreamOpts?.sessionId).toBe("sess-1");
      expect(capturedStreamOpts?.reasoning).toBe("low");
      expect(capturedStreamOpts?.thinkingBudgets?.low).toBe(2048);
    } finally {
      unregisterApiProviders("test-bedrock-bearer");
    }
  });

  test("resolveModelForRun preserves primary-provider slash model IDs across all slash-ID Pi providers", () => {
    const cases: Array<{ provider: PiProviderId; model: string }> = [
      {
        provider: "vercel-ai-gateway",
        model: "anthropic/claude-sonnet-4.5",
      },
      {
        provider: "together",
        model: "meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8",
      },
      {
        provider: "fireworks",
        model: "accounts/fireworks/models/deepseek-v3p1",
      },
      {
        provider: "huggingface",
        model: "deepseek-ai/DeepSeek-V3.2",
      },
      {
        provider: "groq",
        model: "meta-llama/llama-4-scout-17b-16e-instruct",
      },
      {
        provider: "openrouter",
        model: "anthropic/claude-sonnet-4.5",
      },
    ];

    for (const { provider, model } of cases) {
      const resolved = resolveModelForRun(
        { provider, defaultModel: model, pinned: false },
        { model },
      );
      expect(resolved.provider).toBe(provider);
      expect(resolved.defaultModel).toBe(model);

      // Single transport prefix (`<provider>/<vendor>/<model>`) still strips only the primary prefix
      const prefixed = resolveModelForRun(
        { provider, defaultModel: model, pinned: false },
        { model: `${provider}/${model}` },
      );
      expect(prefixed.provider).toBe(provider);
      expect(prefixed.defaultModel).toBe(model);
    }

    // Explicit secondary override.provider still switches providers cleanly
    const switched = resolveModelForRun(
      {
        provider: "vercel-ai-gateway",
        defaultModel: "anthropic/claude-sonnet-4.5",
        pinned: false,
      },
      { provider: "anthropic", model: "claude-sonnet-4-5" },
    );
    expect(switched.provider).toBe("anthropic");
    expect(switched.defaultModel).toBe("claude-sonnet-4-5");
  });

  test("non-/models Pi providers as primary provider load curated pi-ai fallback models when configured and stay unlisted without a key", async () => {
    const configured = createModelCatalogue({
      model: { provider: "minimax", defaultModel: "MiniMax-M2.7" },
      apiKey: async () => "mm-primary-vault-key",
      environment: {},
      capabilitiesUrl: null,
      fetch: (async () => {
        throw new Error("should not fetch /models for minimax");
      }) as unknown as typeof fetch,
    });

    const configuredResult = await configured.read();
    expect(configuredResult.choosable).toBe(true);
    expect(configuredResult.models.length).toBeGreaterThan(1);
    expect(configuredResult.models.some((m) => m.id === "MiniMax-M2.7")).toBe(
      true,
    );
    const configuredAvailable = await configured.available();
    expect(configuredAvailable.listed).toBe(true);

    const unconfigured = createModelCatalogue({
      model: { provider: "minimax", defaultModel: "MiniMax-M2.7" },
      apiKey: async () => null,
      environment: {},
      capabilitiesUrl: null,
      fetch: (async () => {
        throw new Error("should not fetch /models for unconfigured minimax");
      }) as unknown as typeof fetch,
    });

    const unconfiguredResult = await unconfigured.read();
    expect(unconfiguredResult.choosable).toBe(false);
    expect(unconfiguredResult.models.map((m) => m.id)).toEqual([
      "MiniMax-M2.7",
    ]);
    const unconfiguredAvailable = await unconfigured.available();
    expect(unconfiguredAvailable.listed).toBe(false);
  });

  test("parseListing parses Together AI top-level JSON arrays and filters non-chat model types", () => {
    const togetherPayload = [
      {
        id: "meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8",
        display_name: "Llama 4 Maverick 17B",
        type: "chat",
        created: 1_743_000_000,
      },
      {
        id: "Qwen/Qwen3-235B-A22B-Instruct",
        display_name: "Qwen 3 235B",
        type: "language",
        created: 1_744_000_000,
      },
      {
        id: "togethercomputer/m2-bert-80M-32k-retrieval",
        display_name: "M2-BERT",
        type: "embedding",
        created: 1_700_000_000,
      },
      {
        id: "black-forest-labs/FLUX.1-schnell",
        display_name: "FLUX.1 Schnell",
        type: "image",
        created: 1_720_000_000,
      },
      {
        id: "meta-llama/Llama-Guard-3-11B-Vision-Turbo",
        type: "moderation",
      },
    ];

    const parsed = parseListing(togetherPayload, Date.now());
    expect(parsed).toHaveLength(5);

    const byId = new Map(parsed.map((entry) => [entry.id, entry]));
    expect(
      byId.get("meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8"),
    ).toMatchObject({
      label: "Llama 4 Maverick 17B",
      created: 1_743_000_000,
    });
    expect(
      byId.get("meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8")?.chat,
    ).toBeUndefined();
    expect(byId.get("Qwen/Qwen3-235B-A22B-Instruct")?.chat).toBeUndefined();
    expect(byId.get("togethercomputer/m2-bert-80M-32k-retrieval")?.chat).toBe(
      false,
    );
    expect(byId.get("black-forest-labs/FLUX.1-schnell")?.chat).toBe(false);
    expect(byId.get("meta-llama/Llama-Guard-3-11B-Vision-Turbo")?.chat).toBe(
      false,
    );
  });

  test("GET and PATCH /api/media/settings send Cache-Control: no-store", async () => {
    const vault = createFakeVault();
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/",
      createMediaSettingsRoutes({
        requireUser: async (c, next) => {
          c.set("actor", {
            id: "admin-1",
            email: "admin@example.com",
            name: "Admin",
            role: "admin",
          });
          await next();
        },
        store: createMemoryMediaSettingsStore(),
        credentialService: vault.credentialService,
        env: {},
      }),
    );

    const getRes = await app.request("/api/media/settings");
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("no-store");

    const patchRes = await app.request("/api/media/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        providerKey: { provider: "opencode", apiKey: "oc-media-route-secret" },
      }),
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.headers.get("cache-control")).toBe("no-store");
  });
});
