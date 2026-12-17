import { describe, expect, test } from "bun:test";
import * as g from "../../../app/src/lib/api/generated/index.zod";
import { MemoryNotFoundError } from "../../src/memory/types";
import {
  ADMIN,
  assertProblem,
  createExtensionHarness,
  expectSchema,
} from "./support/extension-harness";

/**
 * `/api/v2` Memory + Learning (server/src/v2/memory.ts).
 *
 * Memory delegates to the v1 `/api/memory` routes (fake store injected through `coworker.memory`,
 * createApp index 34). Learning answers disabled/empty responses and never touches the v1 learning
 * dependencies (createApp index 33, `coworker.personalLearning`), so the CopilotKit CLI is never run.
 */

const T0 = new Date("2026-01-01T00:00:00.000Z");

function memoryRecord(id: string, content: string) {
  return {
    id,
    ownerUserId: ADMIN.id,
    content,
    provenance: "You",
    enabled: true,
    sourceId: null,
    externalId: null,
    importDigest: null,
    reviewState: "confirmed" as const,
    formedBy: "person" as const,
    formedByAgentId: null,
    sourceApp: null,
    sourceRef: null,
    sourceLink: null,
    observedAt: null,
    deletedAt: null,
    intelligenceMemoryId: null,
    intelligenceDigest: null,
    createdAt: T0,
    updatedAt: T0,
  };
}

function sourceRecord(id: string) {
  return {
    id,
    ownerUserId: ADMIN.id,
    agentId: "bot-1",
    toolRef: "notion/search",
    title: "Notion notes",
    args: {},
    enabled: true,
    syncStatus: "succeeded",
    syncError: null,
    lastSyncAt: T0,
    nextSyncAt: T0,
    createdAt: T0,
    updatedAt: T0,
  };
}

function memoryCoworker() {
  const memories = new Map<string, ReturnType<typeof memoryRecord>>([
    ["mem-1", memoryRecord("mem-1", "Prefers short answers")],
  ]);
  const sources = new Map<string, ReturnType<typeof sourceRecord>>([
    ["src-1", sourceRecord("src-1")],
  ]);
  const notFound = () => new MemoryNotFoundError();
  const store = {
    list: async () => [...memories.values()],
    create: async (_owner: string, input: { content: string }) => {
      const created = memoryRecord("mem-2", input.content);
      memories.set(created.id, created);
      return created;
    },
    update: async (
      _owner: string,
      id: string,
      patch: Record<string, unknown>,
    ) => {
      const existing = memories.get(id);
      if (!existing) throw notFound();
      const updated = { ...existing, ...patch };
      memories.set(id, updated);
      return updated;
    },
    remove: async (_owner: string, id: string) => {
      memories.delete(id);
    },
    sources: async () => [...sources.values()],
    setSourceEnabled: async (_owner: string, id: string, enabled: boolean) => {
      const existing = sources.get(id);
      if (!existing) throw notFound();
      const updated = { ...existing, enabled };
      sources.set(id, updated);
      return updated;
    },
    removeSource: async (_owner: string, id: string) => {
      sources.delete(id);
    },
  };
  const createdInputs: unknown[] = [];
  const ingestion = {
    availableSources: async () => [
      {
        ref: "notion/search",
        title: "Notion: search",
        description: "Search pages",
        inputSchema: { type: "object" },
      },
    ],
    createSource: async (_owner: string, input: unknown) => {
      createdInputs.push(input);
      const created = sourceRecord("src-2");
      sources.set(created.id, created);
      return { imported: 3, source: created };
    },
    sync: async (_owner: string, id: string) => ({
      imported: 1,
      source: sources.get(id) ?? sourceRecord(id),
    }),
  };
  return {
    coworker: { memory: { store, ingestion } },
    memories,
    createdInputs,
  };
}

/** Any property read returns a callable spy that records every call. */
function spyDependency(calls: string[], path = "learning"): unknown {
  const fn = (...args: unknown[]) => {
    calls.push(path);
    return spyDependency(calls, `${path}()`) as unknown as typeof args;
  };
  return new Proxy(fn, {
    get: (_target, key) =>
      key === "then"
        ? undefined
        : spyDependency(calls, `${path}.${String(key)}`),
    apply: (_target, _this, args) => fn(...args),
  });
}

describe("API v2 Memory", () => {
  test("lists, creates, updates and deletes a person's memories", async () => {
    const { coworker, memories } = memoryCoworker();
    const { call } = createExtensionHarness({ args: { 34: coworker } });

    const list = await expectSchema<{ memories: { formedByBotId: unknown }[] }>(
      await call("GET", "/people/me/memories"),
      g.ListMemoriesResponse,
    );
    expect(list.memories).toHaveLength(1);
    expect(list.memories[0]?.formedByBotId).toBeNull();

    const created = await expectSchema<{ id: string; content: string }>(
      await call("POST", "/people/me/memories", { content: "Lives in Lisbon" }),
      g.CreateMemoryResponse,
      201,
    );
    expect(created.content).toBe("Lives in Lisbon");

    const updated = await expectSchema<{ enabled: boolean }>(
      await call("PATCH", "/people/me/memories/mem-1", { enabled: false }),
      g.UpdateMemoryResponse,
    );
    expect(updated.enabled).toBe(false);

    const removed = await call("DELETE", `/people/${ADMIN.id}/memories/mem-1`);
    expect(removed.status).toBe(204);
    expect(memories.has("mem-1")).toBe(false);
  });

  test("a missing memory is a 404 problem", async () => {
    const { coworker } = memoryCoworker();
    const { call } = createExtensionHarness({ args: { 34: coworker } });
    await assertProblem(
      await call("PATCH", "/people/me/memories/nope", { enabled: false }),
      404,
    );
  });

  test("memory sources map agentId <-> botId and validate", async () => {
    const { coworker, createdInputs } = memoryCoworker();
    const { call } = createExtensionHarness({ args: { 34: coworker } });

    const list = await expectSchema<{ sources: { botId: string }[] }>(
      await call("GET", "/people/me/memory-sources"),
      g.ListMemorySourcesResponse,
    );
    expect(list.sources[0]?.botId).toBe("bot-1");

    const created = await expectSchema<{ imported: number }>(
      await call("POST", "/people/me/memory-sources", {
        botId: "bot-1",
        toolRef: "notion/search",
        title: "Notion notes",
      }),
      g.CreateMemorySourceResponse,
      201,
    );
    expect(created.imported).toBe(3);
    expect(createdInputs[0]).toMatchObject({ agentId: "bot-1" });
    expect(createdInputs[0]).not.toHaveProperty("botId");

    await expectSchema(
      await call("PATCH", "/people/me/memory-sources/src-1", {
        enabled: false,
      }),
      g.UpdateMemorySourceResponse,
    );
    await expectSchema(
      await call("POST", "/people/me/memory-sources/src-1/sync"),
      g.SyncMemorySourceResponse,
    );
    expect(
      (await call("DELETE", "/people/me/memory-sources/src-1")).status,
    ).toBe(204);
    await expectSchema(
      await call("GET", "/bots/bot-1/memory-source-tools"),
      g.ListMemorySourceToolsResponse,
    );
  });

  test("another person's memory is refused", async () => {
    const { coworker } = memoryCoworker();
    const { call } = createExtensionHarness({ args: { 34: coworker } });
    await assertProblem(
      await call("GET", "/people/someone-else/memories"),
      403,
      "forbidden_person_scope",
    );
  });

  test("without a memory store, reads are empty pages and writes are refused cleanly", async () => {
    const { call } = createExtensionHarness();
    await expectSchema(
      await call("GET", "/people/me/memories"),
      g.ListMemoriesResponse,
    );
    await expectSchema(
      await call("GET", "/people/me/memory-sources"),
      g.ListMemorySourcesResponse,
    );
    await expectSchema(
      await call("GET", "/bots/bot-1/memory-source-tools"),
      g.ListMemorySourceToolsResponse,
    );
    await assertProblem(
      await call("POST", "/people/me/memories", { content: "x" }),
      501,
      "memory_unavailable",
    );
  });
});

describe("API v2 Learning (disabled on embedded threads)", () => {
  const reads: [string, Parameters<typeof expectSchema>[1]][] = [
    ["/settings/learning", g.GetLearningSettingsResponse],
    ["/settings/learning/overview", g.GetLearningOverviewResponse],
    ["/settings/learning/skills", g.ListPublishedSkillsResponse],
    ["/settings/learning/proposals", g.ListLearningProposalsResponse],
    ["/settings/learning/runs", g.ListOrganizationLearningRunsResponse],
    ["/personal-learning-proposals", g.ListPersonalLearningProposalsResponse],
    ["/bots/bot-1/learning-status", g.GetBotLearningStatusResponse],
    ["/skill-sharing-requests", g.ListSkillSharingRequestsResponse],
    ["/people/me/learning-settings", g.GetPersonLearningSettingsResponse],
    ["/people/me/learning-review", g.GetPersonLearningReviewResponse],
    ["/people/me/learning-proposals", g.ListPersonLearningProposalsResponse],
    ["/people/me/recording-titles", g.GetRecordingTitlesResponse],
  ];

  test("every learning read answers a schema-valid disabled/empty body", async () => {
    const { call } = createExtensionHarness();
    for (const [path, schema] of reads) {
      await expectSchema(await call("GET", path), schema);
    }
    const settings = (await (
      await call("GET", "/settings/learning")
    ).json()) as { settings: { enabled: boolean } };
    expect(settings.settings.enabled).toBe(false);
  });

  test("learning writes are refused with learning_unavailable", async () => {
    const { call } = createExtensionHarness();
    const writes: [string, string][] = [
      ["PATCH", "/settings/learning"],
      ["POST", "/settings/learning/create-container"],
      ["POST", "/settings/learning/runs"],
      ["POST", "/settings/learning/proposals/p-1/approve"],
      ["POST", "/settings/learning/proposals/p-1/reject"],
      ["POST", "/skill-sharing-requests/r-1/approve"],
      ["POST", "/skill-sharing-requests/r-1/decline"],
      ["PATCH", "/people/me/learning-settings"],
      ["POST", "/people/me/learning-runs"],
      ["POST", "/people/me/learning-proposals/p-1/approve"],
      ["POST", "/people/me/learning-proposals/p-1/reject"],
      ["PATCH", "/people/me/learned-skills/sample-skill"],
      ["POST", "/people/me/learned-skills/sample-skill/share"],
    ];
    for (const [method, path] of writes) {
      await assertProblem(
        await call(method, path, {}),
        501,
        "learning_unavailable",
      );
    }
  });

  test("single learning items are 404 problems, never raw 404s", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(
      await call("GET", "/settings/learning/skills/sample-skill"),
      404,
      "learning_skill_not_found",
    );
    await assertProblem(
      await call("GET", "/settings/learning/proposals/p-1"),
      404,
      "learning_proposal_not_found",
    );
    await assertProblem(
      await call("GET", "/people/me/learning-insights/i-1/evidence"),
      404,
      "learning_insight_not_found",
    );
  });

  test("org-level learning is admin-only; a person's learning is theirs or an admin's", async () => {
    const { call } = createExtensionHarness({ as: "member" });
    await assertProblem(
      await call("GET", "/settings/learning"),
      403,
      "admin_only",
    );
    await assertProblem(
      await call("GET", "/skill-sharing-requests"),
      403,
      "admin_only",
    );
    await assertProblem(
      await call("POST", "/settings/learning/runs", {}),
      403,
      "admin_only",
    );
    await assertProblem(
      await call("GET", "/people/someone-else/learning-settings"),
      403,
      "forbidden_person_scope",
    );
    await expectSchema(
      await call("GET", "/people/me/learning-settings"),
      g.GetPersonLearningSettingsResponse,
    );

    const admin = createExtensionHarness();
    await expectSchema(
      await admin.call("GET", "/people/someone-else/learning-review"),
      g.GetPersonLearningReviewResponse,
    );
  });

  test("no learning dependency (container / CopilotKit CLI) is ever invoked", async () => {
    const calls: string[] = [];
    const { call } = createExtensionHarness({
      args: {
        33: spyDependency(calls, "learning"),
        34: { personalLearning: spyDependency(calls, "personalLearning") },
      },
    });
    const before = calls.length;
    for (const [path] of reads) await call("GET", path);
    await call("POST", "/settings/learning/create-container", {});
    await call("POST", "/settings/learning/runs", {});
    await call("PATCH", "/settings/learning", { enabled: true });
    await call("POST", "/people/me/learning-runs", {});
    expect(calls.slice(before)).toEqual([]);
  });
});
