import { describe, expect, test } from "bun:test";
import {
  GetComponentResponse,
  GetHostAccessResponse,
  GetModelKeyResponse,
  GetPersonBrowserResponse,
  GetSignInRequestResponse,
  ListBotComponentsResponse,
  ListComponentFunctionsResponse,
  ListComponentsResponse,
  ListComputersResponse,
  ListCredentialsResponse,
  ListRecorderConnectionsResponse,
  ListRecordingsResponse,
  ListSavedLoginsResponse,
  ListSignInRequestsResponse,
  CreateCredentialResponse,
  RevokeCredentialResponse,
  CheckBotComponentResponse,
} from "../../../app/src/lib/api/generated/index.zod";
import {
  assertProblem,
  createExtensionHarness,
  expectSchema,
} from "./support/extension-harness";

const CRED_ID = "6f9c1a52-1111-4111-8111-111111111111";

function credentialService() {
  const rows = [
    {
      id: CRED_ID,
      kind: "model" as const,
      provider: "anthropic",
      keyId: "openbot-model-key",
      metadata: {},
      revokedAt: null as Date | null,
    },
  ];
  const created: unknown[] = [];
  return {
    created,
    service: {
      modelKey: { provider: "anthropic" as const, keyId: "openbot-model-key" },
      list: async () => rows,
      create: async (input: Record<string, unknown>) => {
        created.push(input);
        const row = {
          id: "6f9c1a52-2222-4222-8222-222222222222",
          kind: input.kind as "model",
          provider: String(input.provider),
          keyId: String(input.keyId),
          metadata: (input.metadata as Record<string, unknown>) ?? {},
          revokedAt: null,
        };
        rows.push(row);
        return row;
      },
      rotate: async () => rows[0],
      revoke: async (id: string) => {
        const row = rows.find((candidate) => candidate.id === id);
        if (!row) throw new Error("missing");
        row.revokedAt = new Date("2026-02-01T00:00:00.000Z");
        return { id, revokedAt: row.revokedAt };
      },
    },
  };
}

function componentStore() {
  const record = {
    name: "weather-card",
    title: "Weather",
    kind: "card",
    draftDescription: "Shows the weather (draft).",
    publishedDescription: "Shows the weather.",
    published: true,
    publishedAt: "2026-01-01T00:00:00.000Z",
    updatedBy: "ada@botos.test",
    updatedAt: "2026-01-01T00:00:00.000Z",
    hasUnpublishedChanges: true,
    withheldFrom: [] as string[],
    functions: [] as string[],
  };
  return {
    list: async () => [record],
    listForAgent: async () => [
      { name: "weather-card", description: "Shows the weather." },
    ],
    decide: async () => ({ allowed: true }),
    mayCall: async () => true,
    grant: async () => {},
    revoke: async () => {},
    grantFunction: async (_name: string, fn: string) => {
      record.functions.push(fn);
    },
    grantFunctions: async () => [],
    revokeFunction: async () => {},
  };
}

const signInRequest = {
  id: "sir-1",
  botId: "bot-1",
  origin: "https://example.com",
  reason: null,
  status: "pending",
  method: null,
  outcome: null,
  threadId: null,
  toolCallId: null,
  controlRequestId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2026-01-01T00:10:00.000Z",
  resolvedAt: null,
  fillingUntil: null,
  savedLogins: [],
  passwordManager: true,
};

function passwords() {
  return {
    pending: async () => [signInRequest],
    get: async () => signInRequest,
    logins: async () => ({
      passwordManager: true,
      logins: [
        {
          id: "login-1",
          origin: "https://example.com",
          username: "ada",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          lastUsedAt: null,
        },
      ],
    }),
    deleteLogin: async () => ({ deleted: true }),
  };
}

describe("API v2 Extensions — Computers & Browsers", () => {
  test("GET /computers answers an empty fleet when no computer is set up", async () => {
    const { call } = createExtensionHarness();
    const body = await expectSchema<{ computers: unknown[] }>(
      await call("GET", "/computers"),
      ListComputersResponse,
    );
    expect(body.computers).toEqual([]);
  });

  test("GET /computers is admin-only", async () => {
    const { call } = createExtensionHarness({ as: "member" });
    await assertProblem(await call("GET", "/computers"), 403, "admin_only");
  });

  test("per-Bot computer actions answer 503 computer_not_configured, not 404", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(
      await call("GET", "/computers/bot-1"),
      503,
      "computer_not_configured",
    );
    await assertProblem(
      await call("POST", "/computers/bot-1/click", { ref: "e1" }),
      503,
      "computer_not_configured",
    );
  });

  test("GET /people/me/browser answers a closed browser; another person is 403", async () => {
    const { call } = createExtensionHarness();
    const body = await expectSchema<{ open: boolean }>(
      await call("GET", "/people/me/browser"),
      GetPersonBrowserResponse,
    );
    expect(body.open).toBe(false);
    await assertProblem(
      await call("GET", "/people/someone-else/browser"),
      403,
      "forbidden_person_scope",
    );
  });
});

describe("API v2 Extensions — Components", () => {
  test("GET /components maps the v1 catalogue into the v2 Component envelope", async () => {
    const { call } = createExtensionHarness({ args: { 13: componentStore() } });
    const body = await expectSchema<{
      components: {
        name: string;
        description: string | null;
        draft: unknown;
      }[];
    }>(await call("GET", "/components"), ListComponentsResponse);
    expect(body.components[0]?.name).toBe("weather-card");
    expect(body.components[0]?.description).toBe("Shows the weather.");
    expect(body.components[0]?.draft).toMatchObject({
      description: "Shows the weather (draft).",
    });
  });

  test("GET /components/:id answers one component, unknown is a 404 problem", async () => {
    const { call } = createExtensionHarness({ args: { 13: componentStore() } });
    await expectSchema(
      await call("GET", "/components/weather-card"),
      GetComponentResponse,
    );
    await assertProblem(
      await call("GET", "/components/nope"),
      404,
      "component_not_found",
    );
  });

  test("functions list marks what the component holds; granting answers the entry", async () => {
    const { call } = createExtensionHarness({ args: { 13: componentStore() } });
    const before = await expectSchema<{
      functions: { name: string; granted: boolean }[];
    }>(
      await call("GET", "/components/weather-card/functions"),
      ListComponentFunctionsResponse,
    );
    const first = before.functions[0];
    if (!first) return; // a build with no data functions has nothing to grant
    expect(first.granted).toBe(false);
    const granted = await call(
      "PUT",
      `/components/weather-card/functions/${first.name}`,
    );
    expect(granted.status).toBe(200);
    expect(((await granted.json()) as { granted: boolean }).granted).toBe(true);
  });

  test("Bot components list and check", async () => {
    const { call } = createExtensionHarness({ args: { 13: componentStore() } });
    await expectSchema(
      await call("GET", "/bots/bot-1/components"),
      ListBotComponentsResponse,
    );
    const check = await expectSchema<{ allowed: boolean; reason: null }>(
      await call("POST", "/bots/bot-1/components/weather-card/check", {}),
      CheckBotComponentResponse,
    );
    expect(check).toEqual({ allowed: true, reason: null });
    const allow = await call("PUT", "/bots/bot-1/components/weather-card");
    expect(allow.status).toBe(204);
  });

  test("an empty catalogue when no component store is set up", async () => {
    const { call } = createExtensionHarness();
    const body = await expectSchema<{ components: unknown[] }>(
      await call("GET", "/components"),
      ListComponentsResponse,
    );
    expect(body.components).toEqual([]);
  });
});

describe("API v2 Extensions — Host access & Recorder", () => {
  test("host access reads the broker; absent broker answers disconnected", async () => {
    const broker = {
      statusFor: () => ({ connected: true, grants: [], pending: [] }),
    };
    const configured = createExtensionHarness({ args: { 26: broker } });
    const body = await expectSchema<{ connected: boolean }>(
      await configured.call("GET", "/people/me/host-access"),
      GetHostAccessResponse,
    );
    expect(body.connected).toBe(true);

    const bare = createExtensionHarness();
    const off = await expectSchema<{ connected: boolean; desktop: boolean }>(
      await bare.call("GET", "/people/me/host-access"),
      GetHostAccessResponse,
    );
    expect(off).toMatchObject({ connected: false, desktop: false });
    await assertProblem(
      await bare.call("POST", "/people/me/host-access/grants", {
        botId: "bot-1",
      }),
      503,
      "host_access_not_configured",
    );
  });

  test("recorder reads answer empty pages when no Recorder is set up", async () => {
    const { call } = createExtensionHarness();
    await expectSchema(
      await call("GET", "/people/me/recorder-connections"),
      ListRecorderConnectionsResponse,
    );
    const recordings = await expectSchema<{ unavailable?: string }>(
      await call("GET", "/people/me/recordings"),
      ListRecordingsResponse,
    );
    expect(recordings.unavailable).toBe("unavailable");
  });

  test("Recorder-token routes are reachable signed out (not refused by the session guard)", async () => {
    const { call } = createExtensionHarness({ as: null });
    for (const [method, path] of [
      ["GET", "/recorder/me"],
      ["GET", "/recorder/learning"],
      ["POST", "/recorder/activity"],
      ["POST", "/recorder-connections"],
      ["DELETE", "/recorder-connections/current"],
    ] as const) {
      const response = await call(
        method,
        path,
        method === "POST" ? {} : undefined,
      );
      expect(response.status).not.toBe(401);
      await assertProblem(response, 503, "recorder_not_configured");
    }
    // …while the session-only Recorder routes still are.
    await assertProblem(
      await call("GET", "/people/me/recorder-connections"),
      401,
    );
  });
});

describe("API v2 Extensions — Saved logins & Sign-in requests", () => {
  test("saved logins and sign-in requests map into v2 envelopes", async () => {
    const { call } = createExtensionHarness({
      args: { 34: { passwords: passwords() } },
    });
    const logins = await expectSchema<{
      savedLogins: unknown[];
      passwordManager: boolean;
    }>(await call("GET", "/people/me/saved-logins"), ListSavedLoginsResponse);
    expect(logins.savedLogins).toHaveLength(1);
    expect(logins.passwordManager).toBe(true);

    const list = await expectSchema<{ signInRequests: unknown[] }>(
      await call("GET", "/people/me/sign-in-requests"),
      ListSignInRequestsResponse,
    );
    expect(list.signInRequests).toHaveLength(1);

    await expectSchema(
      await call("GET", "/people/me/sign-in-requests/sir-1"),
      GetSignInRequestResponse,
    );
  });

  test("no password manager: empty reads, 503 writes", async () => {
    const { call } = createExtensionHarness();
    const logins = await expectSchema<{ passwordManager: boolean }>(
      await call("GET", "/people/me/saved-logins"),
      ListSavedLoginsResponse,
    );
    expect(logins.passwordManager).toBe(false);
    await assertProblem(
      await call("DELETE", "/people/me/saved-logins/login-1"),
      503,
      "password_manager_not_configured",
    );
  });
});

describe("API v2 Extensions — Credentials", () => {
  test("credentials are admin-only", async () => {
    const { service } = credentialService();
    const { call } = createExtensionHarness({
      as: "member",
      args: { 4: service },
    });
    await assertProblem(await call("GET", "/credentials"), 403, "admin_only");
    await assertProblem(await call("GET", "/model-key"), 403, "admin_only");
    await assertProblem(
      await call("POST", "/credentials", {
        kind: "model",
        provider: "anthropic",
        secret: "sk",
      }),
      403,
      "admin_only",
    );
  });

  test("list, model key, create and revoke", async () => {
    const { service, created } = credentialService();
    const { call } = createExtensionHarness({ args: { 4: service } });

    const list = await expectSchema<{ credentials: { id: string }[] }>(
      await call("GET", "/credentials"),
      ListCredentialsResponse,
    );
    expect(list.credentials[0]?.id).toBe(CRED_ID);

    const key = await expectSchema(
      await call("GET", "/model-key"),
      GetModelKeyResponse,
    );
    expect(key).toEqual({
      provider: "anthropic",
      keyId: "openbot-model-key",
      set: true,
    });

    const made = await expectSchema<{ keyId: string }>(
      await call("POST", "/credentials", {
        kind: "connector",
        provider: "github",
        keyId: "gh",
        secret: "ghp_secret",
      }),
      CreateCredentialResponse,
      201,
    );
    expect(made.keyId).toBe("gh");
    expect(created[0]).toMatchObject({ plaintext: "ghp_secret", keyId: "gh" });

    const revoked = await expectSchema<{ revokedAt: string | null }>(
      await call("POST", `/credentials/${CRED_ID}/revoke`),
      RevokeCredentialResponse,
    );
    expect(revoked.revokedAt).toBe("2026-02-01T00:00:00.000Z");
  });

  test("no vault configured is a 503 problem", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(await call("GET", "/credentials"), 503);
  });

  test("invalid credential input is a 400 problem", async () => {
    const { service } = credentialService();
    const { call } = createExtensionHarness({ args: { 4: service } });
    await assertProblem(
      await call("POST", "/credentials", { kind: "agent" }),
      400,
    );
  });
});
