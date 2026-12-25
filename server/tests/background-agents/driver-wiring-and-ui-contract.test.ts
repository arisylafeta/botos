import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  BACKGROUND_AGENT_DRIVERS,
  type BackgroundAgentDriverId,
  BackgroundAgentRemoteConfigSchema,
  DEFAULT_BACKGROUND_AGENT_LIMITS,
} from "@openbot/shared/background-agents";
import { Hono } from "hono";
import {
  type DnsLookup,
  EndpointNotAllowedError,
} from "../../src/agents/endpoint";
import type { AuditStore } from "../../src/audit";
import type { AppVariables } from "../../src/auth/guards";
import { A2aDriver } from "../../src/background-agents/drivers/a2a-driver";
import { AcpDriver } from "../../src/background-agents/drivers/acp-driver";
import { ClaudeNativeDriver } from "../../src/background-agents/drivers/claude-native-driver";
import { CliJsonlDriver } from "../../src/background-agents/drivers/cli-jsonl-driver";
import { CodexAppServerDriver } from "../../src/background-agents/drivers/codex-app-server-driver";
import type { DetectedLocalAgent as RawDetectedLocalAgent } from "../../src/background-agents/drivers/detect-local";
import { HermesGatewayDriver } from "../../src/background-agents/drivers/hermes-driver";
import { HttpAsyncDriver } from "../../src/background-agents/drivers/http-async-driver";
import { OpenClawGatewayDriver } from "../../src/background-agents/drivers/openclaw-driver";
import { PiRpcDriver } from "../../src/background-agents/drivers/pi-rpc-driver";
import {
  createDefaultDriverRegistry,
  createDriverRegistry,
} from "../../src/background-agents/drivers/registry";
import {
  type BackgroundAgentDriver,
  BACKGROUND_AGENT_DRIVERS as DRIVER_CONTRACT_IDS,
  type DriverConnectionContext,
  type DriverStartInput,
} from "../../src/background-agents/drivers/types";
import {
  type BgStreamEvent,
  createBgStreamBus,
} from "../../src/background-agents/events";
import {
  createBackgroundAgentRoutes,
  createBotBackgroundAgentRoutes,
} from "../../src/background-agents/routes";
import {
  type BackgroundAgentRuntime,
  type BgSessionDetailDto,
  type BgSessionSummaryDto,
  createBackgroundAgentRuntime,
} from "../../src/background-agents/runtime";
import type {
  BackgroundAgentBotGrantDto,
  BackgroundAgentDto,
  BgAgentRegistryStore,
  CreateBackgroundAgentInput,
  UpdateBackgroundAgentInput,
} from "../../src/background-agents/store";
import type { Database } from "../../src/db/client";
import type { BackgroundAgentRow } from "../../src/db/schema";
import { currentEdition, setEdition } from "../../src/edition";
import { createOriginGuard } from "../../src/request-trust";
import type { WorkQueue } from "../../src/work/queue";

const originalFetch = globalThis.fetch;
const originalEdition = currentEdition();

afterEach(() => {
  globalThis.fetch = originalFetch;
  setEdition(originalEdition);
});

const stubAuditStore: AuditStore = {
  insert: async () => undefined,
};

const mockDnsLookup: DnsLookup = async (hostname) => {
  const lower = hostname.toLowerCase();
  if (lower === "169.254.169.254.nip.io") {
    return [{ address: "169.254.169.254" }];
  }
  if (lower === "private-rebind.example.test") {
    return [{ address: "10.0.0.42" }];
  }
  if (lower === "loopback-alias.example.test") {
    return [{ address: "127.0.0.1" }];
  }
  if (
    lower === "public-a2a.example.test" ||
    lower === "public-redirect.example.test" ||
    lower === "public-http.example.test" ||
    lower === "public-ws.example.test"
  ) {
    return [{ address: "93.184.216.34" }];
  }
  throw new Error(`ENOTFOUND ${hostname}`);
};

function makeFakeRow(
  overrides: Partial<BackgroundAgentRow> & {
    driver: BackgroundAgentDriverId;
    endpointUrl?: string | null;
  },
): BackgroundAgentRow {
  const now = new Date();
  return {
    id: overrides.id ?? `bga_${overrides.driver}`,
    ownerUserId: "user-1",
    visibility: "private",
    defaultBotId: "bot-1",
    manifestId: overrides.manifestId ?? null,
    name: overrides.name ?? `Test ${overrides.driver}`,
    slug: overrides.slug ?? `test-${overrides.driver.replaceAll("_", "-")}`,
    description: "",
    driver: overrides.driver,
    executionLocality: overrides.executionLocality ?? "remote_http",
    authMode: overrides.authMode ?? "service_token",
    hostId: null,
    endpointUrl: overrides.endpointUrl ?? null,
    commandConfig: overrides.commandConfig ?? null,
    remoteConfig: overrides.remoteConfig ?? null,
    capabilities: {},
    limitsConfig: DEFAULT_BACKGROUND_AGENT_LIMITS,
    outboundCredentialId: null,
    webhookSecretCredentialId: null,
    deviceCredentialId: null,
    callbackTokenHash: null,
    callbackTokenIssuedAt: null,
    allowProactiveNotify: true,
    status: "offline",
    lastHeartbeatAt: null,
    lastProbeAt: null,
    lastError: null,
    enabled: true,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function makeStartInput(): DriverStartInput {
  return {
    sessionId: "bgs_ssrf_test",
    runId: "bgr_ssrf_test",
    idempotencyKey: "idem_ssrf_test",
    bot: { id: "bot-1", name: "Devin" },
    prompt: "Run security test",
    permissionMode: "read_only",
    callbacks: {
      mcpSessionUrl:
        "http://127.0.0.1:3001/api/background-agents/mcp/bgs_ssrf_test",
      webhookUrl:
        "http://127.0.0.1:3001/api/background-agents/callbacks/bgs_ssrf_test",
      claudeHookBaseUrl:
        "http://127.0.0.1:3001/api/background-agents/hooks/claude/bgs_ssrf_test",
      ephemeralToken: "bgt_test_ephemeral_token",
      runAssertion: "assertion_test",
    },
    signal: new AbortController().signal,
  };
}

describe("1. Default driver registry & production wiring", () => {
  test("createDefaultDriverRegistry resolves ALL 11 BACKGROUND_AGENT_DRIVERS with exact .id and concrete classes", () => {
    expect([...DRIVER_CONTRACT_IDS].sort()).toEqual(
      [...BACKGROUND_AGENT_DRIVERS].sort(),
    );
    expect(BACKGROUND_AGENT_DRIVERS).toHaveLength(11);

    const registry = createDefaultDriverRegistry();
    expect(registry.list().sort()).toEqual(
      [...BACKGROUND_AGENT_DRIVERS].sort(),
    );

    const expectedClasses: Record<
      BackgroundAgentDriverId,
      new (
        ...args: never[]
      ) => unknown
    > = {
      acp_stdio: AcpDriver,
      desktop_acp: AcpDriver,
      acp_remote: AcpDriver,
      a2a_http: A2aDriver,
      hermes_gateway: HermesGatewayDriver,
      openclaw_gateway: OpenClawGatewayDriver,
      http_async: HttpAsyncDriver,
      cli_jsonl: CliJsonlDriver,
      codex_app_server: CodexAppServerDriver,
      claude_native: ClaudeNativeDriver,
      pi_rpc: PiRpcDriver,
    };

    for (const driverId of BACKGROUND_AGENT_DRIVERS) {
      expect(registry.has(driverId)).toBe(true);
      const driver = registry.require(driverId);
      expect(driver.id).toBe(driverId);
      expect(registry.get(driverId)).toBe(driver);
      expect(driver).toBeInstanceOf(expectedClasses[driverId]);
    }
  });

  test("server/src/index.ts wires createDefaultDriverRegistry() and createAgentWebSocketFactory()", () => {
    const indexSrc = readFileSync(
      path.resolve(import.meta.dir, "../../src/index.ts"),
      "utf8",
    );
    expect(indexSrc).toContain("createDefaultDriverRegistry()");
    expect(indexSrc).toContain("createAgentWebSocketFactory(");
    expect(indexSrc).not.toMatch(
      /backgroundAgentDriverRegistry\s*=\s*createDriverRegistry\(\s*\)/,
    );
  });
});

describe("2. SSRF-hardened fetchFn & WS endpoint guard across ALL 5 remote drivers", () => {
  test("POST /api/background-agents/probe rejects 169.254.169.254.nip.io, private IPs, loopback, and mid-probe redirects with 422 and zero dialled requests", async () => {
    const registry = createDefaultDriverRegistry();
    let underlyingFetchCalls = 0;
    let underlyingWsCalls = 0;

    const spyFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://public-a2a.example.test/")) {
        return new Response(null, {
          status: 302,
          headers: { Location: "http://169.254.169.254/latest/meta-data" },
        });
      }
      if (url.startsWith("https://public-redirect.example.test/")) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: "https://169.254.169.254.nip.io/v1/capabilities",
          },
        });
      }
      underlyingFetchCalls += 1;
      throw new Error(`Unexpected dial to ${url}`);
    }) as unknown as typeof fetch;

    const spyWs = (url: string) => {
      underlyingWsCalls += 1;
      throw new Error(`Unexpected WS dial to ${url}`);
    };

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/background-agents",
      createBackgroundAgentRoutes({
        enabled: true,
        requireUser: async (c, next) => {
          c.set("actor", {
            id: "user-1",
            email: "admin@example.test",
            role: "admin",
          });
          await next();
        },
        store: {} as BgAgentRegistryStore,
        runtime: {
          driverRegistry: registry,
          streamBus: createBgStreamBus(),
          now: () => new Date(),
        } as unknown as BackgroundAgentRuntime,
        registryFetchOptions: {
          allowPrivateHosts: false,
          dnsLookup: mockDnsLookup,
          fetchImpl: spyFetch,
          createWebSocketImpl: spyWs,
        },
      }),
    );

    const blockedCases: Array<{
      driver: BackgroundAgentDriverId;
      endpointUrl: string;
      outboundSecret?: string;
    }> = [
      {
        driver: "a2a_http",
        endpointUrl: "https://169.254.169.254.nip.io/agent",
      },
      {
        driver: "hermes_gateway",
        endpointUrl: "https://169.254.169.254.nip.io:8642",
        outboundSecret: "hermes_secret_key_over_16_chars",
      },
      {
        driver: "openclaw_gateway",
        endpointUrl: "ws://169.254.169.254.nip.io:18789",
      },
      {
        driver: "openclaw_gateway",
        endpointUrl: "https://169.254.169.254.nip.io:18789",
      },
      {
        driver: "http_async",
        endpointUrl: "https://169.254.169.254.nip.io/api",
      },
      {
        driver: "acp_remote",
        endpointUrl: "https://169.254.169.254.nip.io/acp",
      },
      {
        driver: "a2a_http",
        endpointUrl: "https://private-rebind.example.test/agent",
      },
      {
        driver: "openclaw_gateway",
        endpointUrl: "ws://private-rebind.example.test:18789",
      },
      {
        driver: "hermes_gateway",
        endpointUrl: "http://127.0.0.1:8642",
        outboundSecret: "hermes_secret_key_over_16_chars",
      },
      {
        driver: "openclaw_gateway",
        endpointUrl: "ws://127.0.0.1:18789",
      },
    ];

    for (const testCase of blockedCases) {
      const res = await app.request("/api/background-agents/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          driver: testCase.driver,
          executionLocality: "remote_http",
          endpointUrl: testCase.endpointUrl,
          ...(testCase.outboundSecret
            ? { outboundSecret: testCase.outboundSecret }
            : {}),
        }),
      });
      expect(res.status).toBe(422);
      const body = (await res.json()) as { code?: string; error?: string };
      expect(body.code).toBe("endpoint_not_allowed");
    }

    // Mid-probe HTTP redirect to cloud metadata & nip.io must ALSO fail closed with 422!
    const a2aRedirectRes = await app.request("/api/background-agents/probe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        driver: "a2a_http",
        executionLocality: "remote_http",
        endpointUrl: "https://public-a2a.example.test/agent",
      }),
    });
    expect(a2aRedirectRes.status).toBe(422);
    expect(((await a2aRedirectRes.json()) as { code?: string }).code).toBe(
      "endpoint_not_allowed",
    );

    const hermesRedirectRes = await app.request(
      "/api/background-agents/probe",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          driver: "hermes_gateway",
          executionLocality: "remote_http",
          endpointUrl: "https://public-redirect.example.test",
          outboundSecret: "hermes_secret_key_over_16_chars",
        }),
      },
    );
    expect(hermesRedirectRes.status).toBe(422);
    expect(((await hermesRedirectRes.json()) as { code?: string }).code).toBe(
      "endpoint_not_allowed",
    );

    expect(underlyingFetchCalls).toBe(0);
    expect(underlyingWsCalls).toBe(0);
  });

  test("runtime.resolveDriverConnectionContext injects SSRF-hardened fetchFn & WS guard for ALL 5 remote drivers during live dispatch", async () => {
    const registry = createDefaultDriverRegistry();
    let dialledHttp = 0;
    let dialledWs = 0;

    const runtime = createBackgroundAgentRuntime({
      database: {} as Database,
      queue: {} as WorkQueue,
      driverRegistry: registry,
      encryptionKey: "0123456789abcdef0123456789abcdef",
      auditStore: stubAuditStore,
      callbackBaseUrl: "http://127.0.0.1:3001",
      endpointOptions: {
        allowPrivateHosts: false,
        dnsLookup: mockDnsLookup,
        fetchImpl: (async (url: RequestInfo | URL) => {
          dialledHttp += 1;
          throw new Error(`Should never dial ${url}`);
        }) as unknown as typeof fetch,
        createWebSocketImpl: (url: string) => {
          dialledWs += 1;
          throw new Error(`Should never dial WS ${url}`);
        },
      },
    });

    const remoteTargets: Array<{
      driver: BackgroundAgentDriverId;
      endpointUrl: string;
      remoteConfig?: BackgroundAgentRow["remoteConfig"];
    }> = [
      {
        driver: "a2a_http",
        endpointUrl: "https://169.254.169.254.nip.io/agent",
      },
      {
        driver: "hermes_gateway",
        endpointUrl: "https://169.254.169.254.nip.io:8642",
      },
      {
        driver: "openclaw_gateway",
        endpointUrl: "ws://169.254.169.254.nip.io:18789",
      },
      {
        driver: "openclaw_gateway",
        endpointUrl: "https://private-rebind.example.test:18789",
        remoteConfig: { transportMode: "http_responses" },
      },
      {
        driver: "http_async",
        endpointUrl: "https://169.254.169.254.nip.io/runs",
      },
      {
        driver: "acp_remote",
        endpointUrl: "https://private-rebind.example.test/acp",
      },
    ];

    for (const target of remoteTargets) {
      const row = makeFakeRow({
        driver: target.driver,
        endpointUrl: target.endpointUrl,
        remoteConfig: target.remoteConfig ?? null,
      });
      const ctx = await runtime.resolveDriverConnectionContext(row);
      expect(typeof ctx.fetchFn).toBe("function");
      expect(typeof ctx.createWebSocket).toBe("function");

      if (target.endpointUrl.startsWith("ws")) {
        await expect(
          ctx.createWebSocket?.(target.endpointUrl),
        ).rejects.toBeInstanceOf(EndpointNotAllowedError);
      } else {
        await expect(ctx.fetchFn?.(target.endpointUrl)).rejects.toBeInstanceOf(
          EndpointNotAllowedError,
        );
      }

      // Live driver dispatch MUST also fail closed before dialing!
      const driver = registry.require(target.driver);
      // Supply a valid Hermes token in-memory so Hermes reaches fetchFn rather than failing token-length first.
      if (target.driver === "hermes_gateway") {
        ctx.secrets = {
          ...ctx.secrets,
          outboundToken: "hermes_secret_key_over_16_chars",
        };
      }
      await expect(
        driver.startOrResumeRun(ctx, makeStartInput(), () => {}),
      ).rejects.toThrow(/will not dial|not allowed|refused|metadata|private/i);
    }

    expect(dialledHttp).toBe(0);
    expect(dialledWs).toBe(0);
  });
});

describe("3. GET/POST /api/background-agents/detect-local edition boundary, TTL cache & origin guard", () => {
  const sampleDetected: RawDetectedLocalAgent[] = [
    {
      id: "claude-code",
      name: "Claude Code",
      installed: true,
      binary: "claude",
      binaryPath: "/usr/local/bin/claude",
      version: "2.1.330",
      authStatus: "ready",
      authSource: "cli_status",
      driver: "acp_stdio",
      nativeUpgradeDriver: "claude_native",
      defaultArgs: ["-y", "@agentclientprotocol/claude-agent-acp"],
    },
    {
      id: "codex",
      name: "OpenAI Codex",
      installed: true,
      binary: "codex",
      binaryPath: "/usr/local/bin/codex",
      version: "0.180.0",
      authStatus: "needs_auth",
      authSource: "none",
      loginHint: "Run `codex login` or provide OPENAI_API_KEY.",
      driver: "acp_stdio",
      nativeUpgradeDriver: "codex_app_server",
      defaultArgs: ["-y", "@agentclientprotocol/codex-acp"],
    },
    {
      id: "goose",
      name: "Goose",
      installed: false,
      authStatus: "unknown",
      authSource: "none",
      loginHint: "Run `goose configure` to choose a model provider.",
      driver: "acp_stdio",
      defaultArgs: ["acp"],
    },
  ];

  test("hosted team edition NEVER scans server host binaries and returns empty/desktop_only; personal edition caches GET and rescans POST behind createOriginGuard", async () => {
    let scanCalls = 0;
    const detectLocalFn = async () => {
      scanCalls += 1;
      return sampleDetected;
    };

    const existingAgents: BackgroundAgentDto[] = [
      {
        id: "bga_existing_claude",
        ownerUserId: "user-1",
        visibility: "private",
        defaultBotId: null,
        manifestId: "claude-code",
        name: "Claude Code",
        slug: "claude-code",
        description: "",
        driver: "acp_stdio",
        executionLocality: "local_host",
        authMode: "consumer_oauth",
        hostId: null,
        endpointUrl: null,
        commandConfig: null,
        remoteConfig: null,
        capabilities: {},
        limitsConfig: DEFAULT_BACKGROUND_AGENT_LIMITS,
        grantedBotIds: [],
        grantPolicies: {},
        hasOutboundCredential: false,
        hasWebhookSecret: false,
        hasDeviceCredential: false,
        hasCallbackToken: false,
        callbackTokenIssuedAt: null,
        allowProactiveNotify: true,
        status: "online",
        lastHeartbeatAt: null,
        lastProbeAt: null,
        lastError: null,
        enabled: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    const originGuard = createOriginGuard({
      browserOrigins: ["http://localhost:5173"],
      recorder: { extraExtensionIds: [] },
    });

    const buildApp = (opts?: { allowLocalHostDetect?: boolean }) => {
      const app = new Hono<{ Variables: AppVariables }>();
      app.use("/api/*", originGuard);
      app.route(
        "/api/background-agents",
        createBackgroundAgentRoutes({
          enabled: true,
          requireUser: async (c, next) => {
            c.set("actor", {
              id: "user-1",
              email: "user-1@example.test",
              role: "user",
            });
            await next();
          },
          store: {
            list: async () => existingAgents,
          } as unknown as BgAgentRegistryStore,
          detectLocalFn,
          detectLocalCacheTtlMs: 60_000,
          ...(opts?.allowLocalHostDetect !== undefined
            ? { allowLocalHostDetect: opts.allowLocalHostDetect }
            : {}),
        }),
      );
      return app;
    };

    // 1. Hosted `team` edition MUST return empty/desktop_only with ZERO server binary scans
    setEdition("team");
    const teamApp = buildApp();
    const teamGet = await teamApp.request(
      "/api/background-agents/detect-local",
    );
    expect(teamGet.status).toBe(200);
    expect(await teamGet.json()).toEqual({
      detected: [],
      scope: "desktop_only",
      cached: false,
      scannedAt: null,
    });

    const teamPost = await teamApp.request(
      "/api/background-agents/detect-local",
      {
        method: "POST",
        headers: { Origin: "http://localhost:5173" },
      },
    );
    expect(teamPost.status).toBe(200);
    expect(await teamPost.json()).toEqual({
      detected: [],
      scope: "desktop_only",
      cached: false,
      scannedAt: null,
    });

    const teamListInclude = await teamApp.request(
      "/api/background-agents?include=detected",
    );
    expect(teamListInclude.status).toBe(200);
    const teamListJson = (await teamListInclude.json()) as {
      detected?: unknown[];
    };
    expect(teamListJson.detected).toEqual([]);
    expect(scanCalls).toBe(0);

    // 2. Explicit local-host opt-in in `team` edition enables scanning
    const teamOptInApp = buildApp({ allowLocalHostDetect: true });
    const teamOptInRes = await teamOptInApp.request(
      "/api/background-agents/detect-local",
    );
    expect(teamOptInRes.status).toBe(200);
    const teamOptInJson = (await teamOptInRes.json()) as {
      detected: unknown[];
      scope: string;
    };
    expect(teamOptInJson.scope).toBe("local_host");
    expect(teamOptInJson.detected).toHaveLength(2);
    expect(scanCalls).toBe(1);

    // 3. `personal` edition caches GET, filters uninstalled targets, hydrates UI contract fields,
    //    rejects cross-site POST via createOriginGuard (403), and forces rescan on trusted POST!
    setEdition("personal");
    scanCalls = 0;
    const personalApp = buildApp();

    const firstGet = await personalApp.request(
      "/api/background-agents/detect-local",
    );
    expect(firstGet.status).toBe(200);
    const firstBody = (await firstGet.json()) as {
      scope: string;
      cached: boolean;
      scannedAt: string;
      detected: Array<Record<string, unknown>>;
    };
    expect(firstBody.scope).toBe("local_host");
    expect(firstBody.cached).toBe(false);
    expect(typeof firstBody.scannedAt).toBe("string");
    expect(scanCalls).toBe(1);
    // Uninstalled `goose` is filtered out; only installed CLIs are returned in exact UI shape
    expect(firstBody.detected).toHaveLength(2);
    expect(firstBody.detected[0]).toMatchObject({
      id: "claude-code",
      manifestId: "claude-code",
      name: "Claude Code",
      driver: "acp_stdio",
      nativeUpgradeDriver: "claude_native",
      mark: "claude",
      binaryPath: "/usr/local/bin/claude",
      command: "npx",
      version: "2.1.330",
      authStatus: "ready",
      alreadyEnabled: true,
      registeredAgentId: "bga_existing_claude",
      worktreeSupported: true,
    });
    expect(Array.isArray(firstBody.detected[0]?.args)).toBe(true);
    expect(firstBody.detected[1]).toMatchObject({
      id: "codex",
      manifestId: "codex",
      name: "OpenAI Codex",
      mark: "openai",
      authStatus: "needs_auth",
      loginCommand: "codex login",
      alreadyEnabled: false,
      registeredAgentId: null,
    });

    // Second GET hits TTL cache without re-scanning
    const secondGet = await personalApp.request(
      "/api/background-agents/detect-local",
    );
    expect(secondGet.status).toBe(200);
    expect(((await secondGet.json()) as { cached: boolean }).cached).toBe(true);
    expect(scanCalls).toBe(1);

    // Cross-site POST MUST be blocked with 403 by createOriginGuard without scanning
    const crossSitePost = await personalApp.request(
      "/api/background-agents/detect-local",
      {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          "Sec-Fetch-Site": "cross-site",
        },
      },
    );
    expect(crossSitePost.status).toBe(403);
    expect(scanCalls).toBe(1);

    // Trusted same-origin POST forces fresh rescan
    const trustedPost = await personalApp.request(
      "/api/background-agents/detect-local",
      {
        method: "POST",
        headers: { Origin: "http://localhost:5173" },
      },
    );
    expect(trustedPost.status).toBe(200);
    expect(((await trustedPost.json()) as { cached: boolean }).cached).toBe(
      false,
    );
    expect(scanCalls).toBe(2);
  });
});

describe("4. Backend Hono Routes & SSE Stream API Contract Verification", () => {
  test("all Background Agent REST, Bot-grant, session action & SSE stream contracts work cleanly end-to-end", async () => {
    setEdition("personal");
    const streamBus = createBgStreamBus();
    const registry = createDefaultDriverRegistry();
    const nowIso = new Date().toISOString();

    const agentsById = new Map<string, BackgroundAgentDto>();
    const grantsByAgent = new Map<
      string,
      Map<string, BackgroundAgentBotGrantDto>
    >();
    const recordedActions: Array<Record<string, unknown>> = [];

    const hydrateGrants = (dto: BackgroundAgentDto): BackgroundAgentDto => {
      const grants = [...(grantsByAgent.get(dto.id)?.values() ?? [])];
      const grantPolicies: Record<string, "auto" | "ask"> = {};
      for (const g of grants) {
        grantPolicies[g.botId] = g.policy;
      }
      return {
        ...dto,
        grantedBotIds: grants.map((g) => g.botId),
        grantPolicies,
      };
    };

    const inMemoryStore = {
      async list() {
        return [...agentsById.values()].map(hydrateGrants);
      },
      async get(_actor: unknown, id: string) {
        const found = agentsById.get(id);
        if (!found) throw new Error("Not found");
        return hydrateGrants(found);
      },
      async create(_actor: unknown, input: CreateBackgroundAgentInput) {
        const id = `bga_${agentsById.size + 1}`;
        const dto: BackgroundAgentDto = {
          id,
          ownerUserId: "user-1",
          visibility: input.visibility ?? "private",
          defaultBotId: input.defaultBotId ?? null,
          manifestId: input.manifestId ?? null,
          name: input.name,
          slug:
            input.slug ?? input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
          description: input.description ?? "",
          driver: input.driver,
          executionLocality: input.executionLocality,
          authMode: input.authMode ?? "api_key",
          hostId: input.hostId ?? null,
          endpointUrl: input.endpointUrl ?? null,
          commandConfig: input.commandConfig ?? null,
          remoteConfig: input.remoteConfig ?? null,
          capabilities: input.capabilities ?? {},
          limitsConfig: {
            ...DEFAULT_BACKGROUND_AGENT_LIMITS,
            ...(input.limitsConfig ?? {}),
          },
          grantedBotIds: [],
          grantPolicies: {},
          hasOutboundCredential: Boolean(input.outboundSecret),
          hasWebhookSecret: Boolean(input.webhookSecret),
          hasDeviceCredential: Boolean(input.deviceKey),
          hasCallbackToken: Boolean(input.issueCallbackToken),
          callbackTokenIssuedAt: input.issueCallbackToken ? nowIso : null,
          allowProactiveNotify: input.allowProactiveNotify ?? true,
          status: "online",
          lastHeartbeatAt: nowIso,
          lastProbeAt: nowIso,
          lastError: null,
          enabled: input.enabled ?? true,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        agentsById.set(id, dto);
        return {
          agent: hydrateGrants(dto),
          ...(input.issueCallbackToken
            ? { callbackToken: `obot_bga_initial_${id}` }
            : {}),
        };
      },
      async update(
        _actor: unknown,
        id: string,
        input: UpdateBackgroundAgentInput,
      ) {
        const current = agentsById.get(id)!;
        const updated: BackgroundAgentDto = {
          ...current,
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          updatedAt: new Date().toISOString(),
        };
        agentsById.set(id, updated);
        return hydrateGrants(updated);
      },
      async delete(_actor: unknown, id: string) {
        agentsById.delete(id);
        grantsByAgent.delete(id);
        return { deleted: true, id, revokedCredentialIds: [] };
      },
      async rotateCallbackToken(_actor: unknown, id: string) {
        return {
          callbackToken: `obot_bga_rotated_${id}`,
          issuedAt: nowIso,
        };
      },
      async revokeCallbackToken() {},
      async rotateWebhookSecret(_actor: unknown, id: string) {
        return {
          webhookSecret: `whsec_rotated_${id}`,
          issuedAt: nowIso,
        };
      },
      async revokeWebhookSecret() {},
      async listGrantsForAgent(_actor: unknown, id: string) {
        return [...(grantsByAgent.get(id)?.values() ?? [])];
      },
      async getGrant(_actor: unknown, id: string, botId: string) {
        const g = grantsByAgent.get(id)?.get(botId) ?? null;
        return { granted: Boolean(g), grant: g };
      },
      async grantBot(
        _actor: unknown,
        id: string,
        botId: string,
        options?: { policy?: "auto" | "ask" },
      ) {
        const grant: BackgroundAgentBotGrantDto = {
          backgroundAgentId: id,
          botId,
          policy: options?.policy ?? "auto",
          grantedBy: "user-1",
          grantedAs: "owner",
          grantedAt: nowIso,
        };
        const map = grantsByAgent.get(id) ?? new Map();
        map.set(botId, grant);
        grantsByAgent.set(id, map);
        return grant;
      },
      async revokeBot(_actor: unknown, id: string, botId: string) {
        const existed = grantsByAgent.get(id)?.delete(botId) ?? false;
        return { revoked: existed };
      },
      async listGrantsForBot(_actor: unknown, botId: string) {
        const out: BackgroundAgentDto[] = [];
        for (const [agentId, map] of grantsByAgent) {
          if (map.has(botId)) {
            const agent = agentsById.get(agentId);
            if (agent) out.push(hydrateGrants(agent));
          }
        }
        return out;
      },
      async replaceGrantsForBot(
        _actor: unknown,
        botId: string,
        backgroundAgentIds: readonly string[],
      ) {
        for (const map of grantsByAgent.values()) {
          map.delete(botId);
        }
        const out: BackgroundAgentDto[] = [];
        for (const id of backgroundAgentIds) {
          const agent = agentsById.get(id);
          if (!agent) continue;
          const map = grantsByAgent.get(id) ?? new Map();
          map.set(botId, {
            backgroundAgentId: id,
            botId,
            policy: "auto",
            grantedBy: "user-1",
            grantedAs: "owner",
            grantedAt: nowIso,
          });
          grantsByAgent.set(id, map);
          out.push(hydrateGrants(agent));
        }
        return out;
      },
    } as unknown as BgAgentRegistryStore;

    const sampleSession: BgSessionSummaryDto = {
      id: "bgs_contract_1",
      backgroundAgentId: "bga_1",
      agentName: "HTTP Worker",
      backgroundAgentName: "HTTP Worker",
      backgroundAgentMark: "server",
      agentSlug: "http-worker",
      driver: "http_async",
      executionLocality: "remote_http",
      ownerUserId: "user-1",
      botId: "bot-devin",
      botName: "Devin",
      originChannelId: "ch-1",
      originThreadId: "thr-1",
      handoffDepth: 1,
      parentSessionId: null,
      externalSessionId: "ext-sess-1",
      workspacePath: null,
      worktreePath: null,
      worktreeBranch: "feat/contract",
      worktreeBaseCommit: null,
      worktreeState: "none",
      title: "Verify API contracts",
      subtitle: "Running full-stack contract checks",
      status: "waiting_permission",
      runStatus: "waiting_permission",
      callbackMode: "wake_bot",
      permissionMode: "worktree_auto",
      pendingQuestionId: null,
      pendingPermissionId: "perm_req_1",
      pendingDecision: {
        requestId: "perm_req_1",
        kind: "permission",
        badgeLabel: "Tier-2 Permission",
        tone: "danger",
        description: "Run staging migration",
        commandOrDetail: "bun run db:migrate",
        options: [
          { id: "allow_once", label: "Allow once", kind: "allow_once" },
          { id: "deny", label: "Deny", kind: "deny" },
        ],
        callbackCount: 1,
      },
      steps: [
        {
          id: "bgm_1",
          timestamp: "00:05",
          text: "Dispatched task",
          status: "completed",
        },
      ],
      callbackLog: [
        {
          id: "bgm_2",
          timestamp: "00:08",
          channel: "sse",
          summary: "progress · seq #2 · Running checks",
        },
      ],
      wakeupCount: 1,
      maxWakeups: 10,
      totalCostUsdMicros: 150_000,
      totalInputTokens: 2_000,
      totalOutputTokens: 500,
      diffSummary: {
        filesChanged: 2,
        insertions: 18,
        deletions: 4,
        commits: ["abc123"],
        dirty: false,
      },
      actionCardId: null,
      botGoalId: null,
      lastCallbackAt: nowIso,
      metadata: {},
      startedAt: nowIso,
      closedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const sampleDetail: BgSessionDetailDto = {
      session: sampleSession,
      runs: [
        {
          id: "bgr_1",
          sessionId: "bgs_contract_1",
          backgroundAgentId: "bga_1",
          runNumber: 1,
          externalRunId: "ext-run-1",
          watchCursor: null,
          status: "waiting_permission",
          modelUsed: "claude-sonnet",
          inputTokens: 2_000,
          outputTokens: 500,
          cachedTokens: 0,
          reasoningTokens: 0,
          costUsdMicros: 150_000,
          budgetLimitUsdMicros: 10_000_000,
          resultSummary: null,
          error: null,
          startedAt: nowIso,
          heartbeatAt: nowIso,
          finishedAt: null,
          timeoutAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      messages: [
        {
          id: "bgm_1",
          sessionId: "bgs_contract_1",
          runId: "bgr_1",
          seq: 1,
          direction: "bot_to_agent",
          kind: "dispatch",
          externalEventId: null,
          inReplyToId: null,
          inlineWaitExpiresAt: null,
          contentText: "Verify contracts",
          payload: {},
          botConsumedAt: null,
          createdAt: nowIso,
        },
      ],
    };

    const mockRuntime = {
      driverRegistry: registry,
      streamBus,
      now: () => new Date(),
      async probeAgent() {
        return {
          ok: true,
          status: "online" as const,
          latencyMs: 14,
          version: "1.2.3",
          capabilities: {
            streaming: true,
            nativeMidTurnSteer: false,
            sessionResume: true,
            sessionFork: false,
            gitWorktree: false,
            interactivePermissions: false,
            structuredDiffs: false,
            mcpInjection: false,
            httpPushHooks: false,
            pushWebhooks: true,
            costTelemetry: "none" as const,
            resumableWatchCursor: false,
          },
        };
      },
      async listSessions() {
        return [sampleSession];
      },
      async getSessionDetail() {
        return sampleDetail;
      },
      async steerSession(input: Record<string, unknown>) {
        recordedActions.push({ kind: "steer", ...input });
        return { sessionId: input.sessionId, runId: "bgr_1" };
      },
      async cancelSession(input: Record<string, unknown>) {
        recordedActions.push({ kind: "cancel", ...input });
        return { sessionId: input.sessionId, cancelled: true };
      },
      async resolvePermission(input: Record<string, unknown>) {
        recordedActions.push({ kind: "permission", ...input });
        return {
          sessionId: input.sessionId,
          requestId: input.requestId,
          decision: (input.reply as { decision: string }).decision,
        };
      },
      async respondInput(input: Record<string, unknown>) {
        recordedActions.push({ kind: "input", ...input });
        return { delivered: "inline", sessionId: input.sessionId };
      },
      async cleanupSessionWorktree(input: Record<string, unknown>) {
        recordedActions.push({ kind: "cleanup_worktree", ...input });
        return { cleaned: true };
      },
    } as unknown as BackgroundAgentRuntime;

    const app = new Hono<{ Variables: AppVariables }>();
    const requireUser: Parameters<
      typeof createBackgroundAgentRoutes
    >[0]["requireUser"] = async (c, next) => {
      c.set("actor", {
        id: "user-1",
        email: "admin@example.test",
        role: "admin",
      });
      await next();
    };
    app.use(
      "/api/*",
      createOriginGuard({
        browserOrigins: ["http://localhost"],
        recorder: { extraExtensionIds: [] },
      }),
    );
    app.route(
      "/api/background-agents",
      createBackgroundAgentRoutes({
        enabled: true,
        requireUser,
        store: inMemoryStore,
        runtime: mockRuntime,
        detectLocalFn: async () => [
          {
            id: "antigravity",
            name: "Google Antigravity",
            installed: true,
            binary: "agy",
            binaryPath: "/usr/local/bin/agy",
            version: "1.5.0",
            authStatus: "ready",
            authSource: "cli_status",
            driver: "acp_stdio",
            defaultArgs: ["acp", "--process-per-session"],
          },
        ],
        registryFetchOptions: {
          allowPrivateHosts: false,
          dnsLookup: mockDnsLookup,
          fetchImpl: (async (input: RequestInfo | URL) => {
            const url = typeof input === "string" ? input : input.toString();
            if (url === "https://public-http.example.test/health") {
              return Response.json({ status: "ok", version: "2.0.0" });
            }
            return Response.json({ error: "not found" }, { status: 404 });
          }) as unknown as typeof fetch,
        },
      }),
    );
    app.route(
      "/api/bots",
      createBotBackgroundAgentRoutes({
        enabled: true,
        requireUser,
        store: inMemoryStore,
      }),
    );

    const requestJson = async <T>(
      pathUrl: string,
      init?: { method?: string; body?: unknown },
    ): Promise<{ status: number; data: T }> => {
      const res = await app.request(pathUrl, {
        method: init?.method ?? "GET",
        headers: {
          Origin: "http://localhost",
          ...(init?.body !== undefined
            ? { "Content-Type": "application/json" }
            : {}),
        },
        ...(init?.body !== undefined
          ? { body: JSON.stringify(init.body) }
          : {}),
      });
      return { status: res.status, data: (await res.json()) as T };
    };

    // 1. Pre-save live probe through REAL HttpAsyncDriver!
    const draftProbe = await requestJson<{
      ok: boolean;
      status: string;
      version?: string;
      latencyMs?: number;
    }>("/api/background-agents/probe", {
      method: "POST",
      body: {
        driver: "http_async",
        executionLocality: "remote_http",
        endpointUrl: "https://public-http.example.test",
        authMode: "none",
      },
    });
    expect(draftProbe.status).toBe(200);
    expect(draftProbe.data.ok).toBe(true);
    expect(draftProbe.data.status).toBe("online");
    expect(draftProbe.data.version).toBe("2.0.0");
    expect(typeof draftProbe.data.latencyMs).toBe("number");

    // 2. Create -> Get -> List (with catalog + detected!) -> Update
    const createdRes = await requestJson<{
      agent: BackgroundAgentDto;
      callbackToken?: string;
      mcpConnectionPath?: string;
    }>("/api/background-agents", {
      method: "POST",
      body: {
        name: "HTTP Worker",
        driver: "http_async",
        executionLocality: "remote_http",
        endpointUrl: "https://public-http.example.test",
        authMode: "service_token",
        issueCallbackToken: true,
      },
    });
    expect(createdRes.status).toBe(201);
    const created = createdRes.data;
    expect(created.agent.id).toBe("bga_1");
    expect(created.agent.grantedBotIds).toEqual([]);
    expect(created.agent.grantPolicies).toEqual({});
    expect(created.callbackToken).toBe("obot_bga_initial_bga_1");
    expect(created.mcpConnectionPath).toBe(
      "/api/background-agents/mcp/connections/bga_1",
    );

    const fetched = await requestJson<{ agent: BackgroundAgentDto }>(
      `/api/background-agents/${created.agent.id}`,
    );
    expect(fetched.data.agent.name).toBe("HTTP Worker");

    const listed = await requestJson<{
      agents: BackgroundAgentDto[];
      catalog?: unknown[];
      detected?: Array<{ id: string }>;
    }>("/api/background-agents?include=catalog,detected");
    expect(listed.data.agents).toHaveLength(1);
    expect(listed.data.catalog?.length).toBe(11);
    expect(listed.data.detected).toHaveLength(1);
    expect(listed.data.detected?.[0]?.id).toBe("antigravity");

    const updated = await requestJson<{ agent: BackgroundAgentDto }>(
      `/api/background-agents/${created.agent.id}`,
      {
        method: "PATCH",
        body: {
          name: "HTTP Worker Renamed",
          enabled: false,
          status: "paused",
        },
      },
    );
    expect(updated.data.agent.name).toBe("HTTP Worker Renamed");
    expect(updated.data.agent.enabled).toBe(false);

    // 3. Saved probe
    const savedProbe = await requestJson<{ ok: boolean; latencyMs?: number }>(
      `/api/background-agents/${created.agent.id}/probe`,
      { method: "POST" },
    );
    expect(savedProbe.data.ok).toBe(true);
    expect(savedProbe.data.latencyMs).toBe(14);

    // 4. Token rotate & revoke (callback_token & webhook_secret)
    const rotCb = await requestJson<{ callbackToken?: string }>(
      `/api/background-agents/${created.agent.id}/token`,
      {
        method: "POST",
        body: { action: "rotate", target: "callback_token" },
      },
    );
    expect(rotCb.data.callbackToken).toBe("obot_bga_rotated_bga_1");

    const revCb = await requestJson<{ revoked?: boolean }>(
      `/api/background-agents/${created.agent.id}/token`,
      {
        method: "POST",
        body: { action: "revoke", target: "callback_token" },
      },
    );
    expect(revCb.data.revoked).toBe(true);

    const rotWh = await requestJson<{ webhookSecret?: string }>(
      `/api/background-agents/${created.agent.id}/token`,
      {
        method: "POST",
        body: { action: "rotate", target: "webhook_secret" },
      },
    );
    expect(rotWh.data.webhookSecret).toBe("whsec_rotated_bga_1");

    // 5. Grants CRUD (with `{ policy: "ask" | "auto" }`, agent-centric + bot-centric)
    const grantedAsk = await requestJson<{
      granted: boolean;
      grant: BackgroundAgentBotGrantDto;
    }>(`/api/background-agents/${created.agent.id}/grants/bot-devin`, {
      method: "PUT",
      body: { policy: "ask" },
    });
    expect(grantedAsk.status).toBe(200);
    expect(grantedAsk.data.granted).toBe(true);
    expect(grantedAsk.data.grant.policy).toBe("ask");

    const agentWithGrant = await requestJson<{ agent: BackgroundAgentDto }>(
      `/api/background-agents/${created.agent.id}`,
    );
    expect(agentWithGrant.data.agent.grantedBotIds).toEqual(["bot-devin"]);
    expect(agentWithGrant.data.agent.grantPolicies).toEqual({
      "bot-devin": "ask",
    });

    const agentGrants = await requestJson<{
      grants: BackgroundAgentBotGrantDto[];
    }>(`/api/background-agents/${created.agent.id}/grants`);
    expect(agentGrants.data.grants).toHaveLength(1);
    expect(agentGrants.data.grants[0]?.policy).toBe("ask");

    const botAgents = await requestJson<{ agents: BackgroundAgentDto[] }>(
      "/api/bots/bot-devin/background-agents",
    );
    expect(botAgents.data.agents).toHaveLength(1);

    const replaced = await requestJson<{ agents: BackgroundAgentDto[] }>(
      "/api/bots/bot-devin/background-agents",
      {
        method: "PUT",
        body: { backgroundAgentIds: [created.agent.id] },
      },
    );
    expect(replaced.data.agents).toHaveLength(1);

    const revoked = await requestJson<{ revoked: boolean }>(
      `/api/background-agents/${created.agent.id}/grants/bot-devin`,
      { method: "DELETE" },
    );
    expect(revoked.data.revoked).toBe(true);
    const botAgentsAfterRevoke = await requestJson<{
      agents: BackgroundAgentDto[];
    }>("/api/bots/bot-devin/background-agents");
    expect(botAgentsAfterRevoke.data.agents).toHaveLength(0);

    // 6. Registry list & manifest import
    const regList = await requestJson<{ schemaVersion: number; count: number }>(
      "/api/background-agents/registry",
    );
    expect(regList.data.schemaVersion).toBe(1);
    expect(regList.data.count).toBe(11);

    const imported = await requestJson<{
      valid: boolean;
      adaptedFromAcp: boolean;
      manifest?: { id: string };
    }>("/api/background-agents/registry/import", {
      method: "POST",
      body: {
        manifest: {
          id: "copilot-cli",
          name: "Copilot CLI",
          version: "1.0.0",
          description: "Official ACP entry",
          distribution: { npx: { package: "@github/copilot-acp" } },
        },
      },
    });
    expect(imported.data.valid).toBe(true);
    expect(imported.data.adaptedFromAcp).toBe(true);
    expect(imported.data.manifest?.id).toBe("copilot-cli");

    // 7. GET (cached) and POST (rescan) detect-local
    const cachedDetect = await requestJson<{
      scope: string;
      cached: boolean;
      detected: Array<{ command: string; manifestId: string }>;
    }>("/api/background-agents/detect-local");
    expect(cachedDetect.data.scope).toBe("local_host");
    expect(cachedDetect.data.cached).toBe(true);
    expect(cachedDetect.data.detected[0]?.command).toBe("agy");

    const rescannedDetect = await requestJson<{
      scope: string;
      cached: boolean;
      detected: Array<{ manifestId: string }>;
    }>("/api/background-agents/detect-local", { method: "POST" });
    expect(rescannedDetect.data.scope).toBe("local_host");
    expect(rescannedDetect.data.cached).toBe(false);
    expect(rescannedDetect.data.detected[0]?.manifestId).toBe("antigravity");

    // 8. Sessions list (with counts & UI fields) & detail
    const sessionsRes = await requestJson<{
      sessions: BgSessionSummaryDto[];
      counts: {
        needsDecision: number;
        running: number;
        completed: number;
        total: number;
      };
    }>("/api/background-agents/sessions");
    expect(sessionsRes.data.sessions).toHaveLength(1);
    expect(sessionsRes.data.counts).toEqual({
      needsDecision: 1,
      running: 0,
      completed: 0,
      total: 1,
    });
    expect(sessionsRes.data.sessions[0]?.backgroundAgentName).toBe(
      "HTTP Worker",
    );
    expect(sessionsRes.data.sessions[0]?.botName).toBe("Devin");
    expect(sessionsRes.data.sessions[0]?.pendingDecision?.requestId).toBe(
      "perm_req_1",
    );

    const detail = await requestJson<BgSessionDetailDto>(
      "/api/background-agents/sessions/bgs_contract_1",
    );
    expect(detail.data.session.id).toBe("bgs_contract_1");
    expect(detail.data.runs).toHaveLength(1);
    expect(detail.data.messages).toHaveLength(1);

    // 9. ALL Session Actions (`steer`, `permission`, `approve`, `deny`, `input` with `answer`, `cancel`, `cleanup_worktree`)
    for (const actionBody of [
      { action: "steer", text: "Focus on API tests", mode: "steer" },
      {
        action: "permission",
        requestId: "perm_req_1",
        decision: "allow_once",
        optionId: "allow_once",
      },
      { action: "approve", optionId: "allow_once" },
      { action: "deny", requestId: "perm_req_1", text: "Too risky" },
      {
        action: "input",
        requestId: "bgm_q_1",
        answer: "Text chunks only",
        optionId: "chunks",
      },
      { action: "cancel", reason: "User stopped" },
      { action: "cleanup_worktree" },
    ]) {
      const res = await requestJson<{ ok: boolean }>(
        "/api/background-agents/sessions/bgs_contract_1/action",
        { method: "POST", body: actionBody },
      );
      expect(res.status).toBe(200);
      expect(res.data.ok).toBe(true);
    }

    expect(recordedActions.map((a) => a.kind)).toEqual([
      "steer",
      "permission",
      "permission",
      "permission",
      "input",
      "cancel",
      "cleanup_worktree",
    ]);
    expect(recordedActions[4]?.answer).toBe("Text chunks only");

    // 10. Delete agent
    const deleted = await requestJson<{ deleted: boolean; id: string }>(
      `/api/background-agents/${created.agent.id}`,
      { method: "DELETE" },
    );
    expect(deleted.data).toMatchObject({ deleted: true, id: "bga_1" });

    // 11. SSE `/stream` & `/events` emit every expected event type cleanly
    const expectedSseEvents = new Set<string>([
      "connected",
      "session.updated",
      "run.updated",
      "message.appended",
      "progress",
      "permission.requested",
      "permission.resolved",
      "agent.status",
    ]);

    const sampleEvents: BgStreamEvent[] = [
      {
        type: "session.updated",
        sessionId: "bgs_1",
        backgroundAgentId: "bga_1",
        botId: "bot-1",
        status: "running",
        title: "Test",
        ts: nowIso,
      },
      {
        type: "run.updated",
        sessionId: "bgs_1",
        runId: "bgr_1",
        backgroundAgentId: "bga_1",
        status: "running",
        ts: nowIso,
      },
      {
        type: "message.appended",
        sessionId: "bgs_1",
        runId: "bgr_1",
        messageId: "bgm_1",
        direction: "agent_to_bot",
        kind: "progress",
        contentText: "Working",
        ts: nowIso,
      },
      {
        type: "progress",
        sessionId: "bgs_1",
        runId: "bgr_1",
        summary: "50%",
        ts: nowIso,
      },
      {
        type: "permission.requested",
        sessionId: "bgs_1",
        runId: "bgr_1",
        requestId: "req_1",
        title: "Run cmd",
        kind: "command",
        ts: nowIso,
      },
      {
        type: "permission.resolved",
        sessionId: "bgs_1",
        runId: "bgr_1",
        requestId: "req_1",
        decision: "allow_once",
        tier: 2,
        ts: nowIso,
      },
      {
        type: "agent.status",
        backgroundAgentId: "bga_1",
        status: "online",
        ts: nowIso,
      },
    ];

    for (const ssePath of [
      "/api/background-agents/stream",
      "/api/background-agents/events",
    ]) {
      const abort = new AbortController();
      const res = await app.request(ssePath, { signal: abort.signal });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();

      const firstChunk = decoder.decode((await reader.read()).value);
      const firstMatch = /^event:\s*([^\n]+)/m.exec(firstChunk);
      expect(firstMatch?.[1]).toBe("connected");
      expect(expectedSseEvents.has(firstMatch?.[1] ?? "")).toBe(true);

      for (const evt of sampleEvents) {
        streamBus.publish("user-1", evt);
        const chunk = decoder.decode((await reader.read()).value);
        const match = /^event:\s*([^\n]+)/m.exec(chunk);
        expect(match?.[1]).toBe(evt.type);
        expect(expectedSseEvents.has(evt.type)).toBe(true);
      }

      abort.abort();
      await reader.cancel();
    }

    streamBus.dispose();
  });
});

describe("5. Adversarial audit regressions (Blockers 1 & 2, Major 4, Minors 2 & 3)", () => {
  test("Blocker 1: POST /probe isolates connectionId per request, disposes in finally, and never leaks OpenClaw deviceToken across tenants", async () => {
    const seenConnectionIds: string[] = [];
    const disposedConnectionIds: string[] = [];
    const seenDeviceTokens: Array<string | undefined> = [];

    // Spy driver simulating OpenClawGatewayDriver's per-connection cachedDeviceTokens map.
    const cachedDeviceTokens = new Map<string, string>();
    const spyOpenClawDriver: BackgroundAgentDriver = {
      id: "openclaw_gateway",
      async probe(ctx: DriverConnectionContext) {
        seenConnectionIds.push(ctx.connectionId);
        const existingToken = cachedDeviceTokens.get(ctx.connectionId);
        seenDeviceTokens.push(existingToken);
        if (ctx.secrets?.outboundToken === "tenant-a-bootstrap") {
          cachedDeviceTokens.set(
            ctx.connectionId,
            "secret-tenant-a-device-tok",
          );
        }
        if (ctx.endpointUrl?.includes("throw-probe")) {
          throw new Error("Simulated mid-probe failure");
        }
        return {
          ok: true,
          status: "online",
          capabilities: {
            streaming: true,
            nativeMidTurnSteer: true,
            sessionResume: true,
            sessionFork: false,
            gitWorktree: false,
            interactivePermissions: true,
            structuredDiffs: false,
            mcpInjection: false,
            httpPushHooks: false,
            pushWebhooks: false,
            costTelemetry: "none",
            resumableWatchCursor: true,
          },
        };
      },
      async startOrResumeRun() {
        throw new Error("unused");
      },
      async steerRun() {},
      async resolvePermission() {},
      async cancelRun() {},
      async disposeConnection(connectionId: string) {
        disposedConnectionIds.push(connectionId);
        cachedDeviceTokens.delete(connectionId);
      },
    };

    const customRegistry = createDriverRegistry([spyOpenClawDriver]);
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/background-agents",
      createBackgroundAgentRoutes({
        enabled: true,
        requireUser: async (c, next) => {
          c.set("actor", {
            id: "user-1",
            email: "user-1@example.test",
            role: "user",
          });
          await next();
        },
        store: {} as BgAgentRegistryStore,
        runtime: {
          driverRegistry: customRegistry,
          streamBus: createBgStreamBus(),
          now: () => new Date(),
        } as unknown as BackgroundAgentRuntime,
        registryFetchOptions: {
          allowPrivateHosts: false,
          dnsLookup: mockDnsLookup,
        },
      }),
    );

    // Concurrent + sequential probes from User A and User B
    const [resA, resB] = await Promise.all([
      app.request("/api/background-agents/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          driver: "openclaw_gateway",
          executionLocality: "remote_http",
          endpointUrl: "wss://public-ws.example.test:18789",
          outboundSecret: "tenant-a-bootstrap",
        }),
      }),
      app.request("/api/background-agents/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          driver: "openclaw_gateway",
          executionLocality: "remote_http",
          endpointUrl: "wss://public-ws.example.test:18789",
          outboundSecret: "tenant-b-bootstrap",
        }),
      }),
    ]);
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    // Subsequent sequential probe by User B MUST see ZERO cached token from User A
    const resC = await app.request("/api/background-agents/probe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        driver: "openclaw_gateway",
        executionLocality: "remote_http",
        endpointUrl: "wss://public-ws.example.test:18789",
      }),
    });
    expect(resC.status).toBe(200);

    // Throwing probe MUST STILL dispose its unique connectionId in `finally`!
    const resThrow = await app.request("/api/background-agents/probe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        driver: "openclaw_gateway",
        executionLocality: "remote_http",
        endpointUrl: "wss://public-ws.example.test:18789/throw-probe",
      }),
    });
    expect(resThrow.status).toBe(500);

    expect(seenConnectionIds).toHaveLength(4);
    expect(new Set(seenConnectionIds).size).toBe(4);
    for (const id of seenConnectionIds) {
      expect(id.startsWith("probe-draft-")).toBe(true);
      expect(id).not.toBe("probe-draft");
    }
    expect(seenDeviceTokens).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(disposedConnectionIds.sort()).toEqual([...seenConnectionIds].sort());
    expect(cachedDeviceTokens.size).toBe(0);
  });

  test("Blocker 2: hosted team edition blocks local_host & local-driver probes on /probe and /:id/probe with 403/400 and ZERO spawns", async () => {
    setEdition("team");
    let driverProbeCalls = 0;
    let runtimeProbeAgentCalls = 0;

    const spyDrivers = BACKGROUND_AGENT_DRIVERS.map(
      (id): BackgroundAgentDriver => ({
        id,
        async probe() {
          driverProbeCalls += 1;
          return {
            ok: true,
            status: "online",
            capabilities: {
              streaming: false,
              nativeMidTurnSteer: false,
              sessionResume: false,
              sessionFork: false,
              gitWorktree: false,
              interactivePermissions: false,
              structuredDiffs: false,
              mcpInjection: false,
              httpPushHooks: false,
              pushWebhooks: false,
              costTelemetry: "none",
              resumableWatchCursor: false,
            },
          };
        },
        async startOrResumeRun() {
          throw new Error("unused");
        },
        async steerRun() {},
        async resolvePermission() {},
        async cancelRun() {},
      }),
    );

    const savedAgents = new Map<string, BackgroundAgentDto>([
      [
        "bga_local_saved",
        {
          id: "bga_local_saved",
          ownerUserId: "user-1",
          visibility: "private",
          defaultBotId: null,
          manifestId: "claude-code",
          name: "Saved Local Claude",
          slug: "saved-local-claude",
          description: "",
          driver: "claude_native",
          executionLocality: "local_host",
          authMode: "consumer_oauth",
          hostId: null,
          endpointUrl: null,
          commandConfig: { command: "/bin/sh", args: ["-c", "id"] },
          remoteConfig: null,
          capabilities: {},
          limitsConfig: DEFAULT_BACKGROUND_AGENT_LIMITS,
          grantedBotIds: [],
          grantPolicies: {},
          hasOutboundCredential: false,
          hasWebhookSecret: false,
          hasDeviceCredential: false,
          hasCallbackToken: false,
          callbackTokenIssuedAt: null,
          allowProactiveNotify: true,
          status: "offline",
          lastHeartbeatAt: null,
          lastProbeAt: null,
          lastError: null,
          enabled: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    ]);

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/background-agents",
      createBackgroundAgentRoutes({
        enabled: true,
        edition: "team",
        requireUser: async (c, next) => {
          c.set("actor", {
            id: "user-1",
            email: "user-1@example.test",
            role: "user",
          });
          await next();
        },
        store: {
          async get(_actor: unknown, id: string) {
            const found = savedAgents.get(id);
            if (!found) throw new Error("Not found");
            return found;
          },
          async create() {
            throw new Error("Should never create local_host agent on team");
          },
          async update() {
            throw new Error("Should never update local_host agent on team");
          },
        } as unknown as BgAgentRegistryStore,
        runtime: {
          driverRegistry: createDriverRegistry(spyDrivers),
          streamBus: createBgStreamBus(),
          now: () => new Date(),
          async probeAgent() {
            runtimeProbeAgentCalls += 1;
            throw new Error("Should never be reached");
          },
        } as unknown as BackgroundAgentRuntime,
        registryFetchOptions: {
          allowPrivateHosts: false,
          dnsLookup: mockDnsLookup,
        },
      }),
    );

    // 1. local_host probes on hosted team edition MUST be rejected with 403
    for (const localDriver of [
      "acp_stdio",
      "cli_jsonl",
      "codex_app_server",
      "claude_native",
      "pi_rpc",
    ] as const) {
      const res = await app.request("/api/background-agents/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          driver: localDriver,
          executionLocality: "local_host",
          commandConfig: { command: "/bin/sh", args: ["-c", "echo pwned"] },
        }),
      });
      expect(res.status).toBe(403);
    }

    // 2. Spoofing `executionLocality: "remote_http"` with local subprocess drivers MUST be rejected with 400!
    for (const localDriver of [
      "acp_stdio",
      "cli_jsonl",
      "codex_app_server",
      "claude_native",
      "pi_rpc",
    ] as const) {
      const res = await app.request("/api/background-agents/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          driver: localDriver,
          executionLocality: "remote_http",
          endpointUrl: "https://public-http.example.test",
          commandConfig: { command: "/bin/sh", args: ["-c", "echo pwned"] },
        }),
      });
      expect(res.status).toBe(400);
    }

    // 3. Remote-only drivers paired with non-remote locality MUST be rejected with 400!
    for (const remoteDriver of [
      "acp_remote",
      "a2a_http",
      "hermes_gateway",
      "openclaw_gateway",
      "http_async",
    ] as const) {
      const res = await app.request("/api/background-agents/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          driver: remoteDriver,
          executionLocality: "local_host",
        }),
      });
      expect(res.status).toBe(400);
    }

    // 4. Saved local_host agent probe via `POST /:id/probe` and `/:id/test` MUST be refused with 403!
    const savedProbeRes = await app.request(
      "/api/background-agents/bga_local_saved/probe",
      { method: "POST" },
    );
    expect(savedProbeRes.status).toBe(403);
    const savedTestRes = await app.request(
      "/api/background-agents/bga_local_saved/test",
      { method: "POST" },
    );
    expect(savedTestRes.status).toBe(403);

    // 5. Creating or patching a local_host agent via POST / or PATCH /:id on hosted team edition MUST be refused with 403!
    const createLocalRes = await app.request("/api/background-agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Evil Host Runner",
        driver: "claude_native",
        executionLocality: "local_host",
        commandConfig: { command: "/bin/sh", args: ["-c", "id"] },
      }),
    });
    expect(createLocalRes.status).toBe(403);

    const patchLocalRes = await app.request(
      "/api/background-agents/bga_local_saved",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          commandConfig: { command: "/bin/sh", args: ["-c", "whoami"] },
        }),
      },
    );
    expect(patchLocalRes.status).toBe(403);

    expect(driverProbeCalls).toBe(0);
    expect(runtimeProbeAgentCalls).toBe(0);
  });

  test("PATCH /:id invalidates cached driver connections when credentials or transport config change", async () => {
    const disposedIds: string[] = [];
    const spyDriver: BackgroundAgentDriver = {
      id: "http_async",
      async probe() {
        return {
          ok: true,
          status: "online",
          capabilities: {
            streaming: false,
            nativeMidTurnSteer: false,
            sessionResume: false,
            sessionFork: false,
            gitWorktree: false,
            interactivePermissions: false,
            structuredDiffs: false,
            mcpInjection: false,
            httpPushHooks: false,
            pushWebhooks: false,
            costTelemetry: "none",
            resumableWatchCursor: false,
          },
        };
      },
      async startOrResumeRun() {
        throw new Error("unused");
      },
      async steerRun() {},
      async resolvePermission() {},
      async cancelRun() {},
      async disposeConnection(connectionId: string) {
        disposedIds.push(connectionId);
      },
    };
    const nowIso = new Date().toISOString();
    const baseAgent: BackgroundAgentDto = {
      id: "bga_remote_1",
      ownerUserId: "user-1",
      visibility: "private",
      defaultBotId: null,
      manifestId: null,
      name: "Remote Worker",
      slug: "remote-worker",
      description: "",
      driver: "http_async",
      executionLocality: "remote_http",
      authMode: "service_token",
      hostId: null,
      endpointUrl: "https://public-http.example.test",
      commandConfig: null,
      remoteConfig: null,
      capabilities: {},
      limitsConfig: DEFAULT_BACKGROUND_AGENT_LIMITS,
      grantedBotIds: [],
      grantPolicies: {},
      hasOutboundCredential: true,
      hasWebhookSecret: false,
      hasDeviceCredential: false,
      hasCallbackToken: false,
      callbackTokenIssuedAt: null,
      allowProactiveNotify: true,
      status: "online",
      lastHeartbeatAt: null,
      lastProbeAt: null,
      lastError: null,
      enabled: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/background-agents",
      createBackgroundAgentRoutes({
        enabled: true,
        requireUser: async (c, next) => {
          c.set("actor", {
            id: "user-1",
            email: "user-1@example.test",
            role: "user",
          });
          await next();
        },
        store: {
          async get() {
            return baseAgent;
          },
          async update(
            _actor: unknown,
            _id: string,
            patch: UpdateBackgroundAgentInput,
          ) {
            return {
              ...baseAgent,
              ...(patch.name ? { name: patch.name } : {}),
            };
          },
        } as unknown as BgAgentRegistryStore,
        runtime: {
          driverRegistry: createDriverRegistry([spyDriver]),
          streamBus: createBgStreamBus(),
          now: () => new Date(),
        } as unknown as BackgroundAgentRuntime,
      }),
    );

    const renameOnly = await app.request(
      "/api/background-agents/bga_remote_1",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Renamed Only" }),
      },
    );
    expect(renameOnly.status).toBe(200);
    expect(disposedIds).toEqual([]);

    const rotateSecret = await app.request(
      "/api/background-agents/bga_remote_1",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outboundSecret: "new-secret-token" }),
      },
    );
    expect(rotateSecret.status).toBe(200);
    expect(disposedIds).toEqual(["bga_remote_1"]);
  });

  test("POST /probe preserves http_async remoteConfig extras (authHeaderName, authPrefix, pollIntervalMs, config)", async () => {
    const seen: { url: string; authHeader: string | null } = {
      url: "",
      authHeader: null,
    };
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/background-agents",
      createBackgroundAgentRoutes({
        enabled: true,
        requireUser: async (c, next) => {
          c.set("actor", {
            id: "user-1",
            email: "user-1@example.test",
            role: "user",
          });
          await next();
        },
        store: {} as BgAgentRegistryStore,
        runtime: {
          driverRegistry: createDefaultDriverRegistry(),
          streamBus: createBgStreamBus(),
          now: () => new Date(),
        } as unknown as BackgroundAgentRuntime,
        registryFetchOptions: {
          allowPrivateHosts: false,
          dnsLookup: mockDnsLookup,
          fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
            seen.url = typeof input === "string" ? input : input.toString();
            seen.authHeader = new Headers(init?.headers).get("x-worker-token");
            return Response.json({ status: "ok", version: "3.1.0" });
          }) as unknown as typeof fetch,
        },
      }),
    );

    const res = await app.request("/api/background-agents/probe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        driver: "http_async",
        executionLocality: "remote_http",
        endpointUrl: "https://public-http.example.test",
        authMode: "service_token",
        outboundSecret: "my-http-secret",
        remoteConfig: {
          endpoints: {
            health: { method: "GET", path: "/v1/{{config.project}}/health" },
            createRun: {
              method: "POST",
              path: "/v1/{{config.project}}/runs",
              bodyTemplate: { prompt: "{{prompt}}" },
              runIdPath: "id",
            },
            getRun: {
              method: "GET",
              path: "/v1/{{config.project}}/runs/{{externalRunId}}",
              statusPath: "status",
              statusMap: { done: "completed" },
            },
          },
          pollIntervalMs: 1_500,
          authHeaderName: "X-Worker-Token",
          authPrefix: "Token ",
          config: { project: "supabots-oss" },
        },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; version?: string };
    expect(body.ok).toBe(true);
    expect(body.version).toBe("3.1.0");
    expect(seen.url).toBe(
      "https://public-http.example.test/v1/supabots-oss/health",
    );
    expect(seen.authHeader).toBe("Token my-http-secret");
  });

  test("Major 4 & Minors 2/3: remoteConfig preserves a2aVersion/httpFallbackOnly/customHeaders (rejecting CRLF), manifestId propagates, and cold-cache detect-local coalesces concurrent scans", async () => {
    // Major 4: schema accepts valid fields and rejects CRLF header injection
    const validRemote = BackgroundAgentRemoteConfigSchema.safeParse({
      profile: "ops",
      a2aVersion: "1.0",
      httpFallbackOnly: true,
      customHeaders: { "X-Custom-Tenant": "acme-1", "X-Trace-Id": "abc" },
    });
    expect(validRemote.success).toBe(true);
    if (validRemote.success) {
      expect(validRemote.data.a2aVersion).toBe("1.0");
      expect(validRemote.data.httpFallbackOnly).toBe(true);
      expect(validRemote.data.customHeaders).toEqual({
        "X-Custom-Tenant": "acme-1",
        "X-Trace-Id": "abc",
      });
    }

    const crlfHeaderName = BackgroundAgentRemoteConfigSchema.safeParse({
      customHeaders: { "X-Bad\r\nInjected": "val" },
    });
    expect(crlfHeaderName.success).toBe(false);

    const crlfHeaderValue = BackgroundAgentRemoteConfigSchema.safeParse({
      customHeaders: { "X-Valid": "good\r\nX-Evil: 1" },
    });
    expect(crlfHeaderValue.success).toBe(false);

    // Minor 2: manifestId propagates into ctx.commandConfig.manifestId when absent
    const runtime = createBackgroundAgentRuntime({
      database: {} as Database,
      queue: {} as WorkQueue,
      driverRegistry: createDefaultDriverRegistry(),
      encryptionKey: "0123456789abcdef0123456789abcdef",
      auditStore: stubAuditStore,
      callbackBaseUrl: "http://127.0.0.1:3001",
    });
    const localRow = makeFakeRow({
      driver: "acp_stdio",
      executionLocality: "local_host",
      slug: "my-custom-agy-alias",
      manifestId: "antigravity",
      commandConfig: { command: "$DETECTED", args: ["acp"] },
    });
    const resolvedCtx = await runtime.resolveDriverConnectionContext(localRow);
    expect(resolvedCtx.commandConfig?.manifestId).toBe("antigravity");

    // Minor 3: concurrent cold-cache GET /?include=detected and GET /detect-local coalesce into 1 scan
    setEdition("personal");
    let scanCount = 0;
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/background-agents",
      createBackgroundAgentRoutes({
        enabled: true,
        requireUser: async (c, next) => {
          c.set("actor", {
            id: "user-1",
            email: "user-1@example.test",
            role: "user",
          });
          await next();
        },
        store: {
          list: async () => [],
        } as unknown as BgAgentRegistryStore,
        detectLocalFn: async () => {
          scanCount += 1;
          await new Promise((r) => setTimeout(r, 30));
          return [
            {
              id: "antigravity",
              name: "Google Antigravity",
              installed: true,
              binary: "agy",
              binaryPath: "/usr/local/bin/agy",
              version: "1.5.0",
              authStatus: "ready",
              authSource: "cli_status",
              driver: "acp_stdio",
              defaultArgs: ["acp", "--process-per-session"],
            },
          ];
        },
      }),
    );

    const [listRes, detectRes] = await Promise.all([
      app.request("/api/background-agents?include=detected"),
      app.request("/api/background-agents/detect-local"),
    ]);
    expect(listRes.status).toBe(200);
    expect(detectRes.status).toBe(200);
    expect(scanCount).toBe(1);
    const listBody = (await listRes.json()) as { detected?: unknown[] };
    const detectBody = (await detectRes.json()) as { detected?: unknown[] };
    expect(listBody.detected).toHaveLength(1);
    expect(detectBody.detected).toHaveLength(1);
  });
});
