import { describe, expect, test } from "bun:test";
import type { AppAccess } from "../../src/plugins/app-access";
import type { BrokerApp } from "../../src/plugins/broker";
import {
  createDiscoverAppsTool,
  type DiscoveredApp,
} from "../../src/plugins/discover-apps-tool";
import type { ServerRecord } from "../../src/plugins/plugin-store/model";

function makeServer(
  overrides: Partial<ServerRecord> & { id: string },
): ServerRecord {
  return {
    title: overrides.id,
    logo: null,
    vendor: overrides.id,
    url: `https://mcp.example.com/${overrides.id}`,
    summary: `Summary for ${overrides.id}`,
    docsUrl: "",
    provenance: "first-party",
    hasCredential: true,
    toolsRefreshedAt: null,
    lastError: null,
    skippedTools: [],
    addedBy: "u-1",
    dynamicClient: false,
    userOAuth: false,
    entraScope: null,
    authScheme: null,
    accountMode: null,
    ownerGrants: null,
    tools: [],
    withdrawnGrants: [],
    ...overrides,
  } as ServerRecord;
}

function makeBotApp(
  overrides: Partial<AppAccess> & { key: string; displayName: string },
): AppAccess {
  return {
    logo: null,
    provider: "composio",
    account: "personal",
    connect: "consent",
    authScheme: "OAUTH2",
    accountMode: "personal",
    state: "ready",
    unavailable: null,
    accountHolder: "you",
    asksFirst: false,
    granted: true,
    ownerGrants: "any",
    givenByOwner: false,
    needsConnect: false,
    connectedAt: "2026-12-22T00:00:00.000Z",
    requestKind: null,
    request: null,
    ...overrides,
  };
}

function makeBrokerApp(
  overrides: Partial<BrokerApp> & { slug: string; name: string },
): BrokerApp {
  return {
    description: `Connect to ${overrides.name}`,
    logo: null,
    categories: ["productivity"],
    actionCount: 25,
    classifiedCount: null,
    scopeSets: null,
    connection: { kind: "consent" },
    ...overrides,
  };
}

describe("discover_apps tool", () => {
  test("searches enabled servers, built-in catalogue, and Composio directory with status mapping and deduplication", async () => {
    const tool = createDiscoverAppsTool({
      store: {
        brokerProvider: "composio",
        listServers: async () => [
          makeServer({
            id: "composio-github",
            title: "GitHub",
            provenance: "composio",
            url: "composio://github",
            summary: "Issues, PRs, and repositories",
          }),
          makeServer({
            id: "composio-slack",
            title: "Slack",
            provenance: "composio",
            url: "composio://slack",
            summary: "Team messaging",
          }),
        ],
        appAccessForBot: async () => [
          makeBotApp({
            key: "composio-github",
            displayName: "GitHub",
            state: "not_connected",
          }),
        ],
      },
      botId: "bot-1",
      actorId: "user-1",
      composioConfigured: true,
      ownerGrantsAllowed: true,
      directory: async () => [
        // Duplicate of enabled GitHub — must NOT appear twice
        makeBrokerApp({
          slug: "github",
          name: "GitHub",
          description: "Duplicate GitHub from Composio",
        }),
        makeBrokerApp({
          slug: "linear",
          name: "Linear",
          description: "Issue tracking for software teams",
          actionCount: 40,
        }),
        // Unsupported app — must be filtered out
        makeBrokerApp({
          slug: "unsupported-crm",
          name: "Unsupported CRM",
          description: "Cannot connect",
          connection: { kind: "unsupported", reason: "No usable auth scheme" },
        }),
      ],
    });

    const raw = (await tool.execute({ query: "github" })) as string;
    const parsed = JSON.parse(raw) as { apps: DiscoveredApp[] };
    expect(parsed.apps).toHaveLength(1);
    expect(parsed.apps[0]).toEqual({
      id: "composio-github",
      slug: "github",
      name: "GitHub",
      description: "Issues, PRs, and repositories",
      status: "needs_connect",
      source: "enabled",
    });

    const slackRaw = (await tool.execute({ query: "slack" })) as string;
    const slackParsed = JSON.parse(slackRaw) as { apps: DiscoveredApp[] };
    expect(slackParsed.apps[0]).toMatchObject({
      id: "composio-slack",
      slug: "slack",
      name: "Slack",
      status: "needs_grant",
      source: "enabled",
    });

    const linearRaw = (await tool.execute({ query: "linear" })) as string;
    const linearParsed = JSON.parse(linearRaw) as { apps: DiscoveredApp[] };
    expect(linearParsed.apps[0]).toEqual({
      id: "composio-linear",
      slug: "linear",
      name: "Linear",
      description: "Issue tracking for software teams",
      status: "needs_enable",
      source: "composio",
    });

    // Unsupported apps are excluded
    const unsupportedRaw = (await tool.execute({
      query: "unsupported",
    })) as string;
    const unsupportedParsed = JSON.parse(unsupportedRaw) as {
      apps: DiscoveredApp[];
    };
    expect(unsupportedParsed.apps).toEqual([]);
  });

  test("caps empty query results at 10 and orders enabled before catalogue and Composio", async () => {
    const manyComposio = Array.from({ length: 15 }, (_, idx) =>
      makeBrokerApp({
        slug: `app-${idx}`,
        name: `App ${idx}`,
        actionCount: 100 - idx,
      }),
    );

    const tool = createDiscoverAppsTool({
      store: {
        brokerProvider: "composio",
        listServers: async () => [
          makeServer({
            id: "composio-gmail",
            title: "Gmail",
            provenance: "composio",
            url: "composio://gmail",
          }),
        ],
        appAccessForBot: async () => [
          makeBotApp({
            key: "composio-gmail",
            displayName: "Gmail",
            state: "ready",
          }),
        ],
      },
      botId: "bot-1",
      actorId: "user-1",
      composioConfigured: true,
      ownerGrantsAllowed: true,
      directory: async () => manyComposio,
    });

    const raw = (await tool.execute({})) as string;
    const parsed = JSON.parse(raw) as { apps: DiscoveredApp[] };
    expect(parsed.apps).toHaveLength(10);
    expect(parsed.apps[0]).toMatchObject({
      id: "composio-gmail",
      status: "ready",
      source: "enabled",
    });
  });

  test("sanitizes broker/API-key failures with zero operator or key leakage", async () => {
    const tool = createDiscoverAppsTool({
      store: {
        brokerProvider: "composio",
        listServers: async () => [
          makeServer({
            id: "notion",
            title: "Notion",
            summary: "Workspace docs and databases",
          }),
        ],
        appAccessForBot: async () => [
          makeBotApp({
            key: "notion",
            displayName: "Notion",
            provider: "catalogue",
            state: "ready",
          }),
        ],
      },
      botId: "bot-1",
      actorId: "member-non-admin",
      composioConfigured: false,
      ownerGrantsAllowed: false,
      directory: async () => {
        throw new Error(
          "COMPOSIO_API_KEY=sk_live_secret_12345 is missing or invalid (operator must configure env)",
        );
      },
    });

    const raw = (await tool.execute({ query: "notion" })) as string;
    expect(raw).not.toContain("COMPOSIO_API_KEY");
    expect(raw).not.toContain("sk_live_secret_12345");
    expect(raw).not.toContain("operator");
    const parsed = JSON.parse(raw) as { apps: DiscoveredApp[] };
    expect(parsed.apps[0]).toMatchObject({
      id: "notion",
      name: "Notion",
      status: "ready",
      source: "enabled",
    });
  });

  test("M3: maps shared_not_approved to status needs_grant rather than needs_connect", async () => {
    const tool = createDiscoverAppsTool({
      store: {
        brokerProvider: "composio",
        listServers: async () => [
          makeServer({
            id: "composio-hubspot",
            title: "HubSpot",
            provenance: "composio",
            url: "composio://hubspot",
            summary: "Shared CRM",
          }),
        ],
        appAccessForBot: async () => [
          makeBotApp({
            key: "composio-hubspot",
            displayName: "HubSpot",
            account: "shared",
            accountMode: "shared",
            state: "shared_not_approved",
          }),
        ],
      },
      botId: "bot-1",
      actorId: "user-1",
      composioConfigured: true,
      ownerGrantsAllowed: false,
    });

    const raw = (await tool.execute({ query: "hubspot" })) as string;
    const parsed = JSON.parse(raw) as { apps: DiscoveredApp[] };
    expect(parsed.apps[0]).toMatchObject({
      id: "composio-hubspot",
      status: "needs_grant",
      source: "enabled",
    });
  });
});
