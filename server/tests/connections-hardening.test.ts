import { describe, expect, test } from "bun:test";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import type { PluginRouteContext } from "../src/plugins/route-groups/context";
import { mountServerRoutes } from "../src/plugins/route-groups/servers";
import {
  CustomServerRefusedError,
  type PluginStore,
} from "../src/plugins/store";

function createTestServerApp(storeOverrides: Partial<PluginStore>) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const store = {
    listServers: async () => [],
    storeServerKey: async () => "cred_123",
    revokeServerKey: async () => {},
    addCustomServer: async () => {
      throw new Error("not mocked");
    },
    ...storeOverrides,
  } as unknown as PluginStore;

  const ctx: PluginRouteContext = {
    routes,
    store,
    requireUser: async (c, next) => {
      c.set("actor", { id: "admin_1", role: "admin" });
      await next();
    },
    activeProvider: () => undefined,
    activeVendor: () => "composio",
    appOfUrl: () => undefined,
    actorEmail: () => "admin@example.com",
    skillActor: () => ({ id: "admin_1", role: "admin" }),
  };

  mountServerRoutes(ctx);
  return routes;
}

describe("Connections backend hardening", () => {
  test("POST /servers/by-url returns 409 with curated catalogueKey when URL matches CATALOGUE (e.g. Treg)", async () => {
    const app = createTestServerApp({});
    const res = await app.request("/servers/by-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "My Treg",
        url: "https://treg.to/mcp/",
        token: "treg_live_secret_token_123",
      }),
    });

    expect(res.status).toBe(409);
    const body = (await res.json()) as {
      code?: string;
      catalogueKey?: string;
      error?: string;
    };
    expect(body.code).toBe("curated-catalogue-match");
    expect(body.catalogueKey).toBe("treg-authenticated");
    expect(body.error).toContain("Connections catalogue");
  });

  test("POST /servers/by-url revokes stored credential if addCustomServer throws before creating mcp_servers", async () => {
    const revoked: string[] = [];
    const app = createTestServerApp({
      storeServerKey: async () => "cred_orphaned_99",
      revokeServerKey: async (id) => {
        revoked.push(id);
      },
      addCustomServer: async () => {
        throw new CustomServerRefusedError("Address refused.");
      },
    });

    const res = await app.request("/servers/by-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Internal MCP",
        url: "https://mcp.example.org/mcp",
        token: "my-secret-api-key-123456",
      }),
    });

    expect(res.status).toBe(400);
    expect(revoked).toEqual(["cred_orphaned_99"]);
  });

  test("sanitizeRunError redacts Bearer/Basic/api_key secrets before storing mcp_servers.last_error", () => {
    const vendorEcho =
      "401 Unauthorized: invalid header Authorization: Bearer sk-proj-supersecret1234567890 and api_key=my_secret_key_999";
    const redacted = sanitizeRunError(vendorEcho).slice(0, 400);
    expect(redacted).not.toContain("sk-proj-supersecret1234567890");
    expect(redacted).not.toContain("my_secret_key_999");
    expect(redacted).toContain("[REDACTED]");
  });
});
