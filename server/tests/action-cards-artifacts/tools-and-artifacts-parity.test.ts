import { describe, expect, test } from "bun:test";
import type { ActionCard } from "@openbot/shared/action-card";
import { Hono } from "hono";
import {
  ACTION_CARD_TOOL_SPECS,
  createActionCardEventHub,
  createActionCardTools,
  MAX_ACTION_CARD_SUBSCRIBERS,
} from "../../src/action-cards";
import {
  ARTIFACT_TOOL_SPECS,
  ArtifactSubscriberLimitError,
  applyExactOnceEdits,
  artifactStateTool,
  createArtifactCollectionsStore,
  createArtifactEventHub,
  createArtifactStateStore,
  createArtifactStore,
  createArtifactTools,
  createArtifactVersionsStore,
  extractSchemaScalarFields,
  MAX_ARTIFACT_SUBSCRIBERS,
  mergeStateSafe,
} from "../../src/artifacts";
import type { AppVariables } from "../../src/auth/guards";
import {
  createSandboxedStore,
  SandboxedNotFoundError,
  SandboxedPublicationRefusedError,
} from "../../src/components/sandboxed";
import { createSandboxedRoutes } from "../../src/components/sandboxed-routes";
import { createInMemoryActionCardStore } from "../helpers/in-memory-action-cards";

describe("canonical defineTool() specs & KeyedEventHub adoption", () => {
  test("ACTION_CARD_TOOL_SPECS are frozen deferred strict defineTool() specs with compat HeadlessTool parity", async () => {
    expect(ACTION_CARD_TOOL_SPECS.map((s) => s.name)).toEqual([
      "propose_action_card",
      "update_action_card",
      "list_action_cards",
      "delete_action_card",
    ]);
    for (const spec of ACTION_CARD_TOOL_SPECS) {
      expect(Object.isFrozen(spec)).toBe(true);
      expect(spec.deferred).toBe(true);
      expect(spec.input.def.catchall?._zod.def.type).toBe("never");
    }

    const store = createInMemoryActionCardStore();
    const tools = createActionCardTools({
      store,
      ownerUserId: "user_1",
      botId: "bot_1",
    });
    const propose = tools.find(
      (t) => t.definition.name === "propose_action_card",
    )!;
    const res = (await propose.execute({
      kind: "briefing",
      headline: "Tool bridge works",
    })) as { ok: boolean; card?: ActionCard };
    expect(res.ok).toBe(true);
    expect(res.card?.headline).toBe("Tool bridge works");

    // Strict schema rejects unknown fields cleanly.
    const bad = (await propose.execute({
      kind: "briefing",
      headline: "Strict check",
      unknownProp: 123,
    })) as { ok: boolean; error?: string };
    expect(bad.ok).toBe(false);
  });

  test("ActionCardEventHub enforces 32-subscriber cap and isolates throwing listeners via KeyedEventHub", () => {
    const hub = createActionCardEventHub();
    const unsubs: Array<() => void> = [];
    for (let i = 0; i < MAX_ACTION_CARD_SUBSCRIBERS; i += 1) {
      unsubs.push(
        hub.subscribe("owner_1", () => {
          if (i === 0) throw new Error("boom");
        }),
      );
    }
    expect(hub.subscriberCount("owner_1")).toBe(MAX_ACTION_CARD_SUBSCRIBERS);
    expect(() => hub.subscribe("owner_1", () => {})).toThrow(/maximum of 32/);

    expect(() =>
      hub.publish("owner_1", { type: "card.deleted", cardId: "c1" }),
    ).not.toThrow();

    for (const u of unsubs) u();
    expect(hub.subscriberCount("owner_1")).toBe(0);
  });
});

describe("artifact store split, defineTool() parity, KeyedEventHub, and sandboxed retirement", () => {
  test("artifact store facade composes versions, state, and collections sub-stores with full method parity", () => {
    const fakeDb = {} as Parameters<typeof createArtifactStore>[0];
    const versions = createArtifactVersionsStore(fakeDb);
    const state = createArtifactStateStore(fakeDb);
    const collections = createArtifactCollectionsStore(fakeDb);
    const combined = createArtifactStore(fakeDb);

    for (const key of [
      ...Object.keys(versions),
      ...Object.keys(state),
      ...Object.keys(collections),
    ]) {
      expect(typeof combined[key as keyof typeof combined]).toBe("function");
    }

    expect(
      applyExactOnceEdits("const a = 1;", [{ old: "a = 1", new: "a = 2" }]),
    ).toBe("const a = 2;");
    expect(mergeStateSafe({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 });
    expect(
      extractSchemaScalarFields({
        properties: { status: { type: "string" }, amount: { type: "number" } },
      }).get("amount"),
    ).toBe("number");
  });

  test("ARTIFACT_TOOL_SPECS are frozen deferred strict defineTool() specs and reject __proto__ both directly and via compat wrapper", async () => {
    expect(ARTIFACT_TOOL_SPECS.map((s) => s.name)).toEqual([
      "artifact_create",
      "artifact_edit",
      "artifact_read",
      "artifact_state",
      "artifact_db",
      "artifact_errors",
    ]);
    for (const spec of ARTIFACT_TOOL_SPECS) {
      expect(Object.isFrozen(spec)).toBe(true);
      expect(spec.deferred).toBe(true);
      expect(spec.input.def.catchall?._zod.def.type).toBe("never");
    }

    // Direct schema parse MUST reject top-level and nested __proto__ keys without needing rawArgs!
    const polluted = JSON.parse(
      '{"artifactId":"art_1","action":"patch","patch":{"__proto__":{"polluted":true},"ok":1}}',
    );
    const directParse = artifactStateTool.input.safeParse(polluted);
    expect(directParse.success).toBe(false);

    let storeCalled = false;
    const fakeStore = {
      patchState: async (
        _scope: unknown,
        _id: string,
        input: { patch: unknown },
      ) => {
        storeCalled = true;
        mergeStateSafe({}, input.patch, "patch");
        return { state: {}, revision: 1, batchId: null, deduplicated: false };
      },
    } as unknown as Parameters<typeof createArtifactTools>[0]["store"];

    const tools = createArtifactTools({
      store: fakeStore,
      scope: { organizationId: "org_1", actorUserId: "user_1" },
    });
    const stateTool = tools.find(
      (t) => t.definition.name === "artifact_state",
    )!;
    const res = (await stateTool.execute(polluted, {
      signal: new AbortController().signal,
    })) as { ok: boolean; error?: string };
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Forbidden key "__proto__"/);
    expect(storeCalled).toBe(false);
  });

  test("ArtifactEventHub enforces 32-subscriber cap and isolates throwing listeners via KeyedEventHub", () => {
    const hub = createArtifactEventHub();
    const unsubs: Array<() => void> = [];
    for (let i = 0; i < MAX_ARTIFACT_SUBSCRIBERS; i += 1) {
      unsubs.push(
        hub.subscribe("art_1", () => {
          if (i === 0) throw new Error("listener boom");
        }),
      );
    }
    expect(() => hub.subscribe("art_1", () => {})).toThrow(
      ArtifactSubscriberLimitError,
    );
    expect(() =>
      hub.publish("art_1", { type: "artifact.deleted", artifactId: "art_1" }),
    ).not.toThrow();
    for (const u of unsubs) u();
    expect(hub.subscriberCount("art_1")).toBe(0);
  });

  test("retired legacy sandboxed components store performs zero DB queries and routes answer 410 Gone", async () => {
    const store = createSandboxedStore();
    expect(await store.list()).toEqual([]);
    expect(await store.published()).toEqual([]);
    await expect(store.save({})).rejects.toThrow(
      SandboxedPublicationRefusedError,
    );
    await expect(store.remove("custom_x", "admin")).rejects.toThrow(
      SandboxedNotFoundError,
    );

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/sandboxed",
      createSandboxedRoutes(store, async (c, next) => {
        c.set("actor", { id: "u1", email: "a@b.test", role: "admin" });
        await next();
      }),
    );
    const res = await app.request("/api/sandboxed/published");
    expect(res.status).toBe(410);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("/api/artifacts");
  });
});
