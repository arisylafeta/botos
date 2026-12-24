import { describe, expect, test } from "bun:test";
import type { ActionCard } from "@openbot/shared/action-card";
import { Hono } from "hono";
import {
  type ActionCardEvent,
  ActionCardNotFoundError,
  ActionCardValidationError,
  createActionCardEmitters,
  createActionCardEventHub,
  createActionCardRoutes,
  createActionCardTools,
  createInMemoryActionCardStore,
} from "../src/action-cards";
import type { AppVariables } from "../src/auth/guards";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "../src/chat/types";

function buildTestApp(options: {
  store: ReturnType<typeof createInMemoryActionCardStore>;
  events: ReturnType<typeof createActionCardEventHub>;
  onResolve?: Parameters<typeof createActionCardRoutes>[0]["onResolve"];
  dispatchSteer?: Parameters<typeof createActionCardRoutes>[0]["dispatchSteer"];
}) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/action-cards",
    createActionCardRoutes({
      requireUser: async (c, next) => {
        const userId = c.req.header("x-test-user");
        if (!userId) {
          return c.json({ error: "Unauthorized" }, 401);
        }
        c.set("actor", { id: userId, role: "user" });
        await next();
      },
      store: options.store,
      events: options.events,
      keepaliveMs: 60_000,
      ...(options.onResolve ? { onResolve: options.onResolve } : {}),
      ...(options.dispatchSteer
        ? { dispatchSteer: options.dispatchSteer }
        : {}),
    }),
  );
  return app;
}

const baseProposal = {
  ref: "PR-412",
  topic: "OAuth Fix",
  stage: { step: 2, total: 5, label: "Verify" },
  status: "needs_you" as const,
  stopReason: "decision" as const,
  kind: "draft" as const,
  headline: "Ship OAuth callback fix to staging",
  summary: "14/14 integration tests pass with state nonce checks.",
  recommendation: "Approve staging deploy.",
  rows: [{ key: "Diff", lead: "+42 / -9", tone: "good" as const }],
  ctaLabel: "Slide to ship",
};

describe("action-cards store", () => {
  test("enforces strict owner isolation on read, list, update, and resolve", async () => {
    const store = createInMemoryActionCardStore();
    const { card } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
    });

    expect(await store.getForOwner("user_a", card.id)).not.toBeNull();
    expect(await store.getForOwner("user_b", card.id)).toBeNull();

    const listB = await store.listForOwner("user_b");
    expect(listB.cards).toEqual([]);
    expect(listB.summary).toEqual({
      needsYou: 0,
      ready: 0,
      failed: 0,
      working: 0,
      doneToday: 0,
    });

    await expect(
      store.updateCard("user_b", { cardId: card.id, headline: "Hijacked" }),
    ).rejects.toThrow(ActionCardNotFoundError);

    await expect(
      store.resolveCard("user_b", card.id, { outcome: "approved" }),
    ).rejects.toThrow(ActionCardNotFoundError);
  });

  test("idempotently upserts by (ownerUserId, sourceKind, sourceRef)", async () => {
    const store = createInMemoryActionCardStore();

    const first = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_123",
      headline: "Initial headline",
    });
    expect(first.created).toBe(true);

    const second = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_123",
      headline: "Updated headline",
    });
    expect(second.created).toBe(false);
    expect(second.card.id).toBe(first.card.id);
    expect(second.card.headline).toBe("Updated headline");

    // Same sourceRef for a different owner creates a distinct isolated card.
    const otherOwner = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_b",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_123",
    });
    expect(otherOwner.created).toBe(true);
    expect(otherOwner.card.id).not.toBe(first.card.id);
  });

  test("computes AwaySummaryCounts accurately and filters list results", async () => {
    let clock = new Date("2026-12-24T10:00:00.000Z");
    const store = createInMemoryActionCardStore({ now: () => clock });

    await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      status: "needs_you",
      stopReason: "decision",
    });
    await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_2",
      sourceKind: "routine",
      status: "ready",
      stopReason: "review",
    });
    await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_2",
      sourceKind: "failed_run",
      status: "failed",
      stopReason: "failed",
      kind: "error",
    });
    await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      status: "working",
      stopReason: "stalled",
    });
    const toResolveToday = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
    });
    await store.resolveCard("user_a", toResolveToday.card.id, {
      outcome: "approved",
    });

    // Card resolved yesterday should NOT count in doneToday.
    clock = new Date("2026-12-23T18:00:00.000Z");
    const yesterday = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
    });
    await store.resolveCard("user_a", yesterday.card.id, {
      outcome: "rejected",
    });

    clock = new Date("2026-12-24T12:00:00.000Z");
    const active = await store.listForOwner("user_a");
    expect(active.cards.length).toBe(4);
    expect(active.summary).toEqual({
      needsYou: 1,
      ready: 1,
      failed: 1,
      working: 1,
      doneToday: 1,
    });

    const withDone = await store.listForOwner("user_a", {
      includeResolved: true,
    });
    expect(withDone.cards.length).toBe(6);

    const bot2Only = await store.listForOwner("user_a", { botId: "bot_2" });
    expect(bot2Only.cards.length).toBe(2);
    expect(bot2Only.summary.needsYou).toBe(1);
  });

  test("resolves approved/rejected and cleanly reopens on undo", async () => {
    const store = createInMemoryActionCardStore();
    const { card } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "routine",
      status: "ready",
      stopReason: "review",
      ctaLabel: "Slide to clear",
    });

    const approved = await store.resolveCard("user_a", card.id, {
      outcome: "approved",
      choiceId: "opt_1",
    });
    expect(approved.status).toBe("done");
    expect(approved.stopReason).toBe("done");
    expect(approved.resolution).toEqual({
      outcome: "approved",
      verb: "Clear",
      choiceId: "opt_1",
    });
    expect(approved.resolvedAt).not.toBeNull();

    const reopened = await store.resolveCard("user_a", card.id, {
      outcome: "undo",
    });
    expect(reopened.status).toBe("ready");
    expect(reopened.stopReason).toBe("review");
    expect(reopened.resolution).toBeNull();
    expect(reopened.resolvedAt).toBeNull();
  });

  test("auto-generates sequential ref when omitted and preserves icons", async () => {
    const store = createInMemoryActionCardStore();
    const { ref: _omit, ...withoutRef } = baseProposal;

    const first = await store.upsertCard({
      ...withoutRef,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      icons: ["code", "pr"],
    });
    expect(first.card.ref).toBe("ACT-001");
    expect(first.card.icons).toEqual(["code", "pr"]);

    const second = await store.upsertCard({
      ...withoutRef,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "routine",
    });
    expect(second.card.ref).toBe("RTN-002");
  });

  test("rejects out-of-bounds payloads via Zod validation", async () => {
    const store = createInMemoryActionCardStore();
    await expect(
      store.upsertCard({
        ...baseProposal,
        ownerUserId: "user_a",
        botId: "bot_1",
        sourceKind: "tool",
        headline: "x".repeat(121),
      }),
    ).rejects.toThrow(ActionCardValidationError);
  });
});

describe("action-cards REST + SSE routes", () => {
  test("requires auth and CSRF header on mutating routes", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const app = buildTestApp({ store, events });

    const unauth = await app.request("/api/action-cards");
    expect(unauth.status).toBe(401);

    const { card } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
    });

    const noCsrf = await app.request(`/api/action-cards/${card.id}/resolve`, {
      method: "POST",
      headers: {
        "x-test-user": "user_a",
        "content-type": "application/json",
      },
      body: JSON.stringify({ outcome: "approved" }),
    });
    expect(noCsrf.status).toBe(403);

    const otherOwner = await app.request(
      `/api/action-cards/${card.id}/resolve`,
      {
        method: "POST",
        headers: {
          "x-test-user": "user_b",
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
          "content-type": "application/json",
        },
        body: JSON.stringify({ outcome: "approved" }),
      },
    );
    expect(otherOwner.status).toBe(404);
  });

  test("resolves card, calls onResolve hook, and emits card.resolved over owner SSE", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const delegated: Array<{ cardId: string; outcome: string }> = [];
    const app = buildTestApp({
      store,
      events,
      onResolve: ({ card, resolution }) => {
        delegated.push({ cardId: card.id, outcome: resolution.outcome });
      },
    });

    const { card } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_42",
    });

    const seenA: ActionCardEvent[] = [];
    const seenB: ActionCardEvent[] = [];
    const unsubA = events.subscribe("user_a", (e) => seenA.push(e));
    const unsubB = events.subscribe("user_b", (e) => seenB.push(e));

    const res = await app.request(`/api/action-cards/${card.id}/resolve`, {
      method: "POST",
      headers: {
        "x-test-user": "user_a",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
        "content-type": "application/json",
      },
      body: JSON.stringify({ outcome: "approved" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { card: ActionCard };
    expect(body.card.status).toBe("done");
    expect(delegated).toEqual([{ cardId: card.id, outcome: "approved" }]);
    expect(seenA.map((e) => e.type)).toEqual(["card.resolved"]);
    expect(seenB).toEqual([]);

    unsubA();
    unsubB();
  });

  test("streams SSE events for owner and cleans up on abort", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const app = buildTestApp({
      store,
      events,
      dispatchSteer: async ({ emitDelta }) => {
        emitDelta("Trimming ");
        emitDelta("the draft.");
        return { text: "Trimming the draft." };
      },
    });

    const { card } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
    });

    const abortController = new AbortController();
    const sseRes = await app.request("/api/action-cards/stream", {
      headers: { "x-test-user": "user_a" },
      signal: abortController.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    expect(events.subscriberCount("user_a")).toBe(1);

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    // First frame: card.connected
    const firstChunk = await reader.read();
    const firstText = decoder.decode(firstChunk.value);
    expect(firstText).toContain("event: card.connected");

    // Trigger steer (non-blocking 202)
    const steerRes = await app.request(`/api/action-cards/${card.id}/steer`, {
      method: "POST",
      headers: {
        "x-test-user": "user_a",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
        "content-type": "application/json",
      },
      body: JSON.stringify({ prompt: "Make it shorter" }),
    });
    expect(steerRes.status).toBe(202);

    // Read steer lifecycle events from the SSE stream
    let collected = "";
    for (
      let i = 0;
      i < 6 && !collected.includes("event: card.steer.done");
      i++
    ) {
      const next = await reader.read();
      if (next.done) break;
      collected += decoder.decode(next.value);
    }
    expect(collected).toContain("event: card.steer.start");
    expect(collected).toContain("event: card.steer.delta");
    expect(collected).toContain("event: card.steer.done");

    abortController.abort();
    await reader.cancel();
    expect(events.subscriberCount("user_a")).toBe(0);
  });

  test("returns 429 when owner exceeds SSE subscriber limit", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub(1);
    const app = buildTestApp({ store, events });

    const unsub = events.subscribe("user_a", () => {});
    const res = await app.request("/api/action-cards/stream", {
      headers: { "x-test-user": "user_a" },
    });
    expect(res.status).toBe(429);
    unsub();
  });
});

describe("action-cards Pi tools", () => {
  test("propose_action_card and update_action_card validate, persist, and publish events", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const published: ActionCardEvent[] = [];
    events.subscribe("user_a", (e) => published.push(e));

    const tools = createActionCardTools({
      store,
      events,
      ownerUserId: "user_a",
      botId: "bot_1",
      channelId: "chan_1",
    });
    const propose = tools.find(
      (t) => t.definition.name === "propose_action_card",
    )!;
    const update = tools.find(
      (t) => t.definition.name === "update_action_card",
    )!;

    // Invalid stage fails cleanly without throwing
    const bad = (await propose.execute(
      {
        ...baseProposal,
        stage: { step: 5, total: 3, label: "Broken" },
      },
      { signal: new AbortController().signal, toolCallId: "tc_1" },
    )) as { ok: boolean; error?: string };
    expect(bad.ok).toBe(false);

    // Valid propose creates card
    const created = (await propose.execute(
      { ...baseProposal, sourceRef: "pr-412" },
      { signal: new AbortController().signal, toolCallId: "tc_2" },
    )) as { ok: boolean; created: boolean; card: ActionCard };
    expect(created.ok).toBe(true);
    expect(created.created).toBe(true);

    // Valid update mutates in place
    const updated = (await update.execute(
      {
        cardId: created.card.id,
        status: "ready",
        stopReason: "review",
        verification: { passed: true, summary: "All checks green" },
      },
      { signal: new AbortController().signal, toolCallId: "tc_3" },
    )) as { ok: boolean; card: ActionCard };
    expect(updated.ok).toBe(true);
    expect(updated.card.status).toBe("ready");
    expect(updated.card.verification?.passed).toBe(true);

    expect(published.map((e) => e.type)).toEqual([
      "card.created",
      "card.updated",
    ]);
  });
});

describe("action-cards auto-emitters", () => {
  test("emits sanitized failed-run, approval-pending, and routine-completed cards", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const published: ActionCardEvent[] = [];
    events.subscribe("user_a", (e) => published.push(e));

    const emitters = createActionCardEmitters({ store, events });

    emitters.emitFailedRun({
      ownerUserId: "user_a",
      botId: "bot_1",
      channelId: "chan_1",
      runId: "run_99",
      rawError:
        "429 rate limit exceeded using Bearer sk-proj-supersecretkey1234567890",
      botName: "Devin",
    });

    emitters.emitApprovalPending({
      ownerUserId: "user_a",
      botId: "bot_1",
      channelId: "chan_1",
      approvalId: "apr_88",
      actionPhrase: "merge pull request #412",
      botName: "Devin",
    });

    emitters.emitRoutineCompleted({
      ownerUserId: "user_a",
      botId: "bot_2",
      channelId: "chan_2",
      routineId: "rtn_1",
      routineRunId: "rrun_77",
      routineName: "Morning X Research",
      instruction: "Summarize top 3 AI infra threads",
      replyText: "Found 3 notable threads on KV cache quantization and MCP.",
    });

    // Allow microtasks to settle
    await Bun.sleep(20);

    const { cards, summary } = await store.listForOwner("user_a");
    expect(cards.length).toBe(3);
    expect(summary).toEqual({
      needsYou: 1,
      ready: 1,
      failed: 1,
      working: 0,
      doneToday: 0,
    });

    const failedCard = cards.find((c) => c.sourceKind === "failed_run")!;
    expect(failedCard.status).toBe("failed");
    expect(failedCard.stopReason).toBe("failed");
    expect(failedCard.kind).toBe("error");
    expect(failedCard.ctaLabel).toBe("Slide to retry");
    expect(failedCard.preview?.type).toBe("error");
    if (failedCard.preview?.type === "error") {
      expect(failedCard.preview.trace).not.toContain("sk-proj-supersecretkey");
      expect(failedCard.preview.trace).toContain("[REDACTED]");
    }

    const approvalCard = cards.find((c) => c.sourceKind === "approval")!;
    expect(approvalCard.status).toBe("needs_you");
    expect(approvalCard.stopReason).toBe("decision");
    expect(approvalCard.safetyFloor).toBeTruthy();

    const routineCard = cards.find((c) => c.sourceKind === "routine")!;
    expect(routineCard.status).toBe("ready");
    expect(routineCard.stopReason).toBe("review");
    expect(routineCard.summary).toContain("KV cache quantization");

    expect(published.length).toBe(3);
  });

  test("never throws when underlying store fails (fire-and-forget safety)", async () => {
    const errors: string[] = [];
    const brokenStore = {
      ...createInMemoryActionCardStore(),
      async upsertCard() {
        throw new Error("DB connection lost");
      },
    };
    const emitters = createActionCardEmitters({
      store: brokenStore,
      events: createActionCardEventHub(),
      logError: (event) => errors.push(event.error),
    });

    expect(() =>
      emitters.emitFailedRun({
        ownerUserId: "user_a",
        botId: "bot_1",
        runId: "run_1",
        rawError: "timeout",
      }),
    ).not.toThrow();

    await Bun.sleep(20);
    expect(errors).toEqual(["DB connection lost"]);
  });
});
