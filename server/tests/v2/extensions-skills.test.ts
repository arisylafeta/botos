import { describe, expect, test } from "bun:test";
import {
  GetAppResponse,
  GetAppSetupResponse,
  GetBotAppResponse,
  GetBotSharedUseResponse,
  GetSkillResponse,
  GetSkillTeamGrantsResponse,
  ListAppAccessRequestsResponse,
  ListAppDirectoryResponse,
  ListAppsResponse,
  ListBotAppsResponse,
  ListBotGrantsResponse,
  ListGiveableAppsResponse,
  ListSharedUseRequestsResponse,
  ListSkillsResponse,
  ReplaceBotGrantResponse,
  ReplaceSkillResponse,
} from "../../../app/src/lib/api/generated/index.zod";
import {
  ADMIN,
  assertProblem,
  createExtensionHarness,
  expectSchema,
} from "./support/extension-harness";

/**
 * Contract tests for server/src/v2/skills.ts: Skills, Apps, Bot grants, Shared use and App access
 * requests, delegating to the v1 Plugins surface (`/api/plugins`).
 */

type Skill = {
  id: string;
  slug: string;
  ownerUserId: string | null;
  title: string;
  summary: string;
  instructions: string;
  origin: string;
  installedBy: string | null;
  grantedTo: string[];
  tools: string[];
};

function makeServer(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: "GitHub",
    logo: null,
    vendor: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    summary: "Issues and pull requests",
    docsUrl: "https://docs.github.com",
    provenance: "first-party",
    hasCredential: true,
    toolsRefreshedAt: "2026-01-01T00:00:00.000Z",
    lastError: null,
    skippedTools: [],
    addedBy: ADMIN.email,
    dynamicClient: false,
    signIn: true,
    authScheme: null,
    accountMode: null,
    entraScope: null,
    sharedVendorConnected: false,
    sharedOnly: false,
    ownCredential: false,
    ownerGrants: "admin",
    ownerGrantsChosen: null,
    tools: [
      {
        serverId: id,
        name: "list_issues",
        description: "List issues",
        inputSchema: {},
        ref: `${id}/list_issues`,
        effect: "read",
        destructive: false,
        labelledRead: true,
        grantedTo: ["bot-1"],
      },
    ],
    withdrawn: [],
    ...overrides,
  };
}

const ACCESS = {
  key: "github",
  displayName: "GitHub",
  logo: null,
  provider: "catalogue",
  account: "personal",
  connect: "oauth",
  authScheme: null,
  accountMode: null,
  state: "not_connected",
  unavailable: null,
  accountHolder: "you",
  asksFirst: false,
  granted: true,
  ownerGrants: "admin",
  givenByOwner: false,
  needsConnect: true,
  connectedAt: null,
  requestKind: null,
  request: null,
};

const REQUEST = {
  id: "req-1",
  appKey: "github",
  appTitle: "GitHub",
  kind: "grant",
  status: "pending",
  agentId: "bot-1",
  botName: "Ada",
  requestedBy: "user-member-1",
  requesterEmail: "grace@botos.test",
  requesterName: "Grace Hopper",
  createdAt: "2026-01-01T00:00:00.000Z",
  resolvedAt: null,
  resolvedBy: null,
};

function createPluginStore() {
  const skills = new Map<string, Skill>([
    [
      "summarize",
      {
        id: "s-1",
        slug: "summarize",
        ownerUserId: null,
        title: "Summarize",
        summary: "Summarize a thread",
        instructions: "Summarize it.",
        origin: "custom",
        installedBy: ADMIN.email,
        grantedTo: ["bot-1"],
        tools: [],
      },
    ],
  ]);
  const grants: { kind: string; ref: string; agentId: string }[] = [];
  const removed: { kind: string; ref: string; agentId: string }[] = [];
  const store = {
    brokerProvider: "composio" as const,
    listServers: async () => [makeServer("github")],
    listSkills: async () => [...skills.values()],
    skillOwner: async (slug: string) =>
      skills.has(slug) ? (skills.get(slug)?.ownerUserId ?? null) : undefined,
    installSkill: async (input: {
      slug: string;
      title: string;
      summary: string;
      instructions: string;
      ownerUserId: string | null;
      tools?: string[];
    }) => {
      skills.set(input.slug, {
        id: `s-${input.slug}`,
        slug: input.slug,
        ownerUserId: input.ownerUserId,
        title: input.title,
        summary: input.summary,
        instructions: input.instructions,
        origin: "custom",
        installedBy: null,
        grantedTo: [],
        tools: input.tools ?? [],
      });
    },
    uninstallSkill: async (slug: string) => {
      skills.delete(slug);
    },
    listForAgent: async () => ({
      tools: [
        {
          ref: "github/list_issues",
          toolName: "list_issues",
          description: "List issues",
          inputSchema: {},
          destructive: false,
          read: true,
        },
      ],
      skills: [
        {
          slug: "summarize",
          title: "Summarize",
          summary: "Summarize a thread",
          instructions: "Summarize it.",
          tools: [],
        },
      ],
    }),
    agentIsRegistered: async () => true,
    agentOwner: async () => ADMIN.id,
    grant: async (kind: string, ref: string, agentId: string) => {
      grants.push({ kind, ref, agentId });
    },
    revoke: async (kind: string, ref: string, agentId: string) => {
      removed.push({ kind, ref, agentId });
    },
    appAccessForBot: async () => [ACCESS],
    inspectApp: async () => ({
      access: ACCESS,
      unavailable: null,
      answeringId: "github",
      rowIds: ["github"],
      toolkit: null,
      entry: null,
      sharedUsable: false,
      vouched: false,
    }),
    giveableApps: async () => [
      { key: "github", displayName: "GitHub", logo: null, account: "personal" },
    ],
    pendingAppAccessRequests: async () => [REQUEST],
    closeAppAccessRequest: async (input: { id: string; status: string }) =>
      input.id === REQUEST.id ? { ...REQUEST, status: input.status } : null,
    appAccessRequest: async () => null,
    recordAppAccessEvent: async () => {},
  };
  return { store, grants, removed, skills };
}

function harness(as: "admin" | "member" | null = "admin") {
  const plugins = createPluginStore();
  const h = createExtensionHarness({ as, args: { 14: plugins.store } });
  return { ...h, plugins };
}

describe("API v2 Skills", () => {
  test("GET /skills lists the caller's skills as a SkillPage", async () => {
    const { call } = harness();
    const body = await expectSchema<{ skills: { slug: string }[] }>(
      await call("GET", "/skills"),
      ListSkillsResponse,
    );
    expect(body.skills.map((skill) => skill.slug)).toEqual(["summarize"]);
  });

  test("GET /skills/:skillId reads one skill, and an unknown one is a 404 problem", async () => {
    const { call } = harness();
    const body = await expectSchema<{ botIds: string[] }>(
      await call("GET", "/skills/summarize"),
      GetSkillResponse,
    );
    expect(body.botIds).toEqual(["bot-1"]);
    await assertProblem(
      await call("GET", "/skills/missing"),
      404,
      "skill_not_found",
    );
  });

  test("PUT /skills/:skillId writes a skill through v1 and answers it", async () => {
    const { call, plugins } = harness();
    const body = await expectSchema<{ slug: string; ownerId: string | null }>(
      await call("PUT", "/skills/standup", {
        title: "Standup",
        summary: "Daily standup",
        instructions: "Write the standup.",
        tools: [],
      }),
      ReplaceSkillResponse,
    );
    expect(body.slug).toBe("standup");
    expect(body.ownerId).toBe(ADMIN.id);
    expect(plugins.skills.has("standup")).toBe(true);
  });

  test("PUT /skills/:skillId with a bad body is a 400 problem", async () => {
    const { call } = harness();
    await assertProblem(
      await call("PUT", "/skills/standup", { title: "" }),
      400,
    );
  });

  test("a member cannot write a skill for everyone", async () => {
    const { call } = harness("member");
    await assertProblem(
      await call("PUT", "/skills/standup", {
        title: "Standup",
        instructions: "Write it.",
        tools: [],
        forEveryone: true,
      }),
      403,
    );
  });

  test("DELETE /skills/:skillId answers 204", async () => {
    const { call, plugins } = harness();
    const res = await call("DELETE", "/skills/summarize");
    expect(res.status).toBe(204);
    expect(plugins.skills.has("summarize")).toBe(false);
  });

  test("skill team grants: admin reads none, member is refused, a non-empty write is not available", async () => {
    const { call } = harness();
    await expectSchema(
      await call("GET", "/skills/summarize/team-grants"),
      GetSkillTeamGrantsResponse,
    );
    await assertProblem(
      await call("PUT", "/skills/summarize/team-grants", { teams: ["t-1"] }),
      501,
      "teams_not_available",
    );
    const member = harness("member");
    await assertProblem(
      await member.call("GET", "/skills/summarize/team-grants"),
      403,
      "admin_only",
    );
  });
});

describe("API v2 Apps", () => {
  test("GET /apps maps v1 servers to the App envelope", async () => {
    const { call } = harness();
    const body = await expectSchema<{
      apps: { id: string; source: string; tools: unknown[] }[];
    }>(await call("GET", "/apps"), ListAppsResponse);
    expect(body.apps[0]?.id).toBe("github");
    expect(body.apps[0]?.source).toBe("catalogue");
    expect(body.apps[0]?.tools.length).toBe(1);
  });

  test("GET /apps/:appId reads one app; unknown is a 404 problem", async () => {
    const { call } = harness();
    await expectSchema(await call("GET", "/apps/github"), GetAppResponse);
    await assertProblem(await call("GET", "/apps/nope"), 404, "app_not_found");
  });

  test("GET /app-setup and /app-directory answer schema-valid bodies", async () => {
    const { call } = harness();
    const setup = await expectSchema<{ directoryAvailable: boolean }>(
      await call("GET", "/app-setup"),
      GetAppSetupResponse,
    );
    expect(setup.directoryAvailable).toBe(false);
    const directory = await expectSchema<{ entries: { source: string }[] }>(
      await call("GET", "/app-directory"),
      ListAppDirectoryResponse,
    );
    expect(
      directory.entries.every((entry) => entry.source === "catalogue"),
    ).toBe(true);
  });

  test("a member may not browse the wider directory", async () => {
    const { call } = harness("member");
    await assertProblem(
      await call("GET", "/app-directory?source=directory"),
      403,
      "admin_only",
    );
  });

  test("app writes reserved for an admin are refused for a member", async () => {
    const { call } = harness("member");
    await assertProblem(await call("POST", "/apps/github/refresh"), 403);
    await assertProblem(
      await call("PATCH", "/apps/github", { ownerGrants: "any" }),
      403,
    );
    await assertProblem(
      await call("GET", "/apps/github/team-grants"),
      403,
      "admin_only",
    );
  });

  test("GET /people/me/giveable-apps answers the person's giveable apps; another person is refused", async () => {
    const { call } = harness();
    const body = await expectSchema<{ apps: { id: string }[] }>(
      await call("GET", "/people/me/giveable-apps"),
      ListGiveableAppsResponse,
    );
    expect(body.apps.map((app) => app.id)).toEqual(["github"]);
    await assertProblem(
      await call("GET", "/people/someone-else/giveable-apps"),
      403,
      "forbidden_person_scope",
    );
  });
});

describe("API v2 Bot grants & a Bot's apps", () => {
  test("GET /bots/:botId/grants maps actions and skills to grant addresses", async () => {
    const { call } = harness();
    const body = await expectSchema<{ grants: { id: string; kind: string }[] }>(
      await call("GET", "/bots/bot-1/grants"),
      ListBotGrantsResponse,
    );
    expect(body.grants.map((grant) => grant.id)).toEqual([
      "action:github:list_issues",
      "skill:summarize",
    ]);
    const skillsOnly = await expectSchema<{ grants: { kind: string }[] }>(
      await call("GET", "/bots/bot-1/grants?kind=skill"),
      ListBotGrantsResponse,
    );
    expect(skillsOnly.grants.map((grant) => grant.kind)).toEqual(["skill"]);
  });

  test("PUT /bots/:botId/grants/:grantId gives the grant through v1 and answers it", async () => {
    const { call, plugins } = harness();
    const body = await expectSchema<{ id: string }>(
      await call("PUT", "/bots/bot-1/grants/skill:summarize", {}),
      ReplaceBotGrantResponse,
    );
    expect(body.id).toBe("skill:summarize");
    expect(plugins.grants).toEqual([
      { kind: "skill", ref: "summarize", agentId: "bot-1" },
    ]);
  });

  test("a malformed grant address is a 400 problem", async () => {
    const { call } = harness();
    await assertProblem(
      await call("PUT", "/bots/bot-1/grants/nonsense", {}),
      400,
      "invalid_grant",
    );
    await assertProblem(
      await call("DELETE", "/bots/bot-1/grants/nonsense"),
      400,
      "invalid_grant",
    );
  });

  test("GET /bots/:botId/apps and /bots/:botId/apps/:appId map app access", async () => {
    const { call } = harness();
    const list = await expectSchema<{ apps: { id: string; state: string }[] }>(
      await call("GET", "/bots/bot-1/apps"),
      ListBotAppsResponse,
    );
    expect(list.apps[0]).toMatchObject({
      id: "github",
      state: "not_connected",
    });
    await expectSchema(
      await call("GET", "/bots/bot-1/apps/github"),
      GetBotAppResponse,
    );
  });

  test("a member may not approve an app for a Bot or translate grants", async () => {
    const { call } = harness("member");
    await assertProblem(
      await call("POST", "/bots/bot-1/apps/github/approve"),
      403,
      "admin_only",
    );
  });
});

describe("API v2 App access requests", () => {
  test("GET /app-access-requests maps v1 requests", async () => {
    const { call } = harness();
    const body = await expectSchema<{
      appAccessRequests: { appId: string; botId: string }[];
    }>(
      await call("GET", "/app-access-requests"),
      ListAppAccessRequestsResponse,
    );
    expect(body.appAccessRequests[0]).toMatchObject({
      appId: "github",
      botId: "bot-1",
    });
  });

  test("dismiss is admin-only and answers the closed request", async () => {
    const admin = harness();
    const res = await admin.call("POST", "/app-access-requests/req-1/dismiss");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe("dismissed");
    const member = harness("member");
    await assertProblem(
      await member.call("POST", "/app-access-requests/req-1/dismiss"),
      403,
      "admin_only",
    );
  });
});

describe("API v2 Shared use", () => {
  test("shared-use requests are admin-only and empty when shared accounts aren't set up", async () => {
    const { call } = harness();
    await expectSchema(
      await call("GET", "/shared-use-requests"),
      ListSharedUseRequestsResponse,
    );
    await expectSchema(
      await call("GET", "/bots/bot-1/shared-use"),
      GetBotSharedUseResponse,
    );
    await assertProblem(
      await call("POST", "/shared-use-requests", {
        botId: "bot-1",
        serverId: "github",
        reason: "publish",
      }),
      503,
      "shared_use_not_configured",
    );
    const member = harness("member");
    await assertProblem(
      await member.call("GET", "/shared-use-requests"),
      403,
      "admin_only",
    );
  });
});

describe("API v2 Skills & Apps — Plugins surface not configured", () => {
  test("reads answer empty pages and writes refuse with a 503 problem, never a raw 404", async () => {
    const { call } = createExtensionHarness();
    const skills = await expectSchema<{ skills: unknown[] }>(
      await call("GET", "/skills"),
      ListSkillsResponse,
    );
    expect(skills.skills).toEqual([]);
    const apps = await expectSchema<{ apps: unknown[] }>(
      await call("GET", "/apps"),
      ListAppsResponse,
    );
    expect(apps.apps).toEqual([]);
    await expectSchema(
      await call("GET", "/bots/bot-1/grants"),
      ListBotGrantsResponse,
    );
    await expectSchema(
      await call("GET", "/bots/bot-1/apps"),
      ListBotAppsResponse,
    );
    await expectSchema(
      await call("GET", "/app-access-requests"),
      ListAppAccessRequestsResponse,
    );
    await assertProblem(
      await call("PUT", "/skills/standup", {
        title: "x",
        instructions: "y",
        tools: [],
      }),
      503,
      "apps_not_configured",
    );
    await assertProblem(
      await call("DELETE", "/apps/github"),
      503,
      "apps_not_configured",
    );
  });

  test("signed out is a 401 problem", async () => {
    const { call } = createExtensionHarness({ as: null });
    await assertProblem(await call("GET", "/skills"), 401);
    await assertProblem(await call("GET", "/apps"), 401);
  });
});
