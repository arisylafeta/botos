import { describe, expect, test } from "bun:test";
import type {
  OAuthCredentials,
  OAuthProviderInterface,
} from "@mariozechner/pi-ai";
import { Hono, type MiddlewareHandler } from "hono";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "../src/chat/types";
import {
  type CredentialAdminService,
  type CredentialSecretReader,
  type CredentialStatus,
  type CredentialStatusReader,
  type CredentialStore,
  createCredentialAdminService,
  decryptSecret,
} from "../src/credentials";
import {
  createWebProviderOAuthRoutes,
  createWebProviderOAuthService,
  GOOGLE_WEB_OAUTH_SCOPES,
  hasRequiredGoogleGeminiScope,
  PROVIDER_OAUTH_BROADCAST_CHANNEL,
  PROVIDER_OAUTH_COMPLETE_MESSAGE_TYPE,
  pkceChallengeS256,
  validateEnterpriseDomain,
  validateHttpsAuthorizationUrl,
  WebProviderOAuthError,
  type WebProviderOAuthVault,
} from "../src/provider-oauth-web";

const TEST_ENCRYPTION_KEY = Buffer.from(
  "0123456789abcdef0123456789abcdef",
).toString("base64");

type StoredRow = CredentialStatus & { encryptedValue: string };

function createFakeVault(): {
  rows: StoredRow[];
  auditEvents: AuditEventInput[];
  vault: WebProviderOAuthVault;
  credentialService: CredentialAdminService;
} {
  const rows: StoredRow[] = [];
  const auditEvents: AuditEventInput[] = [];
  let seq = 0;

  const store: CredentialStore &
    CredentialSecretReader &
    CredentialStatusReader = {
    create: async (value) => {
      seq += 1;
      const row: StoredRow = {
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
      if (!row) throw new Error("Credential not found or revoked");
      row.encryptedValue = encryptedValue;
    },
    rotate: async (input) => {
      const prev = rows.find(
        (r) => r.id === input.previousCredentialId && r.revokedAt === null,
      );
      if (!prev) throw new Error("Previous credential not found");
      prev.revokedAt = new Date();
      seq += 1;
      const row: StoredRow = {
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
      if (!row) throw new Error("Not found");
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
    readSecret: async (id) => {
      const found = rows.find((r) => r.id === id);
      return found
        ? { encryptedValue: found.encryptedValue, revokedAt: found.revokedAt }
        : null;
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

  return { rows, auditEvents, vault: store, credentialService };
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${encode({ alg: "RS256", typ: "JWT" })}.${encode(payload)}.sig`;
}

function buildTestHarness(options: {
  actor?: { id: string; email: string; role: "admin" | "user" } | null;
  env?: Record<string, string | undefined>;
  publicUrl?: string;
  appUrl?: string;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  piProviders?: Record<string, OAuthProviderInterface>;
}) {
  const fake = createFakeVault();
  let currentActor =
    options.actor === undefined
      ? { id: "admin-1", email: "ari@example.com", role: "admin" as const }
      : options.actor;

  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    if (!currentActor) {
      return context.json({ error: "Authentication required." }, 401);
    }
    context.set("actor", {
      id: currentActor.id,
      email: currentActor.email,
      role: currentActor.role,
    });
    await next();
  };

  const service = createWebProviderOAuthService({
    encryptionKey: TEST_ENCRYPTION_KEY,
    vault: fake.vault,
    credentialService: fake.credentialService,
    publicUrl: options.publicUrl ?? "https://bots.example.com",
    appUrl: options.appUrl ?? "https://bots.example.com",
    env: options.env ?? {
      GOOGLE_OAUTH_CLIENT_ID: "google-client-id-123",
      GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret-456",
    },
    fetch: options.fetch,
    now: options.now,
    ...(options.piProviders
      ? { getPiOAuthProvider: (id) => options.piProviders?.[id] }
      : {}),
  });

  const app = new Hono<{ Variables: AppVariables }>();
  app.route("/", createWebProviderOAuthRoutes({ requireUser, service }));

  return {
    app,
    service,
    ...fake,
    setActor: (
      actor: { id: string; email: string; role: "admin" | "user" } | null,
    ) => {
      currentActor = actor;
    },
  };
}

describe("Web-native Model Provider OAuth — Google Gemini", () => {
  test("status reports availability, respects dedicated override, and never mixes mismatched pairs", async () => {
    const shared = buildTestHarness({
      env: {
        GOOGLE_OAUTH_CLIENT_ID: "shared-id",
        GOOGLE_OAUTH_CLIENT_SECRET: "shared-secret",
      },
    });
    const res1 = await shared.app.request("/api/providers/oauth/status");
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      providers: Record<string, { available: boolean; connected: boolean }>;
    };
    expect(body1.providers.google).toMatchObject({
      available: true,
      connected: false,
    });
    expect(body1.providers.openrouter).toMatchObject({
      available: true,
      connected: false,
    });

    // Dedicated ID without dedicated secret must NOT fall back to shared secret.
    const mismatched = buildTestHarness({
      env: {
        SUPABOTS_GOOGLE_MODEL_OAUTH_CLIENT_ID: "dedicated-id-only",
        GOOGLE_OAUTH_CLIENT_ID: "shared-id",
        GOOGLE_OAUTH_CLIENT_SECRET: "shared-secret",
      },
    });
    const res2 = await mismatched.app.request("/api/providers/oauth/status");
    const body2 = (await res2.json()) as {
      providers: Record<string, { available: boolean }>;
    };
    expect(body2.providers.google?.available).toBe(false);
  });

  test("enforces authentication (401), admin RBAC (403), and CSRF header (403) on mutations", async () => {
    const h = buildTestHarness({});

    // Unauthenticated
    h.setActor(null);
    expect(
      (
        await h.app.request("/api/providers/oauth/google/start", {
          method: "POST",
          headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
        })
      ).status,
    ).toBe(401);

    // Non-admin user (M1: status endpoint MUST also require admin!)
    h.setActor({ id: "user-1", email: "user@example.com", role: "user" });
    expect((await h.app.request("/api/providers/oauth/status")).status).toBe(
      403,
    );
    expect(
      (
        await h.app.request("/api/providers/oauth/google/start", {
          method: "POST",
          headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await h.app.request("/api/providers/oauth/google", {
          method: "DELETE",
          headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
        })
      ).status,
    ).toBe(403);

    // Admin without CSRF header
    h.setActor({ id: "admin-1", email: "ari@example.com", role: "admin" });
    expect(
      (
        await h.app.request("/api/providers/oauth/google/start", {
          method: "POST",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await h.app.request("/api/providers/oauth/google", {
          method: "DELETE",
        })
      ).status,
    ).toBe(403);
  });

  test("full PKCE start -> callback -> encrypted vault storage -> popup HTML -> status -> disconnect", async () => {
    let capturedTokenBody: URLSearchParams | null = null;
    let revokedToken: string | null = null;
    const clock = 1_700_000_000_000;

    const h = buildTestHarness({
      now: () => clock,
      env: {
        SUPABOTS_GOOGLE_MODEL_OAUTH_CLIENT_ID: "model-google-client-id",
        SUPABOTS_GOOGLE_MODEL_OAUTH_CLIENT_SECRET: "model-google-secret",
        SUPABOTS_GOOGLE_MODEL_OAUTH_QUOTA_PROJECT: "my-gcp-project",
      },
      fetch: async (input, init) => {
        const url = String(input);
        if (url === "https://oauth2.googleapis.com/token") {
          capturedTokenBody = new URLSearchParams(String(init?.body ?? ""));
          return Response.json({
            access_token: "ya29.fresh-google-access-token",
            refresh_token: "1//super-secret-refresh-token",
            expires_in: 3600,
            token_type: "Bearer",
            scope: GOOGLE_WEB_OAUTH_SCOPES.join(" "),
            id_token: makeFakeJwt({ email: "ari@supabots.dev" }),
          });
        }
        if (url === "https://oauth2.googleapis.com/revoke") {
          const params = new URLSearchParams(String(init?.body ?? ""));
          revokedToken = params.get("token");
          return new Response(null, { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
    });

    // 1. Start OAuth flow
    const startRes = await h.app.request("/api/providers/oauth/google/start", {
      method: "POST",
      headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
    });
    expect(startRes.status).toBe(200);
    const { authorizationUrl } = (await startRes.json()) as {
      flow: string;
      authorizationUrl: string;
    };

    const parsed = new URL(authorizationUrl);
    expect(parsed.origin + parsed.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(parsed.searchParams.get("client_id")).toBe("model-google-client-id");
    expect(parsed.searchParams.get("redirect_uri")).toBe(
      "https://bots.example.com/api/providers/oauth/google/callback",
    );
    expect(parsed.searchParams.get("response_type")).toBe("code");
    expect(parsed.searchParams.get("access_type")).toBe("offline");
    expect(parsed.searchParams.get("prompt")).toBe("consent");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.get("scope")).toBe(
      GOOGLE_WEB_OAUTH_SCOPES.join(" "),
    );
    const state = parsed.searchParams.get("state")!;
    const challenge = parsed.searchParams.get("code_challenge")!;
    expect(state.length).toBeGreaterThanOrEqual(32);
    expect(challenge.length).toBeGreaterThanOrEqual(32);

    // 2. Callback with valid state & code
    const cbRes = await h.app.request(
      `/api/providers/oauth/google/callback?code=auth-code-xyz&state=${encodeURIComponent(state)}`,
    );
    expect(cbRes.status).toBe(200);
    expect(cbRes.headers.get("content-type")).toContain("text/html");
    expect(cbRes.headers.get("cache-control")).toBe("no-store");

    const html = await cbRes.text();
    expect(html).toContain(PROVIDER_OAUTH_COMPLETE_MESSAGE_TYPE);
    expect(html).toContain(PROVIDER_OAUTH_BROADCAST_CHANNEL);
    expect(html).toContain("window.close()");
    // M7: Callback HTML must always attempt window.close() unconditionally before any redirect fallback.
    const closeIdx = html.indexOf("window.close()");
    const redirectIdx = html.indexOf("window.location.replace");
    expect(closeIdx).toBeGreaterThan(-1);
    expect(redirectIdx).toBeGreaterThan(closeIdx);
    expect(html).toContain("https://bots.example.com/settings/models");
    expect(html).toContain("ari@supabots.dev");
    // Secrets must NEVER appear in callback HTML
    expect(html).not.toContain("ya29.fresh-google-access-token");
    expect(html).not.toContain("1//super-secret-refresh-token");

    // 3. PKCE S256 verifier verified
    expect(capturedTokenBody).not.toBeNull();
    const verifier = capturedTokenBody!.get("code_verifier")!;
    expect(pkceChallengeS256(verifier)).toBe(challenge);
    expect(capturedTokenBody!.get("client_secret")).toBe("model-google-secret");

    // 4. Encrypted at rest in Vault, zero plaintext in ciphertext or metadata
    expect(h.rows).toHaveLength(1);
    const stored = h.rows[0]!;
    expect(stored.kind).toBe("model");
    expect(stored.provider).toBe("google");
    expect(stored.keyId).toBe("google-oauth");
    expect(stored.encryptedValue).not.toContain(
      "ya29.fresh-google-access-token",
    );
    expect(stored.encryptedValue).not.toContain(
      "1//super-secret-refresh-token",
    );
    expect(JSON.stringify(stored.metadata)).not.toContain(
      "ya29.fresh-google-access-token",
    );
    expect(JSON.stringify(stored.metadata)).not.toContain(
      "1//super-secret-refresh-token",
    );
    expect(stored.metadata).toMatchObject({
      source: "web_oauth",
      authType: "oauth",
      email: "ari@supabots.dev",
      quotaProject: "my-gcp-project",
    });

    const decrypted = JSON.parse(
      await decryptSecret(TEST_ENCRYPTION_KEY, stored.encryptedValue),
    );
    expect(decrypted).toMatchObject({
      version: 1,
      provider: "google",
      accessToken: "ya29.fresh-google-access-token",
      refreshToken: "1//super-secret-refresh-token",
      email: "ari@supabots.dev",
      quotaProject: "my-gcp-project",
    });

    // 5. State is single-use: replay is rejected with 400
    const replayRes = await h.app.request(
      `/api/providers/oauth/google/callback?code=auth-code-xyz&state=${encodeURIComponent(state)}`,
    );
    expect(replayRes.status).toBe(400);

    // 6. Status endpoint reports connected + email + expiresAt (never tokens)
    const statusRes = await h.app.request("/api/providers/oauth/status");
    const statusText = await statusRes.text();
    expect(statusText).not.toContain("ya29.fresh-google-access-token");
    expect(statusText).not.toContain("1//super-secret-refresh-token");
    const statusBody = JSON.parse(statusText) as {
      providers: {
        google: {
          available: boolean;
          connected: boolean;
          email?: string;
          expiresAt?: string;
        };
      };
    };
    expect(statusBody.providers.google).toMatchObject({
      available: true,
      connected: true,
      email: "ari@supabots.dev",
    });
    expect(statusBody.providers.google.expiresAt).toBe(
      new Date(clock + 3600 * 1000).toISOString(),
    );

    // 7. Disconnect revokes remotely (best-effort) + revokes in Vault
    const delRes = await h.app.request("/api/providers/oauth/google", {
      method: "DELETE",
      headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
    });
    expect(delRes.status).toBe(200);
    expect(revokedToken).toBe("1//super-secret-refresh-token");
    expect(h.rows[0]?.revokedAt).not.toBeNull();
    expect(await h.service.resolveAccessToken("google")).toBeNull();
  });

  test("rejects callback when actor or organization does not match state owner, or state expired", async () => {
    let clock = 1_700_000_000_000;
    const h = buildTestHarness({ now: () => clock });

    // Wrong actor
    const start1 = await h.app.request("/api/providers/oauth/google/start", {
      method: "POST",
      headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
    });
    const state1 = new URL(
      ((await start1.json()) as { authorizationUrl: string }).authorizationUrl,
    ).searchParams.get("state")!;
    h.setActor({ id: "admin-2", email: "other@example.com", role: "admin" });
    const cb1 = await h.app.request(
      `/api/providers/oauth/google/callback?code=c&state=${encodeURIComponent(state1)}`,
    );
    expect(cb1.status).toBe(400);

    // Expired (> 10 min)
    h.setActor({ id: "admin-1", email: "ari@example.com", role: "admin" });
    const start2 = await h.app.request("/api/providers/oauth/google/start", {
      method: "POST",
      headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
    });
    const state2 = new URL(
      ((await start2.json()) as { authorizationUrl: string }).authorizationUrl,
    ).searchParams.get("state")!;
    clock += 11 * 60_000;
    const cb2 = await h.app.request(
      `/api/providers/oauth/google/callback?code=c&state=${encodeURIComponent(state2)}`,
    );
    expect(cb2.status).toBe(400);
  });

  test("auto-refreshes expiring Google token and serializes concurrent refreshes with promise lock", async () => {
    let clock = 1_700_000_000_000;
    let refreshHits = 0;

    const h = buildTestHarness({
      now: () => clock,
      fetch: async (input, init) => {
        const url = String(input);
        if (url === "https://oauth2.googleapis.com/token") {
          const params = new URLSearchParams(String(init?.body ?? ""));
          if (params.get("grant_type") === "authorization_code") {
            return Response.json({
              access_token: "ya29.initial-token",
              refresh_token: "1//refresh-token-v1",
              expires_in: 3600,
              token_type: "Bearer",
            });
          }
          if (params.get("grant_type") === "refresh_token") {
            refreshHits += 1;
            await new Promise((r) => setTimeout(r, 25));
            return Response.json({
              access_token: `ya29.refreshed-token-${refreshHits}`,
              expires_in: 3600,
              token_type: "Bearer",
            });
          }
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
    });

    const startRes = await h.app.request("/api/providers/oauth/google/start", {
      method: "POST",
      headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
    });
    const state = new URL(
      ((await startRes.json()) as { authorizationUrl: string })
        .authorizationUrl,
    ).searchParams.get("state")!;
    await h.app.request(
      `/api/providers/oauth/google/callback?code=c1&state=${encodeURIComponent(state)}`,
    );

    // Unexpired (> 2 min left): zero refresh calls
    const fresh = await h.service.resolveAccessToken("google");
    expect(fresh?.accessToken).toBe("ya29.initial-token");
    expect(refreshHits).toBe(0);

    // Advance to 90s before expiry (< 2 min leeway): 5 concurrent calls trigger ONLY 1 refresh!
    clock += 3510 * 1000;
    const results = await Promise.all([
      h.service.resolveAccessToken("google"),
      h.service.resolveAccessToken("google"),
      h.service.resolveAccessToken("google"),
      h.service.resolveAccessToken("google"),
      h.service.resolveAccessToken("google"),
    ]);
    expect(refreshHits).toBe(1);
    for (const r of results) {
      expect(r?.accessToken).toBe("ya29.refreshed-token-1");
    }

    // Updated ciphertext in place (still 1 row, updated secret)
    expect(h.rows).toHaveLength(1);
    const decrypted = JSON.parse(
      await decryptSecret(TEST_ENCRYPTION_KEY, h.rows[0]!.encryptedValue),
    );
    expect(decrypted.accessToken).toBe("ya29.refreshed-token-1");
    expect(decrypted.refreshToken).toBe("1//refresh-token-v1");
  });

  test("requests official Google Gemini OAuth scopes in authorization URL and rejects callbacks missing Gemini scopes", async () => {
    expect(
      hasRequiredGoogleGeminiScope(
        "openid email https://www.googleapis.com/auth/cloud-platform",
      ),
    ).toBe(true);
    expect(
      hasRequiredGoogleGeminiScope(
        "openid email https://www.googleapis.com/auth/generative-language.retriever",
      ),
    ).toBe(true);
    expect(hasRequiredGoogleGeminiScope("openid email")).toBe(false);

    const h = buildTestHarness({
      fetch: async (input) => {
        if (String(input) === "https://oauth2.googleapis.com/token") {
          return Response.json({
            access_token: "ya29.only-openid-token",
            refresh_token: "1//only-openid-refresh",
            expires_in: 3600,
            token_type: "Bearer",
            // User unchecked Gemini / Cloud Platform scopes on Google's granular consent screen
            scope: "openid email",
          });
        }
        throw new Error(`Unexpected fetch: ${String(input)}`);
      },
    });

    const startRes = await h.app.request("/api/providers/oauth/google/start", {
      method: "POST",
      headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
    });
    expect(startRes.status).toBe(200);
    const { authorizationUrl } = (await startRes.json()) as {
      authorizationUrl: string;
    };
    const parsed = new URL(authorizationUrl);
    const requestedScopes = (parsed.searchParams.get("scope") ?? "").split(
      /\s+/,
    );
    expect(requestedScopes).toContain(
      "https://www.googleapis.com/auth/generative-language.retriever",
    );
    expect(requestedScopes).toContain(
      "https://www.googleapis.com/auth/cloud-platform",
    );
    expect(requestedScopes).toContain("openid");
    expect(requestedScopes).toContain("email");

    const state = parsed.searchParams.get("state")!;
    const cbRes = await h.app.request(
      `/api/providers/oauth/google/callback?code=c-missing-scope&state=${encodeURIComponent(state)}`,
    );
    expect(cbRes.status).toBe(400);
    expect(await cbRes.text()).toContain("did not grant Gemini API access");
    expect(h.rows).toHaveLength(0);
  });

  test("falls back to current env quotaProject for existing Google OAuth tokens without requiring reconnect", async () => {
    const env: Record<string, string | undefined> = {
      GOOGLE_OAUTH_CLIENT_ID: "shared-id",
      GOOGLE_OAUTH_CLIENT_SECRET: "shared-secret",
    };
    const h = buildTestHarness({
      env,
      fetch: async (input) => {
        if (String(input) === "https://oauth2.googleapis.com/token") {
          return Response.json({
            access_token: "ya29.no-quota-initially",
            refresh_token: "1//refresh-no-quota",
            expires_in: 3600,
            token_type: "Bearer",
            scope: GOOGLE_WEB_OAUTH_SCOPES.join(" "),
          });
        }
        throw new Error(`Unexpected fetch: ${String(input)}`);
      },
    });

    const startRes = await h.app.request("/api/providers/oauth/google/start", {
      method: "POST",
      headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
    });
    const state = new URL(
      ((await startRes.json()) as { authorizationUrl: string })
        .authorizationUrl,
    ).searchParams.get("state")!;
    const cbRes = await h.app.request(
      `/api/providers/oauth/google/callback?code=c-no-quota&state=${encodeURIComponent(state)}`,
    );
    expect(cbRes.status).toBe(200);
    expect((await h.service.resolveAccessToken("google"))?.quotaProject).toBe(
      undefined,
    );

    // Operator configures quota project later — takes effect without reconnect.
    env.SUPABOTS_GOOGLE_MODEL_OAUTH_QUOTA_PROJECT = "late-gcp-project";
    expect((await h.service.resolveAccessToken("google"))?.quotaProject).toBe(
      "late-gcp-project",
    );
    const statusRes = await h.app.request("/api/providers/oauth/status");
    const statusBody = (await statusRes.json()) as {
      providers: { google: { quotaProject?: string } };
    };
    expect(statusBody.providers.google.quotaProject).toBe("late-gcp-project");
  });
});

describe("Web-native Model Provider OAuth — OpenRouter PKCE (zero secret)", () => {
  test("completes 1-click PKCE popup flow and resolves minted API key", async () => {
    let capturedBody: Record<string, unknown> | null = null;
    const h = buildTestHarness({
      env: {}, // Zero client secret needed!
      fetch: async (input, init) => {
        expect(String(input)).toBe("https://openrouter.ai/api/v1/auth/keys");
        capturedBody = JSON.parse(String(init?.body ?? "{}"));
        return Response.json({ key: "sk-or-v1-minted-key-999" });
      },
    });

    const startRes = await h.app.request(
      "/api/providers/oauth/openrouter/start",
      {
        method: "POST",
        headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
      },
    );
    expect(startRes.status).toBe(200);
    const { authorizationUrl } = (await startRes.json()) as {
      flow: string;
      authorizationUrl: string;
    };
    const parsed = new URL(authorizationUrl);
    expect(parsed.origin + parsed.pathname).toBe("https://openrouter.ai/auth");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    const callbackUrl = new URL(parsed.searchParams.get("callback_url")!);
    const state = callbackUrl.searchParams.get("state")!;
    const challenge = parsed.searchParams.get("code_challenge")!;

    const cbRes = await h.app.request(
      `/api/providers/oauth/openrouter/callback?state=${encodeURIComponent(state)}&code=or-code-123`,
    );
    expect(cbRes.status).toBe(200);
    expect(capturedBody?.code).toBe("or-code-123");
    expect(pkceChallengeS256(String(capturedBody?.code_verifier))).toBe(
      challenge,
    );

    const resolved = await h.service.resolveAccessToken("openrouter");
    expect(resolved?.accessToken).toBe("sk-or-v1-minted-key-999");
  });
});

describe("Pi OAuth Relay Pipe — GitHub Copilot, OpenAI Codex, Anthropic", () => {
  test("github-copilot device-code flow polls to connected, encrypts credentials, and refreshes", async () => {
    let finishDevice!: (creds: OAuthCredentials) => void;
    let refreshCount = 0;
    const clock = 1_700_000_000_000;

    const fakeCopilot: OAuthProviderInterface = {
      id: "github-copilot",
      name: "GitHub Copilot",
      async login(callbacks) {
        const domain = await callbacks.onPrompt({
          message: "GitHub Enterprise URL/domain",
          allowEmpty: true,
        });
        expect(domain).toBe("");
        callbacks.onAuth({
          url: "https://github.com/login/device",
          instructions: "Enter code: ABCD-1234",
        });
        return new Promise<OAuthCredentials>((resolve) => {
          finishDevice = resolve;
        });
      },
      async refreshToken(creds) {
        refreshCount += 1;
        return {
          ...creds,
          access: `copilot-refreshed-${refreshCount}`,
          expires: clock + 3600_000,
        };
      },
      getApiKey: (creds) => creds.access,
    };

    const h = buildTestHarness({
      now: () => clock,
      piProviders: { "github-copilot": fakeCopilot },
    });

    const startRes = await h.app.request(
      "/api/providers/oauth/github-copilot/start",
      {
        method: "POST",
        headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
      },
    );
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as {
      flow: string;
      sessionId: string;
      authorizationUrl: string;
      userCode: string;
    };
    expect(started.flow).toBe("device");
    expect(started.authorizationUrl).toBe("https://github.com/login/device");
    expect(started.userCode).toBe("ABCD-1234");

    // Different admin cannot read another admin's session
    h.setActor({ id: "admin-2", email: "other@example.com", role: "admin" });
    expect(
      (
        await h.app.request(
          `/api/providers/oauth/sessions/${started.sessionId}`,
        )
      ).status,
    ).toBe(404);

    // Owner polls while waiting
    h.setActor({ id: "admin-1", email: "ari@example.com", role: "admin" });
    const poll1 = await h.app.request(
      `/api/providers/oauth/sessions/${started.sessionId}`,
    );
    expect(((await poll1.json()) as { status: string }).status).toBe("waiting");

    // Device authorization succeeds
    finishDevice({
      refresh: "gho_secret_refresh",
      access: "copilot-initial-token",
      expires: clock + 60_000, // < 2 min so next resolve triggers refresh!
    });
    await new Promise((r) => setTimeout(r, 20));

    const poll2 = await h.app.request(
      `/api/providers/oauth/sessions/${started.sessionId}`,
    );
    expect(((await poll2.json()) as { status: string }).status).toBe(
      "connected",
    );

    // Encrypted in Vault
    expect(h.rows[0]?.encryptedValue).not.toContain("copilot-initial-token");
    expect(h.rows[0]?.encryptedValue).not.toContain("gho_secret_refresh");

    // Auto-refreshes expiring credentials via piProvider.refreshToken
    const resolved = await h.service.resolveAccessToken("github-copilot");
    expect(refreshCount).toBe(1);
    expect(resolved?.accessToken).toBe("copilot-refreshed-1");
    h.service.dispose();
  });

  test("openai-codex and anthropic manual-code relay resolves onManualCodeInput and aborts cleanly on cancel", async () => {
    let codexReceivedInput: string | null = null;
    let anthropicAborted = false;

    const fakeCodex: OAuthProviderInterface = {
      id: "openai-codex",
      name: "ChatGPT Plus/Pro",
      usesCallbackServer: true,
      async login(callbacks) {
        callbacks.onAuth({
          url: "https://auth.openai.com/oauth/authorize?state=xyz",
          instructions: "Paste redirect URL",
        });
        const pasted = await callbacks.onManualCodeInput!();
        codexReceivedInput = pasted;
        return {
          refresh: "codex-refresh-1",
          access: "codex-access-1",
          expires: Date.now() + 3600_000,
          accountId: "acct-1",
        };
      },
      async refreshToken(creds) {
        return creds;
      },
      getApiKey: (creds) => creds.access,
    };

    const fakeAnthropic: OAuthProviderInterface = {
      id: "anthropic",
      name: "Anthropic (Claude Pro/Max)",
      usesCallbackServer: true,
      async login(callbacks) {
        callbacks.onAuth({
          url: "https://claude.ai/oauth/authorize?state=abc",
          instructions: "Paste redirect URL",
        });
        callbacks.signal?.addEventListener("abort", () => {
          anthropicAborted = true;
        });
        await callbacks.onManualCodeInput!();
        return {
          refresh: "ant-r",
          access: "sk-ant-oat01-a",
          expires: Date.now() + 3600_000,
        };
      },
      async refreshToken(creds) {
        return creds;
      },
      getApiKey: (creds) => creds.access,
    };

    const h = buildTestHarness({
      piProviders: {
        "openai-codex": fakeCodex,
        anthropic: fakeAnthropic,
      },
    });

    // OpenAI Codex manual-code flow
    const startCodex = await h.app.request(
      "/api/providers/oauth/openai-codex/start",
      {
        method: "POST",
        headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
      },
    );
    expect(startCodex.status).toBe(200);
    const codexSession = (await startCodex.json()) as {
      flow: string;
      sessionId: string;
    };
    expect(codexSession.flow).toBe("manual-code");

    const submitRes = await h.app.request(
      `/api/providers/oauth/sessions/${codexSession.sessionId}/code`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
        },
        body: JSON.stringify({
          code: "http://localhost:1455/auth/callback?code=codex_123&state=xyz",
        }),
      },
    );
    expect(submitRes.status).toBe(200);
    expect(((await submitRes.json()) as { status: string }).status).toBe(
      "connected",
    );
    expect(codexReceivedInput).toBe(
      "http://localhost:1455/auth/callback?code=codex_123&state=xyz",
    );
    expect(
      (await h.service.resolveAccessToken("openai-codex"))?.accessToken,
    ).toBe("codex-access-1");

    // Anthropic cancel aborts AbortController cleanly
    const startAnt = await h.app.request(
      "/api/providers/oauth/anthropic/start",
      {
        method: "POST",
        headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
      },
    );
    const antSession = (await startAnt.json()) as { sessionId: string };
    const cancelRes = await h.app.request(
      `/api/providers/oauth/sessions/${antSession.sessionId}`,
      {
        method: "DELETE",
        headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
      },
    );
    expect(cancelRes.status).toBe(200);
    expect(anthropicAborted).toBe(true);
    h.service.dispose();
  });

  test("M5: cancels and drains stale waiting session for the same provider before starting a new login", async () => {
    const lifecycle: string[] = [];
    let attempt = 0;

    const fakeAnthropic: OAuthProviderInterface = {
      id: "anthropic",
      name: "Anthropic",
      usesCallbackServer: true,
      async login(callbacks) {
        attempt += 1;
        const myAttempt = attempt;
        lifecycle.push(`start:${myAttempt}`);
        callbacks.onAuth({
          url: `https://claude.ai/oauth/authorize?attempt=${myAttempt}`,
        });
        try {
          await callbacks.onManualCodeInput!();
        } finally {
          // Simulate releasing fixed callback server port 53692 asynchronously
          await new Promise((r) => setTimeout(r, 15));
          lifecycle.push(`cleanup:${myAttempt}`);
        }
        return { refresh: "r", access: "a", expires: Date.now() + 3600_000 };
      },
      async refreshToken(c) {
        return c;
      },
      getApiKey: (c) => c.access,
    };

    const h = buildTestHarness({
      piProviders: { anthropic: fakeAnthropic },
    });

    const firstRes = await h.app.request(
      "/api/providers/oauth/anthropic/start",
      {
        method: "POST",
        headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
      },
    );
    expect(firstRes.status).toBe(200);
    const first = (await firstRes.json()) as { sessionId: string };

    // Starting a second anthropic login MUST cancel & await cleanup of attempt 1 before starting attempt 2!
    const secondRes = await h.app.request(
      "/api/providers/oauth/anthropic/start",
      {
        method: "POST",
        headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
      },
    );
    expect(secondRes.status).toBe(200);
    const second = (await secondRes.json()) as { sessionId: string };
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(lifecycle).toEqual(["start:1", "cleanup:1", "start:2"]);

    // Stale first session is gone (404)
    expect(
      (await h.app.request(`/api/providers/oauth/sessions/${first.sessionId}`))
        .status,
    ).toBe(404);
    h.service.dispose();
  });

  test("M2: scrubs raw piProvider.refreshToken errors into a fixed safe WebProviderOAuthError", async () => {
    const clock = 1_700_000_000_000;
    const fakeCodex: OAuthProviderInterface = {
      id: "openai-codex",
      name: "ChatGPT",
      async login(callbacks) {
        callbacks.onAuth({ url: "https://auth.openai.com/oauth/authorize" });
        await callbacks.onManualCodeInput!();
        return {
          refresh: "secret-refresh-xyz",
          access: "secret-access-abc",
          expires: clock + 30_000, // Expiring (< 2 min)
        };
      },
      async refreshToken() {
        throw new Error(
          'Upstream 400 {"error":"invalid_grant","access_token":"ya29.LEAKED_SECRET","refresh_token":"1//LEAKED_REFRESH"}\n    at refresh (/app/secret.ts:42:9)',
        );
      },
      getApiKey: (c) => c.access,
    };

    const h = buildTestHarness({
      now: () => clock,
      piProviders: { "openai-codex": fakeCodex },
    });

    const startRes = await h.app.request(
      "/api/providers/oauth/openai-codex/start",
      {
        method: "POST",
        headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
      },
    );
    const { sessionId } = (await startRes.json()) as { sessionId: string };
    await h.app.request(`/api/providers/oauth/sessions/${sessionId}/code`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
      },
      body: JSON.stringify({ code: "ok" }),
    });

    let caught: unknown;
    try {
      await h.service.resolveAccessToken("openai-codex");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WebProviderOAuthError);
    const message = (caught as Error).message;
    expect(message).toBe(
      "Model provider sign-in expired. Reconnect in Settings → AI & Models.",
    );
    expect(message).not.toContain("LEAKED_SECRET");
    expect(message).not.toContain("LEAKED_REFRESH");
    expect(message).not.toContain("/app/secret.ts");
    h.service.dispose();
  });

  test("M3: blocks SSRF enterpriseDomain values and non-HTTPS authorization URLs", async () => {
    for (const bad of [
      "127.0.0.1",
      "169.254.169.254",
      "10.0.0.1",
      "[::1]",
      "::1",
      "localhost",
      "foo.localhost",
      "corp.local",
      "metadata.google.internal",
      "company.ghe.com:8443",
      "https://company.ghe.com/path",
      "user:pass@company.ghe.com",
      "not-a-fqdn",
    ]) {
      expect(() => validateEnterpriseDomain(bad)).toThrow(
        WebProviderOAuthError,
      );
    }
    expect(validateEnterpriseDomain("Company.GHE.com")).toBe("company.ghe.com");
    expect(validateEnterpriseDomain("   ")).toBe("");

    for (const badUrl of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "http://evil.example.com/oauth",
      "https://user:pass@evil.example.com/oauth",
      "not-a-url",
    ]) {
      expect(() => validateHttpsAuthorizationUrl(badUrl)).toThrow(
        WebProviderOAuthError,
      );
    }
    expect(
      validateHttpsAuthorizationUrl(
        "https://accounts.google.com/o/oauth2/v2/auth",
      ),
    ).toBe("https://accounts.google.com/o/oauth2/v2/auth");

    // End-to-end route rejection for SSRF enterpriseDomain (400)
    const h = buildTestHarness({});
    const ssrfRes = await h.app.request(
      "/api/providers/oauth/github-copilot/start",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
        },
        body: JSON.stringify({ enterpriseDomain: "169.254.169.254" }),
      },
    );
    expect(ssrfRes.status).toBe(400);

    // End-to-end rejection when onAuth emits javascript: URL (502)
    const maliciousProvider: OAuthProviderInterface = {
      id: "anthropic",
      name: "Anthropic",
      async login(callbacks) {
        callbacks.onAuth({ url: "javascript:alert(document.cookie)" });
        return { refresh: "r", access: "a", expires: Date.now() + 3600_000 };
      },
      async refreshToken(c) {
        return c;
      },
      getApiKey: (c) => c.access,
    };
    const h2 = buildTestHarness({
      piProviders: { anthropic: maliciousProvider },
    });
    const xssRes = await h2.app.request(
      "/api/providers/oauth/anthropic/start",
      {
        method: "POST",
        headers: { [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE },
      },
    );
    expect(xssRes.status).toBe(502);
    h.service.dispose();
    h2.service.dispose();
  });
});
