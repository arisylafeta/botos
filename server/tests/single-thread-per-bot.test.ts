import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  type AgentChannel,
  ChannelNotFoundError,
  ChannelNotOwnerError,
  type ChannelStore,
  type ChannelSummary,
  createChannelRoutes,
  deduplicateDirectChannels,
  MAX_PREVIEW_GRAPHEMES,
  parseChannelInput,
  previewFromGroupMessage,
  previewFromParts,
  truncatePreview,
} from "../src/channels/routes";

const actor = {
  id: "user-1",
  email: "owner@supabots.test",
  role: "user" as const,
};

function makeApp(store: ChannelStore) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/",
    createChannelRoutes(store, async (context, next) => {
      context.set("actor", actor);
      await next();
    }),
  );
  return app;
}

describe("single-threaded direct channels per bot", () => {
  test("POST / with a single botId calls store.direct idempotently and returns the same channel & threadId", async () => {
    const byBot = new Map<string, AgentChannel>();
    let directCalls = 0;
    let createCalls = 0;

    const store = {
      async direct(_actor: unknown, agentId: string) {
        directCalls += 1;
        const existing = byBot.get(agentId);
        if (existing) return existing;
        const created: AgentChannel = {
          id: `channel-direct-${agentId}`,
          name: "Alpha",
          agentIds: [agentId],
          threadId: `thread-direct-${agentId}`,
          active: true,
          lastMessageAt: null,
        };
        byBot.set(agentId, created);
        return created;
      },
      async create(
        _actor: unknown,
        agentIds: string[],
        _tx?: unknown,
        options?: { title?: string | null },
      ) {
        createCalls += 1;
        return {
          id: `channel-group-${createCalls}`,
          name: agentIds.join(", "),
          agentIds,
          threadId: `thread-group-${createCalls}`,
          active: true,
          lastMessageAt: null,
          ...(options?.title !== undefined ? { title: options.title } : {}),
        };
      },
      async workIn() {
        return new Map();
      },
    } as unknown as ChannelStore;

    const app = makeApp(store);
    const first = await app.request("http://openbot.test/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentIds: ["bot-alpha"] }),
    });
    const second = await app.request("http://openbot.test/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentIds: ["bot-alpha"] }),
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const firstBody = (await first.json()) as { channel: AgentChannel };
    const secondBody = (await second.json()) as { channel: AgentChannel };
    expect(secondBody.channel.id).toBe(firstBody.channel.id);
    expect(secondBody.channel.threadId).toBe(firstBody.channel.threadId);
    expect(directCalls).toBe(2);
    expect(createCalls).toBe(0);
  });

  test("deduplicateDirectChannels keeps canonical direct channel per bot and preserves all groups and tasks", () => {
    const t1 = new Date("2026-12-01T10:00:00.000Z");
    const t2 = new Date("2026-12-01T11:00:00.000Z");
    const t3 = new Date("2026-12-01T12:00:00.000Z");

    const row = (
      id: string,
      agentIds: string[],
      lastMessageAt: Date | null,
      createdAt: Date,
      overrides: Partial<ChannelSummary> = {},
    ): ChannelSummary => ({
      id,
      name: id,
      agentIds,
      threadId: `t-${id}`,
      active: true,
      lastMessageAt,
      summary: null,
      opening: null,
      lastMessage: null,
      lastMessagePreview: null,
      lastMessageAgentId: null,
      createdAt,
      pinned: false,
      lastReadAt: null,
      canRename: true,
      task: false,
      ...overrides,
    });

    const result = deduplicateDirectChannels([
      row("alpha-pinned", ["alpha"], t1, t1, { pinned: true }),
      row("alpha-newest", ["alpha"], t3, t1),
      row("alpha-old", ["alpha"], t2, t1),
      row("beta-only", ["beta"], t2, t2),
      row("task-alpha", ["alpha"], t3, t3, { task: true }),
      row("group-1", ["alpha", "beta"], t3, t1),
      row("group-2", ["alpha", "beta"], t2, t1),
    ]);

    expect(result.map((c) => c.id)).toEqual([
      "alpha-pinned",
      "beta-only",
      "task-alpha",
      "group-1",
      "group-2",
    ]);
  });
});

describe("lastMessagePreview helpers and route serialization", () => {
  test("extracts plain text from direct message parts and skips reasoning/tool chunks", () => {
    expect(
      previewFromParts([
        { type: "reasoning", text: "internal thoughts" },
        { type: "tool-search", toolCallId: "1", state: "output-available" },
        { type: "text", text: "Hello **world**\n\nfrom   Bot!" },
      ]),
    ).toBe("Hello world from Bot!");
  });

  test("falls back cleanly for attachment-only, tool-only, reasoning-only, and empty parts", () => {
    expect(
      previewFromParts([
        {
          type: "file",
          mediaType: "image/png",
          url: "/api/attachments/1",
          filename: "shot.png",
        },
      ]),
    ).toBe("Sent an attachment");
    expect(
      previewFromParts([
        { type: "tool-browser", toolCallId: "2", state: "output-available" },
      ]),
    ).toBe("Used a tool");
    expect(previewFromParts([{ type: "reasoning", text: "hmm" }])).toBeNull();
    expect(previewFromParts([{ type: "text", text: "   \n  " }])).toBeNull();
    expect(previewFromParts(null)).toBeNull();
  });

  test("truncates long previews cleanly to MAX_PREVIEW_GRAPHEMES (~140 chars)", () => {
    const long = `Word ${"a".repeat(250)}`;
    const preview = truncatePreview(long);
    expect(preview).not.toBeNull();
    expect(Array.from(preview ?? "").length).toBe(MAX_PREVIEW_GRAPHEMES);
    expect(preview?.endsWith("…")).toBe(true);
  });

  test("extracts group previews including attachment-only fallback", () => {
    expect(previewFromGroupMessage("  First\n  second   line  ")).toBe(
      "First second line",
    );
    expect(
      previewFromGroupMessage("", { attachments: [{ id: "att-1" }] }),
    ).toBe("Sent an attachment");
    expect(previewFromGroupMessage("   ", {})).toBeNull();
  });

  test("GET / serializes lastMessagePreview on channel summaries", async () => {
    const createdAt = new Date("2026-12-01T10:00:00.000Z");
    const store = {
      async list() {
        return {
          channels: [
            {
              id: "ch-1",
              name: "Alpha",
              agentIds: ["alpha"],
              threadId: "t-1",
              active: true,
              lastMessageAt: createdAt,
              summary: null,
              opening: "Hi",
              lastMessage: "Hey there",
              lastMessagePreview: "Latest preview from thread",
              lastMessageAgentId: "alpha",
              createdAt,
              pinned: false,
              lastReadAt: null,
              canRename: true,
              task: false,
            },
          ],
          nextCursor: null,
        };
      },
      async workIn() {
        return new Map();
      },
    } as unknown as ChannelStore;

    const response = await makeApp(store).request("http://openbot.test/");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      channels: Array<{ lastMessagePreview: string | null }>;
    };
    expect(body.channels[0]?.lastMessagePreview).toBe(
      "Latest preview from thread",
    );
  });
});

describe("group naming on create and PATCH rename", () => {
  test("parseChannelInput accepts optional single-line title and rejects oversized titles", () => {
    expect(
      parseChannelInput({
        agentIds: ["b", "a"],
        title: "  Launch\n  Squad  ",
      }),
    ).toEqual({
      ok: true,
      value: { agentIds: ["a", "b"], title: "Launch Squad" },
    });

    expect(
      parseChannelInput({
        agentIds: ["a", "b"],
        title: "   ",
      }),
    ).toEqual({
      ok: true,
      value: { agentIds: ["a", "b"] },
    });

    expect(
      parseChannelInput({
        agentIds: ["a", "b"],
        title: "x".repeat(61),
      }).ok,
    ).toBe(false);
  });

  test("POST / persists and returns explicit title when creating a group", async () => {
    let capturedOptions: { title?: string | null } | undefined;
    const store = {
      async create(
        _actor: unknown,
        agentIds: string[],
        _tx?: unknown,
        options?: { title?: string | null },
      ) {
        capturedOptions = options;
        return {
          id: "grp-1",
          name: "Alpha, Beta",
          agentIds,
          threadId: "t-grp-1",
          active: true,
          lastMessageAt: null,
          title: options?.title ?? null,
        };
      },
      async workIn() {
        return new Map();
      },
    } as unknown as ChannelStore;

    const response = await makeApp(store).request("http://openbot.test/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentIds: ["alpha", "beta"],
        title: "Q4 Planning",
      }),
    });

    expect(response.status).toBe(201);
    expect(capturedOptions).toEqual({ title: "Q4 Planning" });
    const body = (await response.json()) as {
      channel: { id: string; title: string | null };
    };
    expect(body.channel.title).toBe("Q4 Planning");
  });

  test("PATCH /:channelId renames via title or name, updates pin, and maps owner/not-found errors", async () => {
    const calls: unknown[] = [];
    const store = {
      async rename(_actor: unknown, id: string, title: string | null) {
        calls.push(["rename", id, title]);
        if (id === "forbidden") throw new ChannelNotOwnerError(id);
        if (id === "missing") throw new ChannelNotFoundError(id);
        return title;
      },
      async setPinned(_actor: unknown, id: string, pinned: boolean) {
        calls.push(["pin", id, pinned]);
      },
    } as unknown as ChannelStore;
    const app = makeApp(store);

    const ok = await app.request("http://openbot.test/grp-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "  New Group Name ", pinned: true }),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      summary: "New Group Name",
      pinned: true,
    });

    const empty = await app.request("http://openbot.test/grp-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(empty.status).toBe(400);

    const forbidden = await app.request("http://openbot.test/forbidden", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Nope" }),
    });
    expect(forbidden.status).toBe(403);

    const missing = await app.request("http://openbot.test/missing", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Nope" }),
    });
    expect(missing.status).toBe(404);
  });
});
