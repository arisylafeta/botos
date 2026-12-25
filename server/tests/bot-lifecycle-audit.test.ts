import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createAgentRoutes } from "../src/agents/routes";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";

/**
 * The actions that change what a Bot is, and what it can reach.
 *
 * The trail recorded every mouse movement a Bot made and nothing about the Bot itself. Ten mutating
 * routes wrote one audit row between them, and there was no event type for any of the other nine, so
 * this was a missing vocabulary before it was a missing call.
 *
 * A Bot's endpoint is where conversation content is sent and its callback token is a capability
 * handed to somebody else's infrastructure. "Who pointed this Bot at that host, and when" is the
 * first question asked in an incident and the trail could not answer it.
 */

const ACTOR = { id: "u1", email: "admin@openbot.test", role: "admin" } as const;

function app(overrides: Record<string, unknown> = {}) {
  const rows: AuditEventInput[] = [];
  const auditStore: AuditStore = {
    insert: async (event) => void rows.push(event),
  };

  const store = {
    get: async (_actor: unknown, id: string) =>
      id === "bot-1" ? { id: "bot-1", name: "Sales" } : null,
    create: async () => ({ id: "bot-1", name: "Sales" }),
    update: async () => ({ id: "bot-1", name: "Sales" }),
    duplicate: async () => ({ id: "bot-2", name: "Sales copy" }),
    setHidden: async () => undefined,
    setPinned: async () => undefined,
    softDelete: async () => undefined,
    ...overrides,
  } as never;

  const requireUser: MiddlewareHandler = async (context, next) => {
    context.set("actor", ACTOR);
    await next();
  };

  const routes = createAgentRoutes(store, requireUser, auditStore);
  return { rows, hono: new Hono().route("/api/agents", routes) };
}

type MiddlewareHandler = Parameters<typeof createAgentRoutes>[1];

/** Everything the input parser insists on, so a test about auditing is not a test about validation. */
const VALID = {
  name: "Sales",
  title: "Sales assistant",
  roleDescription: "Helps with sales questions.",
  visibility: "public",
};

const json = (body: Record<string, unknown>) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ ...VALID, ...body }),
});

describe("what a Bot is, on the trail", () => {
  test("creating one records who may reach it", async () => {
    const { rows, hono } = app();

    await hono.request("http://t/api/agents", json({ visibility: "private" }));

    expect(rows[0]?.eventType).toBe("bot.created");
    expect(rows[0]?.targetId).toBe("bot-1");
    expect(rows[0]?.payload.visibility).toBe("private");
    expect(rows[0]?.actorUserId).toBe("u1");
  });

  test("opening one to the whole deployment says so", async () => {
    const { rows, hono } = app();

    await hono.request("http://t/api/agents/bot-1", {
      ...json({ visibility: "public" }),
      method: "PATCH",
    });

    expect(rows[0]?.eventType).toBe("bot.updated");
    expect(rows[0]?.payload.visibility).toBe("public");
  });

  test("an edit that leaves it private says that too", async () => {
    const { rows, hono } = app();

    await hono.request("http://t/api/agents/bot-1", {
      ...json({ visibility: "private", title: "Sales assistant, revised" }),
      method: "PATCH",
    });

    expect(rows[0]?.payload.visibility).toBe("private");
  });

  test.each([
    ["/api/agents/bot-1/hide", "POST", "bot.hidden"],
    ["/api/agents/bot-1/unhide", "POST", "bot.unhidden"],
    ["/api/agents/bot-1/pin", "POST", "bot.pinned"],
    ["/api/agents/bot-1/unpin", "POST", "bot.unpinned"],
    ["/api/agents/bot-1", "DELETE", "bot.deleted"],
  ])("%s writes %s", async (path, method, eventType) => {
    const { rows, hono } = app();

    await hono.request(`http://t${path}`, { method });

    expect(rows[0]?.eventType).toBe(eventType);
    expect(rows[0]?.targetId).toBe("bot-1");
  });

  test("duplicating records the copy and names the original", async () => {
    // A duplicate inherits an endpoint, so a reader needs to know a second Bot now points at it.
    const { rows, hono } = app();

    await hono.request("http://t/api/agents/bot-1/duplicate", {
      method: "POST",
    });

    expect(rows[0]?.eventType).toBe("bot.duplicated");
    expect(rows[0]?.targetId).toBe("bot-2");
    expect(rows[0]?.payload.copiedFrom).toBe("bot-1");
  });

  test("a refused change writes nothing", async () => {
    // The row says what happened. An attempt that the store rejected did not happen.
    const { rows, hono } = app({
      update: async () => {
        throw new Error("nope");
      },
    });

    await hono.request("http://t/api/agents/bot-1", {
      ...json({ endpoint: "https://partner.example/ag-ui" }),
      method: "PATCH",
    });

    expect(rows).toHaveLength(0);
  });

  test("a decline is recorded against a Bot the caller may reach", async () => {
    // The Bot reports through the person's session, so the row is only worth what that session
    // could reach: a decline on a Bot the caller may talk to is the Bot's own word.
    const { rows, hono } = app();

    const response = await hono.request("http://t/api/agents/bot-1/declined", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "It asked me to delete the ledger." }),
    });

    expect(response.status).toBe(200);
    expect(rows[0]?.eventType).toBe("bot.declined");
    expect(rows[0]?.targetId).toBe("bot-1");
    expect(rows[0]?.payload.reportedBy).toBe("the Bot itself");
  });

  test("a decline against a Bot the caller cannot reach is not found, and writes nothing", async () => {
    // Every other route here asks the store first. Without the same question, a signed-in person
    // could write "the Bot itself declined" against any id at all and an administrator would read
    // it as something the Bot said.
    const { rows, hono } = app();

    const response = await hono.request(
      "http://t/api/agents/somebody-elses-bot/declined",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "Forged." }),
      },
    );

    expect(response.status).toBe(404);
    expect(rows).toHaveLength(0);
  });

  test("a trail that is down does not fail the change", async () => {
    // The Bot is already updated and the caller has been told so.
    const failing: AuditStore = {
      insert: async () => {
        throw new Error("the trail is unavailable");
      },
    };
    const requireUser: MiddlewareHandler = async (context, next) => {
      context.set("actor", ACTOR);
      await next();
    };
    const routes = createAgentRoutes(
      { setHidden: async () => undefined } as never,
      requireUser,
      failing,
    );
    const hono = new Hono<{ Variables: AppVariables }>().route(
      "/api/agents",
      routes,
    );

    const response = await hono.request("http://t/api/agents/bot-1/hide", {
      method: "POST",
    });

    expect(response.status).toBe(204);
  });
});
