import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { CredentialRefusedError, encryptSecret } from "../src/credentials";
import { mcpServers, mcpUserCredentials } from "../src/db/schema";
import {
  decodeJwtClaims,
  extractAccountLabelFromClaims,
  extractAccountLabelFromTokenResponse,
  fetchAccountLabelFromUserinfo,
  isSafeOAuthEndpoint,
  redeemAuthorizationCode,
  revokeOAuthToken,
  sanitizeAccountLabel,
} from "../src/plugins/oauth";
import { redeemRemoteCode } from "../src/plugins/remote-oauth";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore, PluginInvariantError } from "../src/plugins/store";
import { createV2Routes } from "../src/v2";

function makeJwt(payload: unknown): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256" })).toString(
    "base64url",
  );
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.signature`;
}

describe("accountLabel extraction & SSRF safety", () => {
  test("extracts email > preferred_username > name > sub from id_token JWT claims", () => {
    expect(
      extractAccountLabelFromTokenResponse({
        id_token: makeJwt({
          email: "ari@supabots.ai",
          preferred_username: "ari",
          name: "Ari",
          sub: "usr_123",
        }),
      }),
    ).toBe("ari@supabots.ai");

    expect(
      extractAccountLabelFromTokenResponse({
        id_token: makeJwt({
          preferred_username: "ari_handle",
          name: "Ari",
          sub: "usr_123",
        }),
      }),
    ).toBe("ari_handle");

    expect(
      extractAccountLabelFromTokenResponse({
        id_token: makeJwt({ name: "Ari Builder", sub: "usr_123" }),
      }),
    ).toBe("Ari Builder");

    expect(
      extractAccountLabelFromTokenResponse({
        id_token: makeJwt({ sub: "usr_123" }),
      }),
    ).toBe("usr_123");
  });

  test("handles malformed JWTs safely without throwing", () => {
    for (const bad of [
      "",
      "not-a-jwt",
      "only.two",
      "a.!!!not-base64!!!.c",
      `a.${Buffer.from("[]").toString("base64url")}.c`,
      `a.${Buffer.from('"string"').toString("base64url")}.c`,
      `a.${Buffer.from("{broken-json").toString("base64url")}.c`,
      `a.${"A".repeat(20_000)}.c`,
      123,
      null,
      undefined,
    ]) {
      expect(decodeJwtClaims(bad)).toBeNull();
    }
    expect(extractAccountLabelFromClaims(null)).toBeNull();
  });

  test("extracts label from vendor token response metadata and sanitizes control chars/length", () => {
    expect(
      extractAccountLabelFromTokenResponse({
        workspace_name: "Acme\n\tWorkspace",
      }),
    ).toBe("Acme Workspace");

    expect(
      extractAccountLabelFromTokenResponse({
        owner: { user: { person: { email: "ops@acme.io" }, name: "Ops" } },
      }),
    ).toBe("ops@acme.io");

    expect(sanitizeAccountLabel("a".repeat(200))?.length).toBe(120);
    expect(sanitizeAccountLabel("   \u0000\u001f  ")).toBeNull();
  });

  test("userinfo_endpoint fallback fetches label for safe HTTPS URL and blocks SSRF targets", async () => {
    const called: string[] = [];
    const mockFetch = (async (url: string | URL, init?: RequestInit) => {
      called.push(String(url));
      expect(init?.redirect).toBe("manual");
      return new Response(JSON.stringify({ email: "monid@acme.io" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const label = await fetchAccountLabelFromUserinfo({
      userinfoUrl: "https://clerk.app.monid.ai/oauth/userinfo",
      accessToken: "at-123",
      fetchFn: mockFetch,
    });
    expect(label).toBe("monid@acme.io");
    expect(called).toEqual(["https://clerk.app.monid.ai/oauth/userinfo"]);

    // SSRF targets must be rejected before any network call
    called.length = 0;
    for (const unsafe of [
      "http://169.254.169.254/latest/meta-data/",
      "https://169.254.169.254/userinfo",
      "https://127.0.0.1/userinfo",
      "http://localhost:3000/userinfo",
      "https://10.0.0.1/userinfo",
      "https://192.168.1.1/userinfo",
      "http://clerk.app.monid.ai/oauth/userinfo",
      "https://user:pass@clerk.app.monid.ai/oauth/userinfo",
      "not-a-url",
    ]) {
      expect(isSafeOAuthEndpoint(unsafe)).toBe(false);
      expect(
        await fetchAccountLabelFromUserinfo({
          userinfoUrl: unsafe,
          accessToken: "at-123",
          fetchFn: mockFetch,
        }),
      ).toBeNull();
    }
    expect(called).toEqual([]);
  });

  test("redeemAuthorizationCode extracts accountLabel from id_token or userinfo without failing connect on userinfo failure", async () => {
    const fromIdToken = await redeemAuthorizationCode({
      tokenUrl: "https://treg.to/oauth/token",
      clientId: "cid",
      clientSecret: "",
      code: "code-1",
      redirectUri: "https://app.example/api/plugins/oauth/callback",
      verifier: "v-1",
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            refresh_token: "rt-1",
            access_token: "at-1",
            scope: "treg:call treg:read",
            id_token: makeJwt({ email: "ari@treg.test" }),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as unknown as typeof fetch,
    });
    expect(fromIdToken).toEqual({
      refreshToken: "rt-1",
      scope: "treg:call treg:read",
      accountLabel: "ari@treg.test",
    });

    // Userinfo failure/timeout must NEVER fail token redemption
    const userinfoFails = await redeemAuthorizationCode({
      tokenUrl: "https://clerk.app.monid.ai/oauth/token",
      clientId: "cid",
      clientSecret: "",
      code: "code-2",
      redirectUri: "https://app.example/api/plugins/oauth/callback",
      verifier: "v-2",
      userinfoUrl: "https://clerk.app.monid.ai/oauth/userinfo",
      fetchFn: (async (url: string | URL) => {
        if (String(url).includes("/userinfo")) {
          throw new DOMException("Timed out", "TimeoutError");
        }
        return new Response(
          JSON.stringify({
            refresh_token: "rt-2",
            access_token: "at-2",
            scope: "openid email",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof fetch,
    });
    expect(userinfoFails).toEqual({
      refreshToken: "rt-2",
      scope: "openid email",
    });
  });

  test("redeemRemoteCode extracts accountLabel from metadata/userinfo safely", async () => {
    const fetchedUrls: string[] = [];
    const tokens = await redeemRemoteCode({
      config: {
        authorizationServer: "https://mcp.remote.example",
        resource: "https://mcp.remote.example/mcp",
        metadata: {
          issuer: "https://mcp.remote.example",
          authorization_endpoint: "https://mcp.remote.example/authorize",
          token_endpoint: "https://mcp.remote.example/token",
          userinfo_endpoint: "https://mcp.remote.example/userinfo",
        },
      },
      client: { clientId: "cid", clientSecret: "", authMethod: "none" },
      code: "code-remote",
      verifier: "verifier-1234567890123456789012345678901234567890123",
      redirectUri: "https://app.example/api/plugins/oauth/callback",
      fetchFn: async (url) => {
        fetchedUrls.push(String(url));
        if (String(url).endsWith("/token")) {
          return new Response(
            JSON.stringify({
              access_token: "at-remote",
              refresh_token: "rt-remote",
              token_type: "Bearer",
              expires_in: 3600,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({ preferred_username: "remote-u" }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      },
    });
    expect(tokens.accessToken).toBe("at-remote");
    expect(tokens.refreshToken).toBe("rt-remote");
    expect(tokens.accountLabel).toBe("remote-u");
    expect(fetchedUrls).toEqual([
      "https://mcp.remote.example/token",
      "https://mcp.remote.example/userinfo",
    ]);
  });
});

describe("RFC 7009 token revocation", () => {
  test("sends form-encoded revocation with client auth and handles errors/SSRF safely", async () => {
    const requests: { url: string; headers: Headers; body: URLSearchParams }[] =
      [];
    const ok = await revokeOAuthToken({
      revokeUrl: "https://treg.to/oauth/revoke",
      token: "rt-secret",
      tokenTypeHint: "refresh_token",
      clientId: "cid-1",
      clientSecret: "csec-1",
      fetchFn: (async (url: string | URL, init?: RequestInit) => {
        expect(init?.redirect).toBe("manual");
        requests.push({
          url: String(url),
          headers: new Headers(init?.headers),
          body: new URLSearchParams(String(init?.body)),
        });
        return new Response(null, { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(ok).toBe(true);
    expect(requests[0]?.url).toBe("https://treg.to/oauth/revoke");
    expect(requests[0]?.body.get("token")).toBe("rt-secret");
    expect(requests[0]?.body.get("token_type_hint")).toBe("refresh_token");
    expect(requests[0]?.body.get("client_id")).toBe("cid-1");
    expect(requests[0]?.body.get("client_secret")).toBe("csec-1");

    // client_secret_basic uses Authorization header
    const basicReqs: { auth: string | null; body: URLSearchParams }[] = [];
    const okBasic = await revokeOAuthToken({
      revokeUrl: "https://treg.to/oauth/revoke",
      token: "rt-secret",
      clientId: "cid-1",
      clientSecret: "csec-1",
      authMethod: "client_secret_basic",
      fetchFn: (async (_url: string | URL, init?: RequestInit) => {
        basicReqs.push({
          auth: new Headers(init?.headers).get("authorization"),
          body: new URLSearchParams(String(init?.body)),
        });
        return new Response(null, { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(okBasic).toBe(true);
    expect(basicReqs[0]?.auth).toStartWith("Basic ");
    expect(basicReqs[0]?.body.has("client_secret")).toBe(false);

    // Network/timeout failure returns false and never throws
    expect(
      await revokeOAuthToken({
        revokeUrl: "https://treg.to/oauth/revoke",
        token: "rt-secret",
        fetchFn: (async () => {
          throw new DOMException("Timed out", "TimeoutError");
        }) as unknown as typeof fetch,
      }),
    ).toBe(false);

    // SSRF endpoint is rejected without calling fetch
    let ssrfCalled = false;
    expect(
      await revokeOAuthToken({
        revokeUrl: "http://169.254.169.254/oauth/revoke",
        token: "rt-secret",
        fetchFn: (async () => {
          ssrfCalled = true;
          return new Response(null, { status: 200 });
        }) as unknown as typeof fetch,
      }),
    ).toBe(false);
    expect(ssrfCalled).toBe(false);
  });
});

describe("user-oauth disconnect, ALL-tools default grants, and owner tool/refresh endpoints", () => {
  function mountHarness(options: {
    actorId?: string;
    actorRole?: "admin" | "user";
    storeOverrides?: Record<string, unknown>;
  }) {
    const actorId = options.actorId ?? "user-1";
    const actorRole = options.actorRole ?? "user";
    const actorEmail = `${actorId}@botos.test`;
    const auth: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", {
        id: actorId,
        email: actorEmail,
        role: actorRole,
      } as never);
      await next();
    };

    const disconnectCalls: unknown[] = [];
    const grantedCalls: Array<{
      kind: string;
      ref: string;
      agentId: string;
      by: string;
      as?: string;
    }> = [];
    const ownerRevokedCalls: Array<{
      ref: string;
      agentId: string;
      by: string;
    }> = [];
    const adminRevokedCalls: Array<{
      kind: string;
      ref: string;
      agentId: string;
      by: string;
    }> = [];
    const refreshCalls: Array<{ serverId: string; actorId?: string }> = [];

    const store = {
      brokerProvider: "composio" as const,
      serverAddress: async (id: string) => {
        if (id === "treg") {
          return {
            id: "treg",
            title: "Treg",
            url: "https://treg.to/mcp/",
            authScheme: null,
            accountMode: null,
          };
        }
        if (id === "firecrawl-authenticated") {
          return {
            id: "firecrawl-authenticated",
            title: "Firecrawl (API key)",
            url: "https://mcp.firecrawl.dev/v2/mcp",
            authScheme: null,
            accountMode: null,
          };
        }
        if (id === "remote-mcp") {
          return {
            id: "remote-mcp",
            title: "Remote MCP",
            url: "https://remote.example/mcp",
            authScheme: null,
            accountMode: null,
          };
        }
        return undefined;
      },
      remoteSignIn: async (id: string) =>
        id === "remote-mcp"
          ? {
              title: "Remote MCP",
              config: {
                authorizationServer: "https://remote.example",
                resource: "https://remote.example/mcp",
                metadata: {
                  issuer: "https://remote.example",
                  authorization_endpoint: "https://remote.example/auth",
                  token_endpoint: "https://remote.example/token",
                  revocation_endpoint: "https://remote.example/revoke",
                },
              },
            }
          : null,
      disconnectUserOAuth: async (input: unknown) => {
        disconnectCalls.push(input);
        return { vendorRevocationRequested: true };
      },
      connectionsFor: async (userId: string) =>
        userId === "user-1"
          ? [
              {
                serverId: "treg",
                scope: "treg:catalog treg:call treg:read",
                connectedAt: "2026-12-25T16:00:00.000Z",
                revoked: false,
                accountLabel: "ari@treg.test",
                canDisconnect: true,
              },
            ]
          : [],
      brokeredConnectionsFor: async () => [],
      sharedConnections: async () => [],
      listServers: async () => [
        {
          id: "treg",
          title: "Treg",
          logo: null,
          vendor: "Treg",
          url: "https://treg.to/mcp/",
          summary: "Pay-per-call tool catalog",
          docsUrl: "https://treg.to/llms.txt",
          provenance: "first-party",
          hasCredential: true,
          toolsRefreshedAt: "2026-12-25T16:00:00.000Z",
          lastError: null,
          skippedTools: [],
          addedBy: "admin@botos.test",
          dynamicClient: true,
          signIn: false,
          authScheme: null,
          accountMode: null,
          entraScope: null,
          sharedVendorConnected: false,
          sharedOnly: false,
          ownerGrants: "any",
          ownerGrantsChosen: null,
          tools: [
            {
              serverId: "treg",
              name: "search",
              description: "Search Treg tools",
              inputSchema: {},
              ref: "treg/search",
              effect: "read",
              destructive: false,
              labelledRead: true,
              grantedTo: ["bot-1"],
              ownerGrantedTo: ["bot-1"],
            },
            {
              serverId: "treg",
              name: "call",
              description: "Invoke a Treg tool",
              inputSchema: {},
              ref: "treg/call",
              effect: "write",
              destructive: false,
              labelledRead: false,
              grantedTo: ["bot-1"],
              ownerGrantedTo: ["bot-1"],
            },
          ],
          withdrawn: [],
        },
      ],
      listSkills: async () => [],
      refreshTools: async (serverId: string, actor?: string) => {
        refreshCalls.push({ serverId, actorId: actor });
        return { tools: 2 };
      },
      agentIsRegistered: async (id: string) => id === "bot-1" || id === "bot-2",
      agentOwner: async (id: string) =>
        id === "bot-1" ? "user-1" : id === "bot-2" ? "user-2" : null,
      inspectApp: async ({ app, agentId }: { app: string; agentId: string }) =>
        app === "treg"
          ? {
              access: {
                key: "treg",
                displayName: "Treg",
                logo: null,
                provider: "catalogue",
                account: "personal",
                connect: "oauth",
                state: "owner_grantable",
                unavailable: null,
                accountHolder: "you",
                asksFirst: false,
                granted: false,
                ownerGrants: "any",
                givenByOwner: false,
                needsConnect: false,
                connectedAt: "2026-12-25T16:00:00.000Z",
                requestKind: "grant",
                request: null,
              },
              unavailable: null,
              answeringId: "treg",
              rowIds: ["treg"],
              toolkit: null,
              entry: null,
              sharedUsable: false,
              vouched: true,
              agentId,
            }
          : null,
      appTools: async (serverId: string) =>
        serverId === "treg"
          ? [
              { ref: "treg/search", read: true },
              { ref: "treg/balance", read: true },
              { ref: "treg/call", read: false },
            ]
          : [],
      grant: async (
        kind: string,
        ref: string,
        agentId: string,
        by: string,
        as?: string,
      ) => {
        grantedCalls.push({ kind, ref, agentId, by, as });
      },
      revoke: async (
        kind: string,
        ref: string,
        agentId: string,
        by: string,
      ) => {
        adminRevokedCalls.push({ kind, ref, agentId, by });
      },
      revokeOwnerGrant: async (ref: string, agentId: string, by: string) => {
        ownerRevokedCalls.push({ ref, agentId, by });
        return true;
      },
      grantAuthority: async (_kind: string, ref: string, agentId: string) => {
        if (agentId === "bot-1" && ref === "treg/call") return "owner";
        if (agentId === "bot-1" && ref === "treg/search") return "admin";
        return null;
      },
      serverExists: async () => true,
      recordAppAccessEvent: async () => {},
      recordGrantsChanged: async () => {},
      fileAppAccessRequest: async (input: Record<string, unknown>) => ({
        request: {
          id: "req-1",
          appKey: input.appKey,
          appTitle: input.appTitle,
          kind: input.kind,
          status: "pending",
          agentId: input.agentId,
          botName: "Bot 1",
          requestedBy: input.requestedBy,
          requesterEmail: actorEmail,
          requesterName: actorId,
          createdAt: "2026-12-25T16:00:00.000Z",
          resolvedAt: null,
          resolvedBy: null,
        },
        created: true,
      }),
      claimAppAccessRequest: async ({ id }: { id: string }) => ({
        id,
        appKey: "treg",
        appTitle: "Treg",
        kind: "grant",
        status: "approved",
        agentId: "bot-1",
        botName: "Bot 1",
        requestedBy: actorId,
        requesterEmail: actorEmail,
        requesterName: actorId,
        createdAt: "2026-12-25T16:00:00.000Z",
        resolvedAt: "2026-12-25T16:01:00.000Z",
        resolvedBy: actorId,
      }),
      releaseAppAccessRequest: async () => {},
      closeAppAccessRequest: async () => null,
      ...options.storeOverrides,
    };

    const pluginRoutes = createPluginRoutes(
      store as never,
      auth,
      async () => true,
    );
    const v1 = new Hono().route("/api/plugins", pluginRoutes);
    const v2 = createV2Routes({
      requireUser: auth,
      canUseBot: async () => true,
      v1Fetch: (request) => v1.fetch(request),
    });
    const app = new Hono()
      .route("/api/plugins", pluginRoutes)
      .route("/api/v2", v2);

    return {
      app,
      disconnectCalls,
      grantedCalls,
      ownerRevokedCalls,
      adminRevokedCalls,
      refreshCalls,
    };
  }

  test("DELETE /api/plugins/servers/treg/connection and v2 disconnect support user-oauth with strict actor isolation", async () => {
    const { app, disconnectCalls } = mountHarness({ actorId: "user-1" });

    // v2 disconnect delegates to v1 DELETE and maps vendorRevocationRequested -> revocationRequested
    const res = await app.request(
      "http://openbot.test/api/v2/organizations/default/people/me/connections/treg/disconnect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Hostile userId in body must be ignored; actor comes strictly from session
        body: JSON.stringify({ userId: "user-2" }),
      },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revocationRequested: true });
    expect(disconnectCalls).toEqual([
      { serverId: "treg", userId: "user-1", by: "user-1", reason: "self" },
    ]);

    // Remote OAuth server added by URL also disconnects cleanly
    const remoteRes = await app.request(
      "http://openbot.test/api/plugins/servers/remote-mcp/connection",
      { method: "DELETE" },
    );
    expect(remoteRes.status).toBe(200);
    expect(await remoteRes.json()).toEqual({ vendorRevocationRequested: true });

    // Non-user-oauth deployment-bearer server is still refused with 400
    const badRes = await app.request(
      "http://openbot.test/api/plugins/servers/firecrawl-authenticated/connection",
      { method: "DELETE" },
    );
    expect(badRes.status).toBe(400);

    // Disconnect preview returns empty siblings for user-oauth
    const previewRes = await app.request(
      "http://openbot.test/api/v2/organizations/default/people/me/connections/treg/disconnect-preview",
    );
    expect(previewRes.status).toBe(200);
    expect(await previewRes.json()).toEqual({
      alsoEnds: [],
      uncheckedCount: 0,
    });
  });

  test("GET connections exposes accountLabel and canDisconnect; GET apps exposes ownerGrantedTo", async () => {
    const { app } = mountHarness({ actorId: "user-1" });

    const connRes = await app.request(
      "http://openbot.test/api/v2/organizations/default/people/me/connections",
    );
    expect(connRes.status).toBe(200);
    const connBody = (await connRes.json()) as {
      connections: Array<Record<string, unknown>>;
    };
    expect(connBody.connections).toEqual([
      {
        appId: "treg",
        connectedAt: "2026-12-25T16:00:00.000Z",
        revoked: false,
        scope: "treg:catalog treg:call treg:read",
        accountLabel: "ari@treg.test",
        canDisconnect: true,
        check: null,
        canAddAccount: false,
      },
    ]);

    const appRes = await app.request(
      "http://openbot.test/api/v2/organizations/default/apps/treg",
    );
    expect(appRes.status).toBe(200);
    const appBody = (await appRes.json()) as {
      tools: Array<{
        ref: string;
        grantedTo: string[];
        ownerGrantedTo: string[];
      }>;
    };
    expect(
      appBody.tools.map((t) => ({
        ref: t.ref,
        grantedTo: t.grantedTo,
        ownerGrantedTo: t.ownerGrantedTo,
      })),
    ).toEqual([
      { ref: "treg/search", grantedTo: ["bot-1"], ownerGrantedTo: ["bot-1"] },
      { ref: "treg/call", grantedTo: ["bot-1"], ownerGrantedTo: ["bot-1"] },
    ]);
  });

  test("giveBotApp grants ALL tools (including write/call tools) by default and refreshes if empty", async () => {
    let calls = 0;
    const { app, grantedCalls, refreshCalls } = mountHarness({
      actorId: "user-1",
      storeOverrides: {
        appTools: async () => {
          calls += 1;
          if (calls === 1) return [];
          return [
            { ref: "treg/search", read: true },
            { ref: "treg/call", read: false },
          ];
        },
      },
    });

    const res = await app.request(
      "http://openbot.test/api/v2/organizations/default/bots/bot-1/apps/treg/give",
      { method: "POST" },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ given: ["treg/search", "treg/call"] });
    expect(refreshCalls).toEqual([{ serverId: "treg", actorId: "user-1" }]);
    expect(grantedCalls).toEqual([
      {
        kind: "mcp",
        ref: "treg/search",
        agentId: "bot-1",
        by: "user-1@botos.test",
        as: "owner",
      },
      {
        kind: "mcp",
        ref: "treg/call",
        agentId: "bot-1",
        by: "user-1@botos.test",
        as: "owner",
      },
    ]);
  });

  test("giveBotApp skips refreshTools when needsConnect is true and catches refreshTools faults safely", async () => {
    const unconnected = mountHarness({
      actorId: "user-1",
      storeOverrides: {
        inspectApp: async () => ({
          access: {
            key: "treg",
            displayName: "Treg",
            logo: null,
            provider: "catalogue",
            account: "personal",
            connect: "oauth",
            state: "owner_grantable",
            unavailable: null,
            accountHolder: "you",
            asksFirst: false,
            granted: false,
            ownerGrants: "any",
            givenByOwner: false,
            needsConnect: true,
            connectedAt: null,
            requestKind: null,
            request: null,
          },
          unavailable: null,
          answeringId: "treg",
          rowIds: ["treg"],
          toolkit: null,
          entry: null,
          sharedUsable: false,
          vouched: true,
        }),
        appTools: async () => [],
      },
    });

    const unconnectedRes = await unconnected.app.request(
      "http://openbot.test/api/v2/organizations/default/bots/bot-1/apps/treg/give",
      { method: "POST" },
    );
    expect(unconnectedRes.status).toBe(409);
    // Must not call refreshTools when the user hasn't connected (protects mcp_servers.lastError)
    expect(unconnected.refreshCalls).toEqual([]);

    const faulted = mountHarness({
      actorId: "user-1",
      storeOverrides: {
        appTools: async () => [],
        refreshTools: async () => {
          throw new PluginInvariantError("internal column mismatch");
        },
      },
    });
    const faultRes = await faulted.app.request(
      "http://openbot.test/api/v2/organizations/default/bots/bot-1/apps/treg/give",
      { method: "POST" },
    );
    expect(faultRes.status).toBe(409);
    const faultBody = (await faultRes.json()) as { detail?: string };
    expect(faultBody.detail ?? "").not.toContain("internal column mismatch");
  });

  test("admin approve defaults to ALL tools while preserving explicit partial selection", async () => {
    const { app, grantedCalls } = mountHarness({
      actorId: "admin-1",
      actorRole: "admin",
    });

    // Without refs/actions -> ALL tools granted
    const allRes = await app.request(
      "http://openbot.test/api/v2/organizations/default/bots/bot-1/apps/treg/approve",
      { method: "POST" },
    );
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as { granted: string[] };
    expect(allBody.granted).toEqual([
      "treg/search",
      "treg/balance",
      "treg/call",
    ]);

    // With explicit actions -> ONLY those actions granted
    grantedCalls.length = 0;
    const partialRes = await app.request(
      "http://openbot.test/api/v2/organizations/default/app-access-requests/req-1/approve",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ actions: ["treg/search"] }),
      },
    );
    expect(partialRes.status).toBe(200);
    const partialBody = (await partialRes.json()) as { granted: string[] };
    expect(partialBody.granted).toEqual(["treg/search"]);
    expect(grantedCalls.map((g) => g.ref)).toEqual(["treg/search"]);

    // Explicit empty actions array is refused with 400
    const emptyRes = await app.request(
      "http://openbot.test/api/v2/organizations/default/app-access-requests/req-1/approve",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ actions: [] }),
      },
    );
    expect(emptyRes.status).toBe(400);
  });

  test("connected user-oauth member can refresh their connected server; unconnected or non-oauth gets 403", async () => {
    const connected = mountHarness({ actorId: "user-1", actorRole: "user" });
    const ok = await connected.app.request(
      "http://openbot.test/api/v2/organizations/default/apps/treg/refresh",
      { method: "POST" },
    );
    expect(ok.status).toBe(200);
    expect(connected.refreshCalls).toEqual([
      { serverId: "treg", actorId: "user-1" },
    ]);

    // Non-oauth server still 403 for member
    const nonOAuth = await connected.app.request(
      "http://openbot.test/api/v2/organizations/default/apps/firecrawl-authenticated/refresh",
      { method: "POST" },
    );
    expect(nonOAuth.status).toBe(403);

    // Unconnected member still 403 on treg
    const unconnected = mountHarness({ actorId: "user-2", actorRole: "user" });
    const refused = await unconnected.app.request(
      "http://openbot.test/api/v2/organizations/default/apps/treg/refresh",
      { method: "POST" },
    );
    expect(refused.status).toBe(403);
  });

  test("Bot owner can revoke their own owner-granted tool (single & batch), never an admin grant or another user's Bot", async () => {
    const { app, ownerRevokedCalls, adminRevokedCalls } = mountHarness({
      actorId: "user-1",
      actorRole: "user",
    });

    // Owner revoking their own owner-granted tool -> 204 (calls revokeOwnerGrant)
    const ownOk = await app.request(
      "http://openbot.test/api/v2/organizations/default/bots/bot-1/grants/action:treg:call",
      { method: "DELETE" },
    );
    expect(ownOk.status).toBe(204);
    expect(ownerRevokedCalls).toEqual([
      { ref: "treg/call", agentId: "bot-1", by: "user-1@botos.test" },
    ]);
    expect(adminRevokedCalls).toEqual([]);

    // Owner trying to revoke an admin-granted tool -> 403
    const adminLocked = await app.request(
      "http://openbot.test/api/v2/organizations/default/bots/bot-1/grants/action:treg:search",
      { method: "DELETE" },
    );
    expect(adminLocked.status).toBe(403);

    // Owner trying to revoke on another user's Bot -> 403
    const otherBot = await app.request(
      "http://openbot.test/api/v2/organizations/default/bots/bot-2/grants/action:treg:call",
      { method: "DELETE" },
    );
    expect(otherBot.status).toBe(403);

    // Batch update removing owner-granted tool -> 200
    ownerRevokedCalls.length = 0;
    const batchOk = await app.request(
      "http://openbot.test/api/v2/organizations/default/bots/bot-1/grants/batch-update",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          appId: "treg",
          add: [],
          remove: ["treg/call"],
        }),
      },
    );
    expect(batchOk.status).toBe(200);
    expect(ownerRevokedCalls).toEqual([
      { ref: "treg/call", agentId: "bot-1", by: "user-1@botos.test" },
    ]);

    // Batch update attempting to remove admin-granted tool -> 403
    const batchRefused = await app.request(
      "http://openbot.test/api/v2/organizations/default/bots/bot-1/grants/batch-update",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          appId: "treg",
          add: [],
          remove: ["treg/search"],
        }),
      },
    );
    expect(batchRefused.status).toBe(403);
  });
});

describe("PluginStore.disconnectUserOAuth & connectionsFor store behavior", () => {
  const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

  /**
   * Minimal in-memory database double supporting the exact Drizzle queries used by
   * `disconnectUserOAuth` and `connectionsFor`, so store isolation, RFC 7009 revocation order,
   * metadata label reads, and audit emission are tested directly without requiring pgvector.
   */
  async function createInMemoryHarness(opts?: {
    revokeResult?: boolean | "throw";
    onRevokeOAuthToken?: () => Promise<void> | void;
  }) {
    const aliceEncrypted = await encryptSecret(
      ENCRYPTION_KEY,
      "rt-alice-secret",
    );
    const bobEncrypted = await encryptSecret(ENCRYPTION_KEY, "rt-bob-secret");
    const clientEncrypted = await encryptSecret(
      ENCRYPTION_KEY,
      JSON.stringify({ clientId: "treg-cid", clientSecret: "treg-csec" }),
    );

    const servers = new Map<
      string,
      { id: string; credentialId: string | null; oauth: unknown }
    >([["treg", { id: "treg", credentialId: "cred-client", oauth: null }]]);

    const creds = new Map<
      string,
      {
        id: string;
        kind: string;
        provider: string;
        keyId: string;
        encryptedValue: string;
        metadata: Record<string, unknown>;
        revokedAt: Date | null;
      }
    >([
      [
        "cred-client",
        {
          id: "cred-client",
          kind: "mcp_oauth_client",
          provider: "treg",
          keyId: "deployment",
          encryptedValue: clientEncrypted,
          metadata: {},
          revokedAt: null,
        },
      ],
      [
        "cred-alice",
        {
          id: "cred-alice",
          kind: "mcp_user_token",
          provider: "treg",
          keyId: "user-alice",
          encryptedValue: aliceEncrypted,
          metadata: {
            server: "treg",
            scope: "treg:call",
            accountLabel: "alice@treg.test",
          },
          revokedAt: null,
        },
      ],
      [
        "cred-bob",
        {
          id: "cred-bob",
          kind: "mcp_user_token",
          provider: "treg",
          keyId: "user-bob",
          encryptedValue: bobEncrypted,
          metadata: {
            server: "treg",
            scope: "treg:call",
            accountLabel: "bob@treg.test",
          },
          revokedAt: null,
        },
      ],
    ]);

    const userConns: Array<{
      serverId: string;
      userId: string;
      credentialId: string;
      scope: string;
      connectedAt: Date;
    }> = [
      {
        serverId: "treg",
        userId: "user-alice",
        credentialId: "cred-alice",
        scope: "treg:call",
        connectedAt: new Date("2026-12-25T16:00:00.000Z"),
      },
      {
        serverId: "treg",
        userId: "user-bob",
        credentialId: "cred-bob",
        scope: "treg:call",
        connectedAt: new Date("2026-12-25T16:05:00.000Z"),
      },
    ];

    /** Extract string literals bound in Drizzle eq/and SQL expression trees. */
    const extractParams = (expr: unknown): string[] => {
      const out: string[] = [];
      const walk = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        const rec = node as Record<string, unknown>;
        if ("value" in rec && typeof rec.value === "string") {
          out.push(rec.value);
          return;
        }
        if (Array.isArray(rec.queryChunks)) {
          for (const chunk of rec.queryChunks) walk(chunk);
        }
      };
      walk(expr);
      return out;
    };

    const makeExecutor = () => {
      const executor = {
        select: () => ({
          from: (table: unknown) => {
            let joined = false;
            let whereExpr: unknown;
            const resolveRows = () => {
              const params = extractParams(whereExpr);
              if (table === mcpServers) {
                const id = params[0];
                const found = id ? servers.get(id) : undefined;
                return found ? [found] : [];
              }
              if (table === mcpUserCredentials && joined) {
                return userConns
                  .filter((conn) => {
                    if (
                      params.includes("user-alice") &&
                      conn.userId !== "user-alice"
                    )
                      return false;
                    if (
                      params.includes("user-bob") &&
                      conn.userId !== "user-bob"
                    )
                      return false;
                    if (
                      params.includes("user-nobody") &&
                      conn.userId !== "user-nobody"
                    )
                      return false;
                    if (params.includes("treg") && conn.serverId !== "treg")
                      return false;
                    return true;
                  })
                  .flatMap((conn) => {
                    const cred = creds.get(conn.credentialId);
                    if (!cred) return [];
                    return [
                      {
                        serverId: conn.serverId,
                        scope: conn.scope,
                        connectedAt: conn.connectedAt,
                        credentialId: conn.credentialId,
                        encryptedValue: cred.encryptedValue,
                        revokedAt: cred.revokedAt,
                        metadata: cred.metadata,
                      },
                    ];
                  });
              }
              return [];
            };
            const chain = {
              innerJoin: () => {
                joined = true;
                return chain;
              },
              where: (expr: unknown) => {
                whereExpr = expr;
                return chain;
              },
              orderBy: () => resolveRows(),
              limit: () => resolveRows(),
            };
            return chain;
          },
        }),
        delete: (table: unknown) => ({
          where: (expr: unknown) => ({
            returning: async () => {
              const params = extractParams(expr);
              if (table === mcpUserCredentials) {
                const [serverId, userId, credentialId] = params;
                const deleted: { serverId: string }[] = [];
                for (let i = userConns.length - 1; i >= 0; i -= 1) {
                  const row = userConns[i];
                  if (
                    row &&
                    row.serverId === serverId &&
                    row.userId === userId &&
                    (!credentialId || row.credentialId === credentialId)
                  ) {
                    userConns.splice(i, 1);
                    deleted.push({ serverId: row.serverId });
                  }
                }
                return deleted;
              }
              return [];
            },
          }),
        }),
        transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(executor),
      };
      return executor;
    };

    const auditEvents: AuditEventInput[] = [];
    const auditStore: AuditStore = {
      insert: async (event: AuditEventInput) => {
        auditEvents.push(event);
      },
      query: async () => ({ events: [], nextCursor: null }),
    } as unknown as AuditStore;

    const revokedVaultIds: string[] = [];
    const rfc7009Calls: unknown[] = [];

    const store = createPluginStore({
      brokerProvider: "composio",
      database: makeExecutor() as never,
      auditStore,
      credentials: {
        readSecret: async (id) => {
          const row = creds.get(id);
          return row
            ? { encryptedValue: row.encryptedValue, revokedAt: row.revokedAt }
            : null;
        },
        create: async () => {
          throw new Error("not used");
        },
        updateSecret: async () => {
          throw new Error("not used");
        },
        rotate: async () => {
          throw new Error("not used");
        },
        isLive: async (id) => {
          const row = creds.get(id);
          return Boolean(row && !row.revokedAt);
        },
        revoke: async (id) => {
          const row = creds.get(id);
          if (!row || row.revokedAt !== null) {
            throw new CredentialRefusedError(
              "Credential was not found or already revoked",
              404,
            );
          }
          row.revokedAt = new Date();
          revokedVaultIds.push(id);
          return row.revokedAt;
        },
        findLiveByKey: async (key) => {
          for (const row of creds.values()) {
            if (
              row.kind === key.kind &&
              row.provider === key.provider &&
              row.keyId === key.keyId &&
              !row.revokedAt
            ) {
              return { id: row.id };
            }
          }
          return null;
        },
      },
      encryptionKey: ENCRYPTION_KEY,
      policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      revokeOAuthToken: async (input) => {
        rfc7009Calls.push(input);
        await opts?.onRevokeOAuthToken?.();
        if (opts?.revokeResult === "throw") {
          throw new Error("vendor unreachable");
        }
        return opts?.revokeResult ?? true;
      },
    });

    return {
      store,
      creds,
      userConns,
      auditEvents,
      revokedVaultIds,
      rfc7009Calls,
    };
  }

  test("disconnectUserOAuth enforces strict actor isolation, invokes RFC 7009, revokes vault row, deletes join row, and emits audit event", async () => {
    const h = await createInMemoryHarness({ revokeResult: true });

    // Before disconnect, both Alice and Bob see their own accountLabel + canDisconnect
    expect(await h.store.connectionsFor("user-alice")).toEqual([
      {
        serverId: "treg",
        scope: "treg:call",
        connectedAt: "2026-12-25T16:00:00.000Z",
        revoked: false,
        accountLabel: "alice@treg.test",
        canDisconnect: true,
      },
    ]);

    const result = await h.store.disconnectUserOAuth({
      serverId: "treg",
      userId: "user-alice",
      by: "user-alice",
      reason: "self",
    });

    expect(result).toEqual({ vendorRevocationRequested: true });
    expect(h.rfc7009Calls).toEqual([
      {
        revokeUrl: "https://treg.to/oauth/revoke",
        token: "rt-alice-secret",
        tokenTypeHint: "refresh_token",
        clientId: "treg-cid",
        clientSecret: "treg-csec",
      },
    ]);
    // Only Alice's vault row was revoked and only Alice's join row was removed
    expect(h.revokedVaultIds).toEqual(["cred-alice"]);
    expect(h.creds.get("cred-alice")?.revokedAt).not.toBeNull();
    expect(h.creds.get("cred-bob")?.revokedAt).toBeNull();
    expect(await h.store.connectionsFor("user-alice")).toEqual([]);
    expect(await h.store.connectionsFor("user-bob")).toEqual([
      {
        serverId: "treg",
        scope: "treg:call",
        connectedAt: "2026-12-25T16:05:00.000Z",
        revoked: false,
        accountLabel: "bob@treg.test",
        canDisconnect: true,
      },
    ]);
    expect(h.auditEvents).toEqual([
      {
        eventType: "mcp.account_disconnected",
        targetType: "mcp_server",
        targetId: "treg",
        actorUserId: "user-alice",
        payload: {
          actor: "user-alice",
          server: "treg",
          owner: "user-alice",
          reason: "self",
          vendorRevocationRequested: true,
        },
      },
    ]);

    // Second disconnect is idempotent and emits no duplicate audit event
    const again = await h.store.disconnectUserOAuth({
      serverId: "treg",
      userId: "user-alice",
      by: "user-alice",
      reason: "self",
    });
    expect(again).toEqual({ vendorRevocationRequested: false });
    expect(h.auditEvents).toHaveLength(1);
  });

  test("RFC 7009 vendor failure never blocks local disconnect", async () => {
    const h = await createInMemoryHarness({ revokeResult: "throw" });

    const result = await h.store.disconnectUserOAuth({
      serverId: "treg",
      userId: "user-alice",
      by: "user-alice",
      reason: "self",
    });

    expect(result).toEqual({ vendorRevocationRequested: false });
    expect(h.creds.get("cred-alice")?.revokedAt).not.toBeNull();
    expect(await h.store.connectionsFor("user-alice")).toEqual([]);
    expect(h.creds.get("cred-bob")?.revokedAt).toBeNull();
    expect(h.auditEvents[0]?.payload).toMatchObject({
      owner: "user-alice",
      vendorRevocationRequested: false,
    });
  });

  test("concurrent invalid_grant revocation during RFC 7009 call does not abort transaction and cleans up join row idempotently", async () => {
    let simulateInvalidGrant: (() => void) | null = null;
    const h = await createInMemoryHarness({
      revokeResult: true,
      onRevokeOAuthToken: () => {
        simulateInvalidGrant?.();
      },
    });
    simulateInvalidGrant = () => {
      // Simulate concurrent invalid_grant marking cred-alice revoked while RFC 7009 is in flight
      const cred = h.creds.get("cred-alice");
      if (cred) cred.revokedAt = new Date();
    };

    const result = await h.store.disconnectUserOAuth({
      serverId: "treg",
      userId: "user-alice",
      by: "user-alice",
      reason: "self",
    });

    expect(result).toEqual({ vendorRevocationRequested: true });
    expect(await h.store.connectionsFor("user-alice")).toEqual([]);
    expect(h.auditEvents).toHaveLength(1);
    expect(h.creds.get("cred-bob")?.revokedAt).toBeNull();
  });

  test("concurrent reconnect during slow RFC 7009 disconnect preserves the newly connected credential", async () => {
    let simulateReconnect: (() => Promise<void>) | null = null;
    const h = await createInMemoryHarness({
      revokeResult: true,
      onRevokeOAuthToken: async () => {
        await simulateReconnect?.();
      },
    });
    simulateReconnect = async () => {
      // Simulate swapUserCredential rotating cred-alice -> cred-alice-2 while disconnect is in flight
      const oldCred = h.creds.get("cred-alice");
      if (oldCred) oldCred.revokedAt = new Date();
      h.creds.set("cred-alice-2", {
        id: "cred-alice-2",
        kind: "mcp_user_token",
        provider: "treg",
        keyId: "user-alice",
        encryptedValue: await encryptSecret(ENCRYPTION_KEY, "rt-alice-new"),
        metadata: {
          server: "treg",
          scope: "treg:call",
          accountLabel: "alice-new@treg.test",
        },
        revokedAt: null,
      });
      const conn = h.userConns.find(
        (row) => row.serverId === "treg" && row.userId === "user-alice",
      );
      if (conn) conn.credentialId = "cred-alice-2";
    };

    const result = await h.store.disconnectUserOAuth({
      serverId: "treg",
      userId: "user-alice",
      by: "user-alice",
      reason: "self",
    });

    expect(result).toEqual({ vendorRevocationRequested: true });
    // Newly reconnected cred-alice-2 MUST remain live and connected
    expect(h.creds.get("cred-alice-2")?.revokedAt).toBeNull();
    expect(await h.store.connectionsFor("user-alice")).toEqual([
      {
        serverId: "treg",
        scope: "treg:call",
        connectedAt: "2026-12-25T16:00:00.000Z",
        revoked: false,
        accountLabel: "alice-new@treg.test",
        canDisconnect: true,
      },
    ]);
    // No misleading disconnect audit event emitted when the newer reconnect won
    expect(h.auditEvents).toEqual([]);
  });
});
