import { describe, expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import type { AuditEventInput, AuditStore } from "../../src/audit";
import type { AppVariables } from "../../src/auth/guards";
import {
  type CredentialAdminService,
  type CredentialStatus,
  type CredentialStatusReader,
  type CredentialStore,
  createCredentialAdminService,
  decryptSecret,
} from "../../src/credentials";
import { createGenerateImageTool } from "../../src/media/image-tool";
import {
  createMemoryMediaSettingsStore,
  parseMediaSettingsPatch,
  resolveMediaProviderStatuses,
  resolveTurnImageConfig,
} from "../../src/media/media-settings";
import { createMediaSettingsRoutes } from "../../src/media/routes";

// 32-byte AES-256 test key encoded as base64.
const TEST_ENCRYPTION_KEY = Buffer.from(
  "0123456789abcdef0123456789abcdef",
).toString("base64");

const SAMPLE_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02,
  0x00, 0x00, 0x00,
]);
const SAMPLE_PNG_B64 = Buffer.from(SAMPLE_PNG_BYTES).toString("base64");

type StoredCredRow = CredentialStatus & { encryptedValue: string };

function createFakeVault(): {
  rows: StoredCredRow[];
  auditEvents: AuditEventInput[];
  credentialService: CredentialAdminService;
  lookupSecret: (provider: string) => Promise<string | null>;
} {
  const rows: StoredCredRow[] = [];
  const auditEvents: AuditEventInput[] = [];
  let seq = 0;

  const store: CredentialStore & CredentialStatusReader = {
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
    list: async () =>
      rows.map(({ encryptedValue: _secret, ...status }) => status),
  };

  const auditStore: AuditStore = {
    insert: async (event) => {
      auditEvents.push(event);
    },
  };

  const credentialService = createCredentialAdminService(
    TEST_ENCRYPTION_KEY,
    store,
    auditStore,
  );

  const lookupSecret = async (provider: string) => {
    const live = rows.find(
      (r) =>
        r.kind === "model" && r.provider === provider && r.revokedAt === null,
    );
    if (!live) return null;
    return decryptSecret(TEST_ENCRYPTION_KEY, live.encryptedValue);
  };

  return { rows, auditEvents, credentialService, lookupSecret };
}

function buildTestApp(options: {
  role?: "admin" | "user";
  env?: Record<string, string | undefined>;
}) {
  const vault = createFakeVault();
  const store = createMemoryMediaSettingsStore();
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: "user-1",
      email: "builder@example.com",
      name: "Builder",
      role: options.role ?? "admin",
    });
    await next();
  };

  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/",
    createMediaSettingsRoutes({
      requireUser,
      store,
      credentialService: vault.credentialService,
      auditStore: {
        insert: async (event) => {
          vault.auditEvents.push(event);
        },
      },
      env: options.env ?? {},
    }),
  );

  return { app, vault, store };
}

describe("Media settings API & security invariants", () => {
  test("GET /api/media/settings returns all 6 providers with source status and NEVER leaks raw secrets", async () => {
    const { app } = buildTestApp({
      env: {
        OPENAI_API_KEY: "sk-env-super-secret-value",
        GEMINI_API_KEY: "AIza-env-secret-value",
      },
    });

    const response = await app.request("/api/media/settings");
    expect(response.status).toBe(200);
    const rawText = await response.text();
    expect(rawText).not.toContain("sk-env-super-secret-value");
    expect(rawText).not.toContain("AIza-env-secret-value");

    const body = JSON.parse(rawText) as {
      providers: Array<{ id: string; connected: boolean; source: string }>;
      image: {
        aspectRatio: string;
        resolution: string;
        maxImagesPerTurn: number;
      };
      voice: { provider: string; model: string; voice: string };
      canEdit: boolean;
    };

    expect(body.canEdit).toBe(true);
    expect(body.providers.map((p) => p.id)).toEqual([
      "anthropic",
      "openai",
      "google",
      "openrouter",
      "github-copilot",
      "opencode",
      "xai",
      "fal",
      "custom",
    ]);
    expect(body.providers.find((p) => p.id === "openai")).toMatchObject({
      connected: true,
      source: "env",
    });
    expect(body.providers.find((p) => p.id === "google")).toMatchObject({
      connected: true,
      source: "env",
    });
    expect(body.providers.find((p) => p.id === "fal")).toMatchObject({
      connected: false,
      source: "none",
    });
    expect(body.image).toMatchObject({
      aspectRatio: "1:1",
      resolution: "1K",
      maxImagesPerTurn: 4,
    });
    expect(body.voice).toMatchObject({
      provider: "openai",
      model: "gpt-live-1.2",
      voice: "marin",
    });
  });

  test("PATCH saves provider API key encrypted in Vault, updates status to vault, and never logs the secret", async () => {
    const { app, vault } = buildTestApp({ env: {} });
    const secret = "fal-super-secret-token-987654";

    const response = await app.request("/api/media/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        providerKey: { provider: "fal", apiKey: secret },
      }),
    });
    expect(response.status).toBe(200);
    const rawResponse = await response.text();
    expect(rawResponse).not.toContain(secret);

    const body = JSON.parse(rawResponse) as {
      providers: Array<{ id: string; connected: boolean; source: string }>;
    };
    expect(body.providers.find((p) => p.id === "fal")).toMatchObject({
      connected: true,
      source: "vault",
    });

    // Stored row is encrypted at rest and decrypts back to the secret.
    expect(vault.rows).toHaveLength(1);
    expect(vault.rows[0]?.keyId).toBe("fal-api-key");
    expect(vault.rows[0]?.encryptedValue).not.toContain(secret);
    expect(await vault.lookupSecret("fal")).toBe(secret);

    // Audit trail contains zero secret material.
    expect(JSON.stringify(vault.auditEvents)).not.toContain(secret);
    expect(
      vault.auditEvents.some((e) => e.eventType === "credential.created"),
    ).toBe(true);
  });

  test("PATCH enforces maxImagesPerTurn bounds (1..8) and SSRF guard on customBaseUrl", async () => {
    const { app } = buildTestApp({ env: {} });

    // Out-of-bounds maxImagesPerTurn rejected.
    for (const invalidCap of [0, -1, 9, 2.5, "4"]) {
      const res = await app.request("/api/media/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ image: { maxImagesPerTurn: invalidCap } }),
      });
      expect(res.status).toBe(400);
    }

    // Cloud metadata SSRF hosts rejected on customBaseUrl.
    for (const blockedUrl of [
      "http://169.254.169.254/v1",
      "http://metadata.google.internal/v1",
      "http://[::ffff:169.254.169.254]/v1",
      "ftp://images.example.com/v1",
    ]) {
      const res = await app.request("/api/media/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ image: { customBaseUrl: blockedUrl } }),
      });
      expect(res.status).toBe(400);
    }

    // Valid image + voice update persists cleanly.
    const okRes = await app.request("/api/media/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        image: {
          provider: "custom",
          model: "flux-local",
          aspectRatio: "16:9",
          resolution: "2K",
          maxImagesPerTurn: 6,
          customBaseUrl: "http://localhost:8188/v1",
        },
        voice: {
          voice: "coral",
        },
      }),
    });
    expect(okRes.status).toBe(200);
    const updated = (await okRes.json()) as {
      image: Record<string, unknown>;
      voice: Record<string, unknown>;
      providers: Array<{ id: string; connected: boolean }>;
    };
    expect(updated.image).toEqual({
      provider: "custom",
      model: "flux-local",
      aspectRatio: "16:9",
      resolution: "2K",
      maxImagesPerTurn: 6,
      customBaseUrl: "http://localhost:8188/v1",
    });
    expect(updated.voice).toMatchObject({ voice: "coral" });
    expect(updated.providers.find((p) => p.id === "custom")?.connected).toBe(
      true,
    );
  });

  test("non-admin users can read GET /api/media/settings (canEdit: false) but are denied PATCH (403)", async () => {
    const { app } = buildTestApp({ role: "user" });
    const getRes = await app.request("/api/media/settings");
    expect(getRes.status).toBe(200);
    expect(((await getRes.json()) as { canEdit: boolean }).canEdit).toBe(false);

    const patchRes = await app.request("/api/media/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ image: { aspectRatio: "16:9" } }),
    });
    expect(patchRes.status).toBe(403);
  });

  test("workspace defaults and per-Bot overrides flow directly into resolveImageProvider and createGenerateImageTool", async () => {
    const { vault } = buildTestApp({ env: {} });
    await vault.credentialService.create({
      kind: "model",
      provider: "google",
      keyId: "google-api-key",
      metadata: { source: "test" },
      plaintext: "goog-vault-key",
    });
    await vault.credentialService.create({
      kind: "model",
      provider: "xai",
      keyId: "xai-api-key",
      metadata: { source: "test" },
      plaintext: "xai-vault-key",
    });

    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};

    const resolvedWorkspace = await resolveTurnImageConfig({
      workspaceImage: {
        provider: "google",
        model: "gemini-3.1-flash-image",
        aspectRatio: "16:9",
        resolution: "2K",
        maxImagesPerTurn: 2,
        customBaseUrl: null,
      },
      env: {},
      lookupSecret: vault.lookupSecret,
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: "image/png",
                        data: SAMPLE_PNG_B64,
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    expect(resolvedWorkspace).not.toBeNull();
    expect(resolvedWorkspace?.provider.id).toBe("google");
    expect(resolvedWorkspace?.provider.model).toBe("gemini-3.1-flash-image");
    expect(resolvedWorkspace?.maxImagesPerTurn).toBe(2);

    const tool = createGenerateImageTool({
      provider: resolvedWorkspace!.provider,
      defaultAspectRatio: resolvedWorkspace!.defaultAspectRatio,
      defaultResolution: resolvedWorkspace!.defaultResolution,
      maxImagesPerTurn: resolvedWorkspace!.maxImagesPerTurn,
      loadReferenceAttachment: async () => null,
      saveAttachment: async ({ filename, bytes }) => ({
        id: "11111111-1111-4111-8111-111111111111",
        url: "/api/attachments/11111111-1111-4111-8111-111111111111",
        name: filename,
        mimeType: "image/png",
        sizeBytes: bytes.byteLength,
      }),
    });

    // First two calls succeed with workspace defaults (16:9, 2K); 3rd hits maxImagesPerTurn = 2.
    const r1 = JSON.parse(await tool.execute({ prompt: "Alpine cabin" }));
    const r2 = JSON.parse(await tool.execute({ prompt: "Ocean pier" }));
    const r3 = JSON.parse(await tool.execute({ prompt: "Desert dune" }));
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(false);
    expect(r3.error).toContain("maximum 2 images per turn");
    expect(seenUrl).toContain("gemini-3.1-flash-image:generateContent");
    expect(seenBody.generationConfig).toEqual({
      responseModalities: ["IMAGE"],
      imageConfig: { aspectRatio: "16:9", imageSize: "2K" },
    });

    // Per-Bot pin overrides workspace provider cleanly without leaking Google's model ID to xAI.
    const resolvedBotPin = await resolveTurnImageConfig({
      workspaceImage: {
        provider: "google",
        model: "gemini-3.1-flash-image",
        aspectRatio: "1:1",
        resolution: "1K",
        maxImagesPerTurn: 4,
        customBaseUrl: null,
      },
      botOverride: {
        imageProvider: "xai",
        imageModel: null,
      },
      env: {},
      lookupSecret: vault.lookupSecret,
    });
    expect(resolvedBotPin?.provider.id).toBe("xai");
    expect(resolvedBotPin?.provider.model).toBe("grok-imagine-image-2.0");
  });

  test("parseMediaSettingsPatch rejects empty patches and invalid enums", () => {
    expect(parseMediaSettingsPatch({}).ok).toBe(false);
    expect(parseMediaSettingsPatch({ image: { aspectRatio: "21:9" } }).ok).toBe(
      false,
    );
    expect(parseMediaSettingsPatch({ image: { resolution: "8K" } }).ok).toBe(
      false,
    );
    expect(
      parseMediaSettingsPatch({
        providerKey: { provider: "unknown", apiKey: "abc" },
      }).ok,
    ).toBe(false);
  });

  test("resolveMediaProviderStatuses prioritizes vault over env", () => {
    const statuses = resolveMediaProviderStatuses({
      credentials: [
        {
          id: "c1",
          kind: "model",
          provider: "openai",
          keyId: "openai-api-key",
          metadata: {},
          revokedAt: null,
        },
      ],
      env: { OPENAI_API_KEY: "sk-env" },
      imageSettings: {
        provider: null,
        model: null,
        aspectRatio: "1:1",
        resolution: "1K",
        maxImagesPerTurn: 4,
        customBaseUrl: null,
      },
    });
    expect(statuses.find((s) => s.id === "openai")).toMatchObject({
      connected: true,
      source: "vault",
    });
  });
});
