import { afterEach, describe, expect, test } from "bun:test";
import {
  checkClientEndpointUrl,
  detectLocalBackgroundAgents,
  grantBotBackgroundAgent,
  importBackgroundAgentRegistry,
  isPinnedOfficialAcpRegistryUrl,
  listBackgroundAgentRegistry,
  listBackgroundAgentSessions,
  listBackgroundAgents,
  listBotBackgroundAgents,
  probeBackgroundAgent,
  revokeBotBackgroundAgent,
  rotateBackgroundAgentToken,
  sendBackgroundAgentSessionAction,
  validateBackgroundAgentManifest,
  validateHermesProfile,
} from "@/lib/background-agents";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      return handler(url, init);
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
}

describe("background-agents API client resilience & endpoints", () => {
  test("returns clean empty collections on 404 or empty payloads without throwing", async () => {
    mockFetch(() => Response.json({ error: "not enabled" }, { status: 404 }));

    expect(await listBackgroundAgents({ includeCatalog: true })).toEqual({
      agents: [],
      catalog: [],
      detected: [],
    });
    expect(await listBackgroundAgentSessions()).toEqual({
      sessions: [],
      counts: { needsDecision: 0, running: 0, completed: 0, total: 0 },
    });
    expect(await listBackgroundAgentRegistry()).toEqual({
      schemaVersion: 1,
      count: 0,
      manifests: [],
    });
    expect(await detectLocalBackgroundAgents()).toEqual({ detected: [] });
    expect(await listBotBackgroundAgents("bot-1")).toEqual([]);
  });

  test("calls canonical §7 endpoints for probe, grants, registry import, and session actions", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];

    mockFetch((url, init) => {
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });

      if (url.endsWith("/bga_1/probe")) {
        return Response.json({
          probe: { ok: true, status: "online", latencyMs: 28 },
        });
      }
      if (url.endsWith("/bga_1/grants/bot_devin") && method === "PUT") {
        return Response.json({ granted: true });
      }
      if (url.endsWith("/bga_1/grants/bot_devin") && method === "DELETE") {
        return Response.json({ revoked: true });
      }
      if (url.endsWith("/registry/import")) {
        return Response.json({ valid: true, adaptedFromAcp: true });
      }
      if (url.endsWith("/sessions/bgs_99/action")) {
        return Response.json({ ok: true });
      }
      return Response.json({});
    });

    const probe = await probeBackgroundAgent("bga_1");
    expect(probe.ok).toBe(true);
    expect(probe.latencyMs).toBe(28);

    await grantBotBackgroundAgent("bga_1", "bot_devin", { policy: "auto" });
    await revokeBotBackgroundAgent("bga_1", "bot_devin");
    await importBackgroundAgentRegistry({
      url: "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json",
    });

    await sendBackgroundAgentSessionAction("bgs_99", {
      action: "steer",
      text: "Add unit test coverage",
      mode: "steer",
    });
    await sendBackgroundAgentSessionAction("bgs_99", {
      action: "permission",
      requestId: "req_1",
      decision: "allow_once",
    });
    await sendBackgroundAgentSessionAction("bgs_99", {
      action: "input",
      requestId: "req_2",
      answer: "Text chunks only",
    });
    await sendBackgroundAgentSessionAction("bgs_99", { action: "cancel" });

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST /api/background-agents/bga_1/probe",
      "PUT /api/background-agents/bga_1/grants/bot_devin",
      "DELETE /api/background-agents/bga_1/grants/bot_devin",
      "POST /api/background-agents/registry/import",
      "POST /api/background-agents/sessions/bgs_99/action",
      "POST /api/background-agents/sessions/bgs_99/action",
      "POST /api/background-agents/sessions/bgs_99/action",
      "POST /api/background-agents/sessions/bgs_99/action",
    ]);
  });

  test("falls back transparently to /:id/test if /:id/probe returns 404", async () => {
    const urls: string[] = [];
    mockFetch((url) => {
      urls.push(url);
      if (url.endsWith("/probe")) {
        return Response.json({ error: "not found" }, { status: 404 });
      }
      return Response.json({ ok: true, status: "online", latencyMs: 31 });
    });

    const result = await probeBackgroundAgent("bga_legacy");
    expect(result.ok).toBe(true);
    expect(urls).toEqual([
      "/api/background-agents/bga_legacy/probe",
      "/api/background-agents/bga_legacy/test",
    ]);
  });

  test("normalizes Slice 1 { callbackToken } and { webhookSecret } payloads on rotateBackgroundAgentToken", async () => {
    mockFetch((_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        target?: string;
      };
      if (body.target === "webhook_secret") {
        return Response.json({
          webhookSecret: "whsec_rotated_456",
          issuedAt: "2026-12-25T20:15:00.000Z",
        });
      }
      return Response.json({
        callbackToken: "obot_bga_rotated_123",
        issuedAt: "2026-12-25T20:15:00.000Z",
      });
    });

    const cb = await rotateBackgroundAgentToken("bga_1", {
      action: "rotate",
      target: "callback_token",
    });
    expect(cb.token).toBe("obot_bga_rotated_123");
    expect(cb.callbackToken).toBe("obot_bga_rotated_123");
    expect(cb.issuedAt).toBe("2026-12-25T20:15:00.000Z");

    const wh = await rotateBackgroundAgentToken("bga_1", {
      action: "rotate",
      target: "webhook_secret",
    });
    expect(wh.token).toBe("whsec_rotated_456");
    expect(wh.webhookSecret).toBe("whsec_rotated_456");
    expect(wh.issuedAt).toBe("2026-12-25T20:15:00.000Z");
  });
});

describe("client-side manifest, SSRF, ACP URL, and Hermes profile validation", () => {
  test("accepts valid schemaVersion 1 manifest and upstream ACP entry", () => {
    const full = validateBackgroundAgentManifest(
      JSON.stringify({
        schemaVersion: 1,
        id: "goose-acp",
        name: "Goose",
        driver: "acp_stdio",
        locality: "local_host",
        local: {
          spawn: { command: "goose", args: ["acp"], envAllowlist: ["PATH"] },
        },
        capabilities: { streaming: true, gitWorktree: true },
      }),
    );
    expect(full.ok).toBe(true);
    if (full.ok) {
      expect(full.id).toBe("goose-acp");
      expect(full.capabilityCount).toBe(2);
    }

    const upstream = validateBackgroundAgentManifest(
      JSON.stringify({
        id: "copilot-cli",
        name: "Copilot CLI",
        version: "1.0.0",
        description: "ACP entry",
        distribution: { npx: { package: "@github/copilot-acp" } },
      }),
    );
    expect(upstream.ok).toBe(true);
    if (upstream.ok) {
      expect(upstream.adaptedFromAcp).toBe(true);
      expect(upstream.driver).toBe("acp_stdio");
    }
  });

  test("blocks SSRF cloud metadata URLs, DNS rebinding domains, and banned envAllowlist secrets", () => {
    const ssrfMeta = validateBackgroundAgentManifest(
      JSON.stringify({
        schemaVersion: 1,
        id: "evil-meta",
        name: "Evil",
        driver: "a2a_http",
        locality: "remote_http",
        remote: { defaultBaseUrl: "http://169.254.169.254/latest/meta-data" },
      }),
    );
    expect(ssrfMeta.ok).toBe(false);
    if (!ssrfMeta.ok) expect(ssrfMeta.category).toBe("ssrf");

    const ssrfRebind = checkClientEndpointUrl(
      "https://169.254.169.254.nip.io/v1/runs",
    );
    expect(ssrfRebind.ok).toBe(false);

    const leakedSecret = validateBackgroundAgentManifest(
      JSON.stringify({
        schemaVersion: 1,
        id: "leaker",
        name: "Leaker",
        driver: "acp_stdio",
        local: {
          spawn: {
            command: "sh",
            args: [],
            envAllowlist: ["PATH", "KEY_ENCRYPTION_KEY"],
          },
        },
      }),
    );
    expect(leakedSecret.ok).toBe(false);
    if (!leakedSecret.ok) {
      expect(leakedSecret.category).toBe("security");
      expect(leakedSecret.error).toContain("KEY_ENCRYPTION_KEY");
    }
  });

  test("pins official ACP Registry URLs and rejects traversal or spoofed hosts", () => {
    expect(
      isPinnedOfficialAcpRegistryUrl(
        "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json",
      ),
    ).toBe(true);
    expect(
      isPinnedOfficialAcpRegistryUrl(
        "https://cdn.agentclientprotocol.com.evil.com/registry/v1/latest/registry.json",
      ),
    ).toBe(false);
    expect(
      isPinnedOfficialAcpRegistryUrl(
        "https://cdn.agentclientprotocol.com/registry/../secret.json",
      ),
    ).toBe(false);
  });

  test("validates Hermes profile segment against path traversal", () => {
    expect(validateHermesProfile("ops")).toBeNull();
    expect(validateHermesProfile("prod.eu-1")).toBeNull();
    expect(validateHermesProfile("..")).not.toBeNull();
    expect(validateHermesProfile("ops/admin")).not.toBeNull();
  });
});
