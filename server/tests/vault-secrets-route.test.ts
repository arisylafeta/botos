import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

const config = loadConfig(testEnvironment());

function makeApp(roles: ("admin" | "member")[] | null) {
  const created: unknown[] = [];
  const app = createApp(
    config,
    {
      handler: () => new Response(null, { status: 204 }),
      api: {
        getSession: async () =>
          roles === null
            ? null
            : {
                user: {
                  id: "user-1",
                  email: "user@supabots.test",
                },
              },
      },
    },
    { rolesForUser: async () => roles ?? [] },
    undefined,
    {
      list: async () => [],
      create: async (input: {
        kind: string;
        provider: string;
        keyId: string;
        metadata: Record<string, unknown>;
      }) => {
        created.push(input);
        return {
          id: "cred-vault-1",
          kind: input.kind,
          provider: input.provider,
          keyId: input.keyId,
          metadata: input.metadata,
          revokedAt: null,
        };
      },
      rotate: async () => {
        throw new Error("not used");
      },
      revoke: async () => {
        throw new Error("not used");
      },
    } as never,
  );
  return { app, created };
}

describe("POST /api/vault/secrets RBAC", () => {
  test("rejects unauthenticated requests with 401", async () => {
    const { app, created } = makeApp(null);
    const res = await app.request("http://supabots.test/api/vault/secrets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ keyName: "RESEND_API_KEY", value: "re_secret" }),
    });
    expect(res.status).toBe(401);
    expect(created).toHaveLength(0);
  });

  test("rejects non-admin members with 403 and does not write to Vault", async () => {
    const { app, created } = makeApp(["member"]);
    const res = await app.request("http://supabots.test/api/vault/secrets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ keyName: "RESEND_API_KEY", value: "re_secret" }),
    });
    expect(res.status).toBe(403);
    expect(created).toHaveLength(0);
  });

  test("allows admin to save secret and never returns plaintext value", async () => {
    const { app, created } = makeApp(["admin"]);
    const res = await app.request("http://supabots.test/api/vault/secrets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        keyName: "RESEND_API_KEY",
        value: "re_live_never_echo_me",
        provider: "resend",
        label: "Resend API Key",
      }),
    });
    expect(res.status).toBe(201);
    expect(created).toHaveLength(1);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({
      id: "cred-vault-1",
      credentialId: "cred-vault-1",
      keyName: "RESEND_API_KEY",
      provider: "resend",
    });
    expect(JSON.stringify(body)).not.toContain("re_live_never_echo_me");
  });
});
