import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import { Hono } from "hono";
import {
  checkAgentEndpoint,
  checkAgentEndpointDns,
  checkAgentWsEndpoint,
  type DnsLookup,
  EndpointNotAllowedError,
  isPrivateIp,
  strippedBody,
} from "../../src/agents/endpoint";
import { createApp } from "../../src/app";
import { DEV_ACTOR } from "../../src/auth/dev-actor";
import type { AuthService, RoleRepository } from "../../src/auth/guards";
import type { OpenBotRole } from "../../src/auth/roles";
import {
  checkComputerAddress,
  checkNavigationTarget,
  isNeverAllowedHostname,
} from "../../src/computer/target";
import { loadConfig } from "../../src/config";
import { validatePushEndpoint } from "../../src/delivery/web-push";
import { customUrlRefusal } from "../../src/plugins/catalogue";
import {
  CROSS_SITE_REFUSAL,
  corsOrigin,
  createOriginGuard,
  createSingleUserGate,
  type NetworkCaller,
  ownOriginOnThisMachine,
  SINGLE_USER_HOST_REFUSAL,
  SINGLE_USER_MACHINE_REFUSAL,
  singleUserRefusal,
} from "../../src/request-trust";
import {
  inlineToolImages,
  safeDownload,
  TOOL_IMAGE_HOSTS,
} from "../../src/tool-images";
import { testEnvironment } from "../support/environment";

const GUARD_CFG = {
  browserOrigins: ["https://app.supabots.example"],
  recorder: { extraExtensionIds: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] },
};
const CORE_PRIVATE_HOSTS =
  "127.0.0.1 10.0.0.1 172.16.0.1 192.168.1.1 169.254.169.254 0.0.0.0 [::1] [::ffff:127.0.0.1] [::ffff:169.254.169.254] [fc00::1] [fd12::1] [fe80::1]".split(
    " ",
  );

const originApp = () => {
  const app = new Hono();
  app.use("/api/*", createOriginGuard(GUARD_CFG));
  app.all("/api/*", (c) => c.json({ ok: true, path: c.req.path }));
  return app;
};

const singleUserApp = (
  access?: { thisMachineOnly: boolean; hosts: string[] },
  except?: (req: Request) => boolean,
) => {
  const app = new Hono();
  app.use("*", createSingleUserGate(access, except));
  app.all("*", (c) => c.json({ ok: true }));
  return app;
};

const mockAuth = (
  user: { id: string; email: string; role?: OpenBotRole } | null,
  roles: OpenBotRole[] = [],
): { auth: AuthService; roleRepository: RoleRepository } => ({
  auth: {
    handler: () => new Response("auth"),
    api: { getSession: async () => (user ? { user } : null) },
  },
  roleRepository: { rolesForUser: async () => roles },
});

const hostReq = (host: string, extra?: Record<string, string>) =>
  new Request("http://localhost:3001/api/me", { headers: { host, ...extra } });

describe("HTTP trust tiers: createOriginGuard and CORS", () => {
  test("blocks cross-site/same-site Fetch Metadata, Origin mismatches, WebSocket upgrades, and traversal bypasses; allows trusted origins", async () => {
    const app = originApp();
    const url = "http://localhost:3001/api/items";
    const statusOf = async (
      target: string,
      headers?: Record<string, string>,
      method = "POST",
    ) => (await app.request(target, { method, headers })).status;

    const badHeaders: readonly Record<string, string>[] = [
      { "Sec-Fetch-Site": "cross-site" },
      { "Sec-Fetch-Site": "same-site" },
      { Origin: "https://evil.example" },
      { Origin: "null" },
      {
        Host: "localhost:3001",
        Origin: "https://localhost:3001",
        "Sec-Fetch-Site": "cross-site",
      },
    ];
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const headers of badHeaders) {
        const res = await app.request(url, { method, headers });
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: CROSS_SITE_REFUSAL });
      }
    }

    const xSite = {
      Origin: "https://evil.example",
      "Sec-Fetch-Site": "cross-site",
    };
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      expect(await statusOf(url, xSite, method)).toBe(200);
    }
    expect(
      await statusOf(
        "http://localhost:3001/api/stream",
        { Upgrade: "websocket", ...xSite },
        "GET",
      ),
    ).toBe(403);

    expect(
      await statusOf("http://app.internal:3001/api/items", {
        Host: "supabots.example",
        Origin: "https://supabots.example",
        "Sec-Fetch-Site": "same-origin",
      }),
    ).toBe(200);

    for (const origin of [
      "https://app.supabots.example",
      "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/",
    ]) {
      expect(
        await statusOf(url, { Origin: origin, "Sec-Fetch-Site": "cross-site" }),
      ).toBe(200);
    }
    expect(
      await statusOf(url, {
        Origin: "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      }),
    ).toBe(403);
    expect(await statusOf(url)).toBe(200);

    const cors = corsOrigin(GUARD_CFG);
    expect(cors("https://app.supabots.example")).toBe(
      "https://app.supabots.example",
    );
    expect(cors("https://evil.example")).toBeNull();

    for (const path of [
      "/api/auth/callback/okta",
      "/api/recorder/connections",
    ]) {
      expect(await statusOf(`http://localhost:3001${path}`, xSite)).toBe(200);
    }
    for (const [method, path] of [
      ["POST", "/api/auth/%2e%2e/secrets"],
      ["POST", "/api/auth/../admin/people"],
      ["POST", "/api/%61uth/callback/okta"],
      ["DELETE", "/api/recorder/connections"],
      ["POST", "/api/recorder/%63onnections"],
    ] as const) {
      expect(
        await statusOf(`http://localhost:3001${path}`, xSite, method),
      ).toBe(403);
    }
  });
});

describe("HTTP trust tiers: createSingleUserGate and DNS-rebinding defenses", () => {
  test("admits loopback peers with loopback Hosts, rejects DNS-rebinding Hosts and remote peers, and enforces LAN opt-in", async () => {
    const app = singleUserApp({ thisMachineOnly: true, hosts: [] });
    for (const peer of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
      for (const host of "localhost localhost:3001 127.0.0.1:3001 [::1]:3001".split(
        " ",
      )) {
        const res = await app.fetch(hostReq(host), {
          caller: { address: peer },
        });
        expect(res.status).toBe(200);
      }
    }
    for (const evil of "rebind.attacker.test:3001 127.0.0.1.attacker.test sub.localhost:3001 localhost@attacker.test".split(
      " ",
    )) {
      const res = await app.fetch(hostReq(evil), {
        caller: { address: "127.0.0.1" },
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: SINGLE_USER_HOST_REFUSAL });
    }
    for (const remote of ["192.168.1.50", "10.0.0.9", "203.0.113.5", null]) {
      const res = await app.fetch(hostReq("localhost:3001"), {
        caller: { address: remote },
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: SINGLE_USER_MACHINE_REFUSAL });
    }

    const lan = singleUserApp(
      { thisMachineOnly: false, hosts: ["supabots.lan"] },
      (r) => r.headers.get("x-service-token") === "ok",
    );
    const lanEnv: { caller: NetworkCaller } = {
      caller: { address: "192.168.1.50" },
    };
    const lanStatus = async (host: string, extra?: Record<string, string>) =>
      (await lan.fetch(hostReq(host, extra), lanEnv)).status;
    expect(await lanStatus("192.168.1.10:3001")).toBe(200);
    expect(await lanStatus("supabots.lan:3001")).toBe(200);
    expect(await lanStatus("rebind.evil:3001")).toBe(403);
    expect(
      await lanStatus("rebind.evil:3001", { "x-service-token": "ok" }),
    ).toBe(200);

    const localReq = hostReq("localhost:3001");
    expect(singleUserRefusal(localReq, undefined, undefined)).toBeNull();
    expect(
      ownOriginOnThisMachine(
        localReq,
        { address: "127.0.0.1" },
        { singleUser: true },
      ),
    ).toBe("http://localhost:3001");
    expect(
      ownOriginOnThisMachine(
        localReq,
        { address: "10.0.0.5" },
        { singleUser: true },
      ),
    ).toBeNull();
    expect(
      ownOriginOnThisMachine(localReq, undefined, { singleUser: true }),
    ).toBeNull();
  });
});

describe("HTTP trust tiers: SSRF private-IP validators across modules", () => {
  test("agents/endpoint isPrivateIp, checkAgentEndpointDns (offline), and strippedBody enforce SSRF boundaries", async () => {
    const extraPrivate = [
      ..."172.31.255.255 100.64.0.1 100.100.100.200 :: 64:ff9b::169.254.169.254 not-an-ip".split(
        " ",
      ),
      "",
    ];
    for (const ip of [...CORE_PRIVATE_HOSTS, ...extraPrivate]) {
      expect(isPrivateIp(ip)).toBe(true);
    }
    for (const pub of "8.8.8.8 1.1.1.1 172.15.255.255 172.32.0.1 2606:4700:4700::1111 2001:4860:4860::8888".split(
      " ",
    )) {
      expect(isPrivateIp(pub)).toBe(false);
    }
    // KNOWN_DEFECT_PHASE5: server/src/agents/endpoint.ts `isPrivateIp` does not block IPv4 multicast (224.0.0.0/4)
    // or IPv6 multicast (ff00::/8), diverging from server/src/delivery/web-push.ts which rejects both.
    expect(isPrivateIp("224.0.0.1")).toBe(false);
    expect(isPrivateIp("ff02::1")).toBe(false);

    const dnsCases: readonly [DnsLookup, boolean][] = [
      [async () => [{ address: "169.254.169.254" }], true],
      [async () => [{ address: "8.8.8.8" }, { address: "127.0.0.1" }], false],
      [
        async () => {
          throw new Error("ENOTFOUND");
        },
        false,
      ],
    ];
    for (const [dnsLookup, allowPrivateHosts] of dnsCases) {
      const verdict = await checkAgentEndpointDns(
        "https://agent.example/ag-ui",
        {
          allowPrivateHosts,
          dnsLookup,
        },
      );
      expect(verdict.allowed).toBe(false);
    }
    expect(checkAgentEndpoint("https://8.8.8.8/ag-ui").allowed).toBe(true);
    expect(checkAgentWsEndpoint("wss://169.254.169.254/ws").allowed).toBe(
      false,
    );

    const scrubbed = strippedBody(
      JSON.stringify({
        threadId: "t1",
        forwardedProps: { openbotRun: "jwt", apiKey: "secret" },
        mcpServers: [{ url: "https://x" }],
      }),
    );
    expect(String(scrubbed.body)).not.toMatch(/openbotRun|mcpServers|secret/);
    expect(() => strippedBody("not-json")).toThrow(EndpointNotAllowedError);
  });

  test("computer/target, delivery/web-push, tool-images, and catalogue customUrlRefusal enforce SSRF & lock parity gaps", async () => {
    for (const host of CORE_PRIVATE_HOSTS) {
      expect(checkNavigationTarget(`http://${host}/`).allowed).toBe(false);
      expect(validatePushEndpoint(`https://${host}/push`).ok).toBe(false);
    }
    for (const pub of ["8.8.8.8", "1.1.1.1", "[2606:4700:4700::1111]"]) {
      expect(checkNavigationTarget(`https://${pub}/`).allowed).toBe(true);
      expect(validatePushEndpoint(`https://${pub}/push`).ok).toBe(true);
    }
    for (const meta of "169.254.169.254 169.254.170.2 100.100.100.200 metadata.google.internal. metadata.goog [fd00:ec2::254]".split(
      " ",
    )) {
      expect(isNeverAllowedHostname(meta)).toBe(true);
      expect(checkComputerAddress(`http://${meta}/`).allowed).toBe(false);
    }
    // KNOWN_DEFECT_PHASE5: server/src/computer/target.ts `isPrivateIpv4` omits CGNAT (100.64.0.0/10, except
    // 100.100.100.200) and non-zero 0.0.0.0/8 (e.g. 0.0.0.1), unlike agents/endpoint.ts and delivery/web-push.ts.
    expect(checkNavigationTarget("http://100.64.0.1/").allowed).toBe(true);
    expect(checkNavigationTarget("http://0.0.0.1/").allowed).toBe(true);

    for (const badPush of [
      "http://fcm.googleapis.com/push",
      "https://user:pass@fcm.googleapis.com/push",
      "https://localhost/push",
      "https://100.64.0.1/push",
      "https://224.0.0.1/push",
      "https://[ff02::1]/push",
    ]) {
      expect(validatePushEndpoint(badPush).ok).toBe(false);
    }
    // KNOWN_DEFECT_PHASE5: server/src/delivery/web-push.ts `validatePushEndpoint` does not strip trailing DNS dots,
    // does not check `metadata.goog`, and does not unwrap NAT64 (`64:ff9b::/96`) or IPv4-compatible (`::/96`)
    // IPv6 embeddings — allowing these SSRF bypass spellings through validation.
    for (const bypass of [
      "https://localhost./push",
      "https://metadata.google.internal./push",
      "https://metadata.goog/push",
      "https://[64:ff9b::169.254.169.254]/push",
      "https://[::169.254.169.254]/push",
    ]) {
      expect(validatePushEndpoint(bypass).ok).toBe(true);
    }

    const dl = safeDownload(TOOL_IMAGE_HOSTS);
    await expect(
      dl(new URL("http://storage.composio.dev/a.png")),
    ).rejects.toThrow("Only https image links are allowed.");
    await expect(dl(new URL("https://169.254.169.254/a.png"))).rejects.toThrow(
      "not in the image allowlist",
    );
    let called = 0;
    const msgs: Message[] = [
      {
        id: "t1",
        role: "tool",
        toolCallId: "tc1",
        content: JSON.stringify({
          name: "x.png",
          mimetype: "image/png",
          s3url: "https://169.254.169.254/x.png",
        }),
      },
    ];
    const inlined = await inlineToolImages(msgs, {
      download: async () => {
        called += 1;
        return { data: new Uint8Array() };
      },
    });
    expect(called).toBe(0);
    expect(JSON.stringify(inlined)).toContain(
      "its address is not one this server may fetch",
    );

    for (const badMcp of "http://mcp.example.com/sse https://127.0.0.1/mcp https://169.254.169.254/mcp https://[::1]/mcp https://metadata.goog/mcp https://metadata.google.internal./mcp https://service.default.svc/mcp https://mcp.example.com/sse?api_key=leak".split(
      " ",
    )) {
      expect(customUrlRefusal(badMcp)).not.toBeNull();
    }
    expect(customUrlRefusal("https://mcp.example.com/v1")).toBeNull();
  });
});

describe("HTTP trust tiers: core Hono createApp boundaries (zero Postgres / zero network)", () => {
  test("public endpoints never leak secrets; origin guard runs before auth; RBAC & personal front door hold", async () => {
    const cfg = loadConfig(
      testEnvironment({
        INTELLIGENCE_API_KEY: "secret-intel-999",
        COPILOTKIT_LICENSE_TOKEN: "secret-license-999",
        BETTER_AUTH_SECRET: "secret-auth-999-long-enough-value",
      }),
    );
    const appWith = (
      user: { id: string; email: string } | null,
      roles: OpenBotRole[] = [],
    ) => {
      const m = mockAuth(user, roles);
      return createApp(cfg, m.auth, m.roleRepository);
    };

    const unauthApp = appWith(null);
    expect(await (await unauthApp.request("/health")).json()).toEqual({
      status: "ok",
    });
    const caps = await (await unauthApp.request("/api/capabilities")).text();
    expect(caps).not.toMatch(
      /secret-intel-999|secret-license-999|secret-auth-999|postgres:\/\//,
    );

    const xPost = await unauthApp.request("/api/me/onboarding", {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        "Sec-Fetch-Site": "cross-site",
      },
    });
    expect(xPost.status).toBe(403);
    expect(await xPost.json()).toEqual({ error: CROSS_SITE_REFUSAL });

    expect((await unauthApp.request("/api/me")).status).toBe(401);
    expect(
      (await appWith({ id: "u1", email: "u1@test" }, []).request("/api/me"))
        .status,
    ).toBe(403);
    const userApp = appWith({ id: "u2", email: "u2@test" }, ["user"]);
    expect((await userApp.request("/api/me")).status).toBe(200);
    const adminDenied = await userApp.request("/api/admin/status");
    expect(adminDenied.status).toBe(403);
    expect(await adminDenied.json()).toEqual({
      error: "Only an admin can do this.",
    });
    const adminApp = appWith({ id: "a1", email: "a1@test" }, ["admin"]);
    expect(await (await adminApp.request("/api/admin/status")).json()).toEqual({
      status: "ok",
    });

    const personal = createApp(
      loadConfig(
        testEnvironment({
          GOOGLE_OAUTH_CLIENT_ID: undefined,
          GOOGLE_OAUTH_CLIENT_SECRET: undefined,
          BETTER_AUTH_SECRET: undefined,
          BETTER_AUTH_URL: undefined,
          INITIAL_ADMIN_EMAILS: undefined,
          SUPABOTS_EDITION: "personal",
          SUPABOTS_SINGLE_USER: "true",
          AGENT_COMPUTER_URL: "http://127.0.0.1:7000",
        }),
      ),
    );
    const remote = await personal.fetch(hostReq("localhost:3001"), {
      caller: { address: "192.168.1.99" },
    });
    expect(remote.status).toBe(403);
    expect(await remote.json()).toEqual({ error: SINGLE_USER_MACHINE_REFUSAL });

    const rebind = await personal.fetch(hostReq("rebind.evil.test:3001"), {
      caller: { address: "127.0.0.1" },
    });
    expect(rebind.status).toBe(403);
    expect(await rebind.json()).toEqual({ error: SINGLE_USER_HOST_REFUSAL });

    const local = await personal.fetch(hostReq("localhost:3001"), {
      caller: { address: "127.0.0.1" },
    });
    expect(local.status).toBe(200);
    expect(((await local.json()) as { user: { id: string } }).user.id).toBe(
      DEV_ACTOR.id,
    );
    for (const closedPath of ["/api/admin/people", "/api/auth/sso/register"]) {
      const res = await personal.request(closedPath, { method: "POST" });
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("");
    }
  });
});
