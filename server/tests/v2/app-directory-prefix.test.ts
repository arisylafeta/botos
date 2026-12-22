import { describe, expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import {
  CreateAppResponse,
  ListAppDirectoryResponse,
  ListAppsResponse,
} from "../../../app/src/lib/api/generated/index.zod";
import type { AppVariables } from "../../src/auth/guards";
import { loadConfig } from "../../src/config";
import type { V2Deps, V2Variables } from "../../src/v2/org";
import { createV2SkillRoutes } from "../../src/v2/skills";
import { testEnvironment } from "../support/environment";
import {
  ADMIN,
  assertProblem,
  expectSchema,
} from "./support/extension-harness";

/**
 * Verifies unambiguous `catalogue:<key>` vs `directory:<slug>` prefix emission and routing in
 * `server/src/v2/skills.ts`, ensuring Composio directory slugs that share names with built-in
 * catalogue keys (`notion`, `exa`, `firecrawl`) never collide.
 */

type RecordedV1Call = {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
};

function makeServer(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: id,
    logo: null,
    vendor: "Built-in",
    url: `https://mcp.example.test/${id}`,
    summary: `${id} summary`,
    docsUrl: `https://docs.example.test/${id}`,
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
    ownerGrants: "admin",
    ownerGrantsChosen: null,
    tools: [],
    withdrawn: [],
    ...overrides,
  };
}

function createPrefixHarness() {
  const calls: RecordedV1Call[] = [];
  const servers: Record<string, unknown>[] = [];

  const catalogue = [
    {
      key: "notion",
      title: "Notion (Built-in)",
      vendor: "Notion",
      summary: "First-party Notion MCP",
      docsUrl: "https://developers.notion.com",
      auth: "user-oauth",
      perInstance: false,
      oneStep: true,
    },
    {
      key: "exa",
      title: "Exa Search (Built-in)",
      vendor: "Exa",
      summary: "Built-in Exa web search",
      docsUrl: "https://docs.exa.ai",
      auth: "deployment-bearer",
      perInstance: false,
      oneStep: false,
    },
    {
      key: "firecrawl",
      title: "Firecrawl (Built-in)",
      vendor: "Firecrawl",
      summary: "Built-in web scraping",
      docsUrl: "https://docs.firecrawl.dev",
      auth: "deployment-bearer",
      perInstance: false,
      oneStep: false,
    },
  ];

  const composioApps = [
    {
      slug: "notion",
      name: "Notion",
      description: "Composio Notion toolkit",
      logo: "https://cdn.example.test/notion.png",
      categories: ["Productivity"],
      actionCount: 24,
      classifiedCount: 24,
      permissionCount: 4,
      scopedActionCount: 24,
      connection: { kind: "oauth" },
      enabled: false,
    },
    {
      slug: "exa",
      name: "Exa",
      description: "Composio Exa toolkit",
      logo: "https://cdn.example.test/exa.png",
      categories: ["Search"],
      actionCount: 6,
      classifiedCount: 6,
      permissionCount: 1,
      scopedActionCount: 6,
      connection: { kind: "fields" },
      enabled: false,
    },
    {
      slug: "firecrawl",
      name: "Firecrawl",
      description: "Composio Firecrawl toolkit",
      logo: "https://cdn.example.test/firecrawl.png",
      categories: ["Scraping"],
      actionCount: 8,
      classifiedCount: 8,
      permissionCount: 1,
      scopedActionCount: 8,
      connection: { kind: "fields" },
      enabled: false,
    },
    {
      slug: "linear",
      name: "Linear",
      description: "Composio Linear toolkit",
      logo: "https://cdn.example.test/linear.png",
      categories: ["Engineering"],
      actionCount: 30,
      classifiedCount: 30,
      permissionCount: 3,
      scopedActionCount: 30,
      connection: { kind: "oauth" },
      enabled: false,
    },
  ];

  const v1Fetch: V2Deps["v1Fetch"] = async (request) => {
    const url = new URL(request.url);
    const body =
      request.method === "POST"
        ? ((await request.json().catch(() => null)) as Record<
            string,
            unknown
          > | null)
        : null;
    calls.push({ method: request.method, path: url.pathname, body });

    if (request.method === "GET" && url.pathname === "/api/plugins") {
      return Response.json({
        catalogue,
        composioConfigured: true,
        provider: "composio",
        servers,
        skills: [],
      });
    }

    if (
      request.method === "GET" &&
      url.pathname === "/api/plugins/composio/apps"
    ) {
      return Response.json({ apps: composioApps });
    }

    if (request.method === "POST" && url.pathname === "/api/plugins/servers") {
      const key = String(body?.key ?? "");
      const created = makeServer(key, {
        title: `${key} (Built-in)`,
        provenance: "first-party",
      });
      servers.push(created);
      return Response.json({ server: created }, { status: 201 });
    }

    if (
      request.method === "POST" &&
      url.pathname === "/api/plugins/composio/apps"
    ) {
      const slug = String(body?.slug ?? "");
      const created = makeServer(`composio-${slug}`, {
        title: `${slug} (Composio)`,
        vendor: null,
        url: `composio://${slug}`,
        provenance: "composio",
        authScheme: "OAUTH2",
        accountMode: "personal",
      });
      servers.push(created);
      return Response.json({ server: created }, { status: 201 });
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  };

  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", {
      id: ADMIN.id,
      email: ADMIN.email,
      name: ADMIN.name,
      role: "admin",
    });
    await next();
  };

  const app = new Hono<{ Variables: V2Variables }>();
  app.use("*", async (c, next) => {
    c.set("actor", {
      id: ADMIN.id,
      email: ADMIN.email,
      name: ADMIN.name,
      role: "admin",
    });
    c.set("organizationId", "default");
    await next();
  });

  app.route(
    "/api/v2/organizations/default",
    createV2SkillRoutes({
      config: loadConfig(testEnvironment({})),
      requireUser,
      v1Fetch,
    }),
  );

  async function call(method: string, path: string, body?: unknown) {
    return app.request(
      `http://openbot.test/api/v2/organizations/default${path}`,
      {
        method,
        headers:
          body !== undefined
            ? { "content-type": "application/json" }
            : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
    );
  }

  return { call, calls };
}

describe("API v2 app-directory catalogue: / directory: prefix handling", () => {
  test("GET /app-directory emits unambiguous catalogue:<key> and directory:<slug> IDs", async () => {
    const { call } = createPrefixHarness();
    const body = await expectSchema<{
      entries: Array<{ id: string; source: "catalogue" | "directory" }>;
    }>(await call("GET", "/app-directory"), ListAppDirectoryResponse);

    const catalogueIds = body.entries
      .filter((e) => e.source === "catalogue")
      .map((e) => e.id);
    const directoryIds = body.entries
      .filter((e) => e.source === "directory")
      .map((e) => e.id);

    expect(catalogueIds).toEqual([
      "catalogue:notion",
      "catalogue:exa",
      "catalogue:firecrawl",
    ]);
    expect(directoryIds).toEqual([
      "directory:exa",
      "directory:firecrawl",
      "directory:linear",
      "directory:notion",
    ]);
    // All IDs across catalogue + directory are globally unique despite overlapping slugs.
    expect(new Set(body.entries.map((e) => e.id)).size).toBe(
      body.entries.length,
    );
  });

  test("POST /apps routes catalogue:notion strictly to built-in catalogue and directory:notion strictly to Composio without collision", async () => {
    const { call, calls } = createPrefixHarness();

    const catRes = await expectSchema<{
      id: string;
      source: string;
      directoryEntryId: string | null;
    }>(
      await call("POST", "/apps", {
        from: "directory",
        directoryEntryId: "catalogue:notion",
      }),
      CreateAppResponse,
      201,
    );
    expect(catRes.id).toBe("notion");
    expect(catRes.source).toBe("catalogue");
    expect(catRes.directoryEntryId).toBe("catalogue:notion");

    const dirRes = await expectSchema<{
      id: string;
      source: string;
      directoryEntryId: string | null;
    }>(
      await call("POST", "/apps", {
        from: "directory",
        directoryEntryId: "directory:notion",
      }),
      CreateAppResponse,
      201,
    );
    expect(dirRes.id).toBe("composio-notion");
    expect(dirRes.source).toBe("directory");
    expect(dirRes.directoryEntryId).toBe("directory:notion");

    const postCalls = calls.filter((c) => c.method === "POST");
    expect(postCalls).toEqual([
      {
        method: "POST",
        path: "/api/plugins/servers",
        body: { key: "notion" },
      },
      {
        method: "POST",
        path: "/api/plugins/composio/apps",
        body: { slug: "notion" },
      },
    ]);

    // GET /apps preserves prefixed directoryEntryId on both rows.
    const listed = await expectSchema<{
      apps: Array<{
        id: string;
        source: string;
        directoryEntryId: string | null;
      }>;
    }>(await call("GET", "/apps"), ListAppsResponse);
    expect(listed.apps.map((a) => [a.id, a.directoryEntryId])).toEqual([
      ["notion", "catalogue:notion"],
      ["composio-notion", "directory:notion"],
    ]);
  });

  test("POST /apps keeps colliding slugs exa & firecrawl separated and preserves backward compatibility for bare legacy IDs", async () => {
    const { call, calls } = createPrefixHarness();

    // Colliding Composio slugs must NOT be hijacked by built-in catalogue keys.
    await expectSchema(
      await call("POST", "/apps", {
        from: "directory",
        directoryEntryId: "directory:exa",
      }),
      CreateAppResponse,
      201,
    );
    await expectSchema(
      await call("POST", "/apps", {
        from: "directory",
        directoryEntryId: "directory:firecrawl",
      }),
      CreateAppResponse,
      201,
    );

    // Backward-compatible bare legacy IDs still route cleanly.
    await expectSchema(
      await call("POST", "/apps", {
        from: "directory",
        directoryEntryId: "exa",
      }),
      CreateAppResponse,
      201,
    );
    await expectSchema(
      await call("POST", "/apps", {
        from: "directory",
        directoryEntryId: "linear",
      }),
      CreateAppResponse,
      201,
    );

    const postCalls = calls.filter((c) => c.method === "POST");
    expect(postCalls).toEqual([
      {
        method: "POST",
        path: "/api/plugins/composio/apps",
        body: { slug: "exa" },
      },
      {
        method: "POST",
        path: "/api/plugins/composio/apps",
        body: { slug: "firecrawl" },
      },
      {
        method: "POST",
        path: "/api/plugins/servers",
        body: { key: "exa" },
      },
      {
        method: "POST",
        path: "/api/plugins/composio/apps",
        body: { slug: "linear" },
      },
    ]);
  });

  test("POST /apps rejects empty directoryEntryId or empty prefix suffix with 400", async () => {
    const { call, calls } = createPrefixHarness();

    await assertProblem(
      await call("POST", "/apps", {
        from: "directory",
        directoryEntryId: "catalogue:",
      }),
      400,
      "invalid_request",
    );
    await assertProblem(
      await call("POST", "/apps", {
        from: "directory",
        directoryEntryId: "directory:",
      }),
      400,
      "invalid_request",
    );
    await assertProblem(
      await call("POST", "/apps", {
        from: "directory",
        directoryEntryId: "   ",
      }),
      400,
      "invalid_request",
    );
    await assertProblem(
      await call("POST", "/apps", {
        from: "directory",
        directoryEntryId: "foo:bar",
      }),
      400,
      "invalid_request",
    );
    await assertProblem(
      await call("POST", "/apps", {
        from: "directory",
        directoryEntryId: "catalogue :notion",
      }),
      400,
      "invalid_request",
    );

    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
  });
});
