import { describe, expect, test } from "bun:test";
import type { AbstractAgent, BaseEvent, RunAgentInput } from "@ag-ui/client";
import { EMPTY, lastValueFrom } from "rxjs";
import type { Database } from "../src/db/client";
import { quoteMemoryContext } from "../src/memory/ingestion";
import {
  createMemoryStore,
  isMemoryEligibleForBot,
  sortMemoriesForPrompt,
} from "../src/memory/store";
import { PersonalMemoryMiddleware } from "../src/memory/tools";
import {
  MemoryNotFoundError,
  type MemoryRecord,
  MemoryRefusedError,
  parseMemoryInput,
  parseMemoryPatch,
} from "../src/memory/types";

function makeMemory(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  const now = new Date("2026-12-24T12:00:00.000Z");
  return {
    id: "mem_1",
    ownerUserId: "user_a",
    content: "Always run biome check before committing.",
    provenance: "You",
    enabled: true,
    reviewState: "confirmed",
    formedBy: "person",
    formedByAgentId: null,
    sourceId: null,
    externalId: null,
    importDigest: null,
    sourceApp: null,
    sourceRef: null,
    sourceLink: null,
    observedAt: null,
    scope: "user_global",
    kind: "procedural",
    pinned: true,
    supersededBy: null,
    isActive: true,
    deletedAt: null,
    intelligenceMemoryId: null,
    intelligenceDigest: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("MEM-1 shared standing rules & visibility", () => {
  test("enforces owner isolation, cross-Bot visibility of user_global, and blocks app-sourced user_global", () => {
    const sharedRule = makeMemory({
      id: "rule_1",
      ownerUserId: "user_a",
      formedBy: "bot",
      formedByAgentId: "bot_a",
      scope: "user_global",
      kind: "procedural",
      pinned: true,
      sourceRef: null,
      sourceId: null,
    });
    const privateNote = makeMemory({
      id: "priv_1",
      ownerUserId: "user_a",
      formedBy: "bot",
      formedByAgentId: "bot_a",
      scope: "bot_private",
      sourceRef: null,
    });
    const appSourcedCorrupt = makeMemory({
      id: "app_1",
      ownerUserId: "user_a",
      formedBy: "bot",
      formedByAgentId: "bot_a",
      scope: "user_global",
      sourceRef: "gmail/read_thread",
    });
    const superseded = makeMemory({
      id: "old_1",
      ownerUserId: "user_a",
      scope: "user_global",
      isActive: false,
      supersededBy: "rule_1",
    });

    // Cross-Bot visibility: Bot B sees user_global rule formed by Bot A
    expect(
      isMemoryEligibleForBot(sharedRule, {
        ownerUserId: "user_a",
        botId: "bot_b",
      }),
    ).toBe(true);

    // Owner isolation: user_b NEVER sees user_a's memory
    expect(
      isMemoryEligibleForBot(sharedRule, {
        ownerUserId: "user_b",
        botId: "bot_a",
      }),
    ).toBe(false);

    // Bot-private stays isolated to bot_a
    expect(
      isMemoryEligibleForBot(privateNote, {
        ownerUserId: "user_a",
        botId: "bot_a",
      }),
    ).toBe(true);
    expect(
      isMemoryEligibleForBot(privateNote, {
        ownerUserId: "user_a",
        botId: "bot_b",
      }),
    ).toBe(false);

    // App-sourced row with sourceRef NEVER leaks across Bots even if scope were user_global
    expect(
      isMemoryEligibleForBot(appSourcedCorrupt, {
        ownerUserId: "user_a",
        botId: "bot_b",
        heldServerIds: new Set(["gmail"]),
      }),
    ).toBe(false);
    // Still visible to owning bot_a only while it holds gmail
    expect(
      isMemoryEligibleForBot(appSourcedCorrupt, {
        ownerUserId: "user_a",
        botId: "bot_a",
        heldServerIds: new Set(["gmail"]),
      }),
    ).toBe(true);
    expect(
      isMemoryEligibleForBot(appSourcedCorrupt, {
        ownerUserId: "user_a",
        botId: "bot_a",
        heldServerIds: new Set(),
      }),
    ).toBe(false);

    // Superseded (isActive = false) rows are never visible
    expect(
      isMemoryEligibleForBot(superseded, {
        ownerUserId: "user_a",
        botId: "bot_a",
      }),
    ).toBe(false);
  });

  test("sorts pinned procedural standing rules first, then pinned, then newest updatedAt", () => {
    const oldestRule = makeMemory({
      id: "pinned_proc",
      kind: "procedural",
      pinned: true,
      updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    });
    const pinnedSemantic = makeMemory({
      id: "pinned_sem",
      kind: "semantic",
      pinned: true,
      updatedAt: new Date("2026-12-10T00:00:00.000Z"),
    });
    const newestRegular = makeMemory({
      id: "newest_reg",
      kind: "semantic",
      pinned: false,
      updatedAt: new Date("2026-12-24T12:00:00.000Z"),
    });
    const olderRegular = makeMemory({
      id: "older_reg",
      kind: "episodic",
      pinned: false,
      updatedAt: new Date("2026-12-20T00:00:00.000Z"),
    });

    const sorted = sortMemoriesForPrompt([
      olderRegular,
      newestRegular,
      pinnedSemantic,
      oldestRule,
    ]);
    expect(sorted.map((m) => m.id)).toEqual([
      "pinned_proc",
      "pinned_sem",
      "newest_reg",
      "older_reg",
    ]);
  });

  test("quoteMemoryContext separates Standing Rules (Pinned) from Shared Profile & Bot Context", () => {
    const rendered = quoteMemoryContext([
      makeMemory({
        id: "r1",
        content: "Never use 9-grid spinners.",
        kind: "procedural",
        pinned: true,
        scope: "user_global",
      }),
      makeMemory({
        id: "p1",
        content: "Timezone is Europe/Ljubljana.",
        kind: "semantic",
        pinned: false,
        scope: "user_global",
      }),
    ]);

    expect(rendered).toContain("### Standing Rules (Pinned)");
    expect(rendered).toContain("Never use 9-grid spinners.");
    expect(rendered).toContain("### Shared Profile & Bot Context");
    expect(rendered).toContain("Timezone is Europe/Ljubljana.");
    expect(rendered.indexOf("### Standing Rules (Pinned)")).toBeLessThan(
      rendered.indexOf("### Shared Profile & Bot Context"),
    );
  });

  test("PersonalMemoryMiddleware injects memory ONCE in messages and never duplicates into context", async () => {
    let forwarded: RunAgentInput | undefined;
    const nextAgent = {
      run: (input: RunAgentInput) => {
        forwarded = input;
        return EMPTY as unknown as ReturnType<AbstractAgent["run"]>;
      },
    } as unknown as AbstractAgent;

    const middleware = new PersonalMemoryMiddleware(
      "bot_1",
      async () => "### Standing Rules (Pinned)\n[rule]",
    );

    const input: RunAgentInput = {
      threadId: "t1",
      runId: "r1",
      state: {},
      messages: [{ id: "u1", role: "user", content: "Hello" }],
      tools: [],
      context: [
        { description: "Supabots personal memory", value: "stale duplicate" },
        { description: "Other context", value: "keep me" },
      ],
      forwardedProps: {},
    };

    await lastValueFrom(
      middleware.run(input, nextAgent) as ReturnType<typeof EMPTY.pipe>,
      {
        defaultValue: undefined as unknown as BaseEvent,
      },
    );

    expect(forwarded).toBeDefined();
    const memMessages = forwarded!.messages.filter(
      (m) => m.id === "openbot:personal-memory",
    );
    expect(memMessages.length).toBe(1);
    expect(memMessages[0]?.content).toContain("### Standing Rules (Pinned)");

    // Context must NOT contain duplicate memory blob, while preserving unrelated context
    expect(
      forwarded!.context.some(
        (c) =>
          c.description === "Supabots personal memory" ||
          c.description === "OpenBot personal memory",
      ),
    ).toBe(false);
    expect(forwarded!.context).toEqual([
      { description: "Other context", value: "keep me" },
    ]);
  });

  test("store refuses user_global on app-sourced memories and atomically supersedes on create", async () => {
    // 1. Validate schema parsing for scope, kind, pinned, supersedesId
    const parsedInput = parseMemoryInput({
      content: "Keep responses concise.",
      scope: "user_global",
      kind: "procedural",
      pinned: true,
      supersedesId: "mem_old",
    });
    expect(parsedInput.scope).toBe("user_global");
    expect(parsedInput.kind).toBe("procedural");
    expect(parsedInput.pinned).toBe(true);
    expect(parsedInput.supersedesId).toBe("mem_old");

    const parsedPatch = parseMemoryPatch({
      scope: "bot_private",
      pinned: false,
    });
    expect(parsedPatch).toEqual({ scope: "bot_private", pinned: false });

    // 2. Mock DB for store.formMemory & store.update app-source refusal + atomic supersede
    const insertedRows: Array<Record<string, unknown>> = [];
    const updatedSets: Array<Record<string, unknown>> = [];
    let selectQueue: unknown[][] = [];
    let updateReturnQueue: unknown[][] = [];

    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => selectQueue.shift() ?? [],
            orderBy: () => ({
              limit: async () => selectQueue.shift() ?? [],
            }),
          }),
        }),
      }),
      insert: () => ({
        values: (vals: Record<string, unknown>) => {
          insertedRows.push(vals);
          return {
            returning: async () => [
              makeMemory({
                id: String(vals.id),
                content: String(vals.content),
                scope: (vals.scope as MemoryRecord["scope"]) ?? "user_global",
                kind: (vals.kind as MemoryRecord["kind"]) ?? "semantic",
                pinned: Boolean(vals.pinned),
              }),
            ],
            onConflictDoNothing: () => ({
              returning: async () => [{ id: String(vals.id) }],
            }),
          };
        },
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          updatedSets.push(vals);
          return {
            where: () => ({
              returning: async () => updateReturnQueue.shift() ?? [],
            }),
          };
        },
      }),
    };

    const mockDb = {
      ...mockTx,
      transaction: async <T>(fn: (tx: typeof mockTx) => Promise<T>) =>
        fn(mockTx),
    } as unknown as Database;

    const store = createMemoryStore(mockDb);

    // formMemory refuses user_global when sourceRef is set
    await expect(
      store.formMemory("user_a", {
        agentId: "bot_1",
        content: "Private email snippet",
        sourceApp: "Gmail",
        sourceRef: "gmail/read_message",
        scope: "user_global",
        kind: "semantic",
        pinned: false,
      }),
    ).rejects.toThrow(MemoryRefusedError);

    // update refuses promoting an app-sourced row (sourceRef !== null) to user_global
    selectQueue = [
      [{ id: "mem_app", sourceRef: "gmail/read", sourceId: null }],
    ];
    await expect(
      store.update("user_a", "mem_app", { scope: "user_global" }),
    ).rejects.toThrow(MemoryRefusedError);

    // create with supersedesId atomically marks old row inactive + sets supersededBy
    updateReturnQueue = [[{ id: "mem_old" }]];
    const created = await store.create("user_a", {
      content: "Switched from Linear to Jira.",
      scope: "user_global",
      kind: "semantic",
      pinned: false,
      supersedesId: "mem_old",
    });
    expect(created.content).toBe("Switched from Linear to Jira.");
    expect(updatedSets.at(-1)?.isActive).toBe(false);
    expect(updatedSets.at(-1)?.supersededBy).toBe(created.id);

    // create with missing/other-owner supersedesId throws MemoryNotFoundError
    updateReturnQueue = [[]];
    await expect(
      store.create("user_a", {
        content: "Attempt hijack",
        supersedesId: "other_user_mem",
      }),
    ).rejects.toThrow(MemoryNotFoundError);
  });
});
