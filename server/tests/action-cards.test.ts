import { describe, expect, test } from "bun:test";
import {
  type ActionCard,
  ActionCardAnswersSchema,
  resolveCardArchetype,
} from "@openbot/shared/action-card";
import { Hono } from "hono";
import {
  ACTION_CARD_PROMPT_GUIDANCE,
  ActionCardConflictError,
  type ActionCardEvent,
  ActionCardNotFoundError,
  ActionCardValidationError,
  type ApprovalBridge,
  createActionCardEmitters,
  createActionCardEventHub,
  createActionCardRoutes,
  createActionCardTools,
  createActionCardWiring,
  createChannelPresenceTracker,
  createInMemoryActionCardStore,
  truncateUtf16,
} from "../src/action-cards";
import {
  ApprovalAlreadyAnsweredError,
  type ApprovalRecord,
  ApprovalRefusedError,
} from "../src/approvals/types";
import { PERSON_INITIATOR } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "../src/chat/types";
import { buildActionCardPushPayload } from "../src/delivery/web-push";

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
        c.set("actor", {
          id: userId,
          email: `${userId}@example.test`,
          role: "user",
        });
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
        return undefined;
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
    expect(failedCard.ctaLabel).toBe("Slide to clear");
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

  test("M4: truncates emoji strings by UTF-16 length without splitting surrogate pairs", () => {
    const emojiString = "🚀".repeat(80); // 160 UTF-16 code units
    const truncated = truncateUtf16(emojiString, 120);
    expect(truncated.length).toBeLessThanOrEqual(120);
    // Verify no lone surrogate at the boundary before ellipsis
    const beforeEllipsis = truncated.charCodeAt(truncated.length - 2);
    expect(beforeEllipsis < 0xd800 || beforeEllipsis > 0xdbff).toBe(true);
  });

  test("M6: sanitizes SQL/secret errors in emitters, tools, and steer SSE", async () => {
    const errors: string[] = [];
    const sqlBrokenStore = {
      ...createInMemoryActionCardStore(),
      async upsertCard() {
        throw new Error(
          'Failed query: insert into "action_cards" values ($1) Bearer sk-proj-secret1234567890',
        );
      },
    };
    const emitters = createActionCardEmitters({
      store: sqlBrokenStore,
      events: createActionCardEventHub(),
      logError: (event) => errors.push(event.error),
    });
    emitters.emitFailedRun({
      ownerUserId: "user_a",
      botId: "bot_1",
      runId: "run_sql",
      rawError: "oops",
    });
    await Bun.sleep(20);
    expect(errors[0]).not.toContain("Failed query");
    expect(errors[0]).not.toContain("sk-proj-secret");

    const tools = createActionCardTools({
      store: sqlBrokenStore,
      ownerUserId: "user_a",
      botId: "bot_1",
    });
    const propose = tools.find(
      (t) => t.definition.name === "propose_action_card",
    )!;
    const toolRes = (await propose.execute(baseProposal, {
      signal: new AbortController().signal,
      toolCallId: "tc_sql",
    })) as { ok: boolean; error: string };
    expect(toolRes.ok).toBe(false);
    expect(toolRes.error).not.toContain("Failed query");
  });
});

describe("PE review hardening (B1, B2, M1, M3, M5, M7, M8, M9)", () => {
  test("B1: update_action_card cannot mutate another Bot's card or an approval/system card", async () => {
    const store = createInMemoryActionCardStore();
    const { card: bot1Card } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
    });
    const { card: approvalCard } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_sys",
    });

    const bot2Tools = createActionCardTools({
      store,
      ownerUserId: "user_a",
      botId: "bot_2",
    });
    const bot1Tools = createActionCardTools({
      store,
      ownerUserId: "user_a",
      botId: "bot_1",
    });
    const bot2Update = bot2Tools.find(
      (t) => t.definition.name === "update_action_card",
    )!;
    const bot1Update = bot1Tools.find(
      (t) => t.definition.name === "update_action_card",
    )!;

    // Bot 2 cannot overwrite Bot 1's card
    const crossBot = (await bot2Update.execute(
      { cardId: bot1Card.id, headline: "Hijacked by bot 2" },
      { signal: new AbortController().signal, toolCallId: "tc_b1_a" },
    )) as { ok: boolean };
    expect(crossBot.ok).toBe(false);

    // Bot 1 cannot overwrite its own approval card (source_kind = 'approval')
    const crossSource = (await bot1Update.execute(
      { cardId: approvalCard.id, headline: "Bypassed approval" },
      { signal: new AbortController().signal, toolCallId: "tc_b1_b" },
    )) as { ok: boolean };
    expect(crossSource.ok).toBe(false);

    // Bot 1 CAN update its own tool card
    const allowed = (await bot1Update.execute(
      { cardId: bot1Card.id, headline: "Legit update" },
      { signal: new AbortController().signal, toolCallId: "tc_b1_c" },
    )) as { ok: boolean; card?: ActionCard };
    expect(allowed.ok).toBe(true);
    expect(allowed.card?.headline).toBe("Legit update");
  });

  test("M1: re-proposing or updating a done card to non-done clears resolution and resolvedAt", async () => {
    const store = createInMemoryActionCardStore();
    const { card } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      sourceRef: "pr-99",
    });
    const done = await store.resolveCard("user_a", card.id, {
      outcome: "approved",
    });
    expect(done.resolvedAt).not.toBeNull();
    expect(done.resolution).not.toBeNull();

    // Re-propose with same sourceRef and status: "needs_you"
    const reproposed = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      sourceRef: "pr-99",
      status: "needs_you",
    });
    expect(reproposed.card.resolvedAt).toBeNull();
    expect(reproposed.card.resolution).toBeNull();

    // Resolve again, then updateCard to working
    await store.resolveCard("user_a", card.id, { outcome: "rejected" });
    const reopened = await store.updateCard("user_a", {
      cardId: card.id,
      status: "working",
      stopReason: "stalled",
    });
    expect(reopened.resolvedAt).toBeNull();
    expect(reopened.resolution).toBeNull();
  });

  test("M8: choice cards require preview.type === choices on update and valid choiceId on resolve", async () => {
    const store = createInMemoryActionCardStore();
    const { card } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "choice",
      preview: {
        type: "choices",
        options: [
          { id: "opt_a", title: "Option A", meta: "Fast" },
          { id: "opt_b", title: "Option B", meta: "Safe" },
        ],
      },
    });

    // Clearing preview on a choice card fails
    await expect(
      store.updateCard("user_a", { cardId: card.id, preview: null }),
    ).rejects.toThrow(ActionCardValidationError);

    // Approving without choiceId fails
    await expect(
      store.resolveCard("user_a", card.id, { outcome: "approved" }),
    ).rejects.toThrow(ActionCardValidationError);

    // Approving with unknown choiceId fails
    await expect(
      store.resolveCard("user_a", card.id, {
        outcome: "approved",
        choiceId: "nonexistent",
      }),
    ).rejects.toThrow(ActionCardValidationError);

    // Approving with valid choiceId succeeds
    const resolved = await store.resolveCard("user_a", card.id, {
      outcome: "approved",
      choiceId: "opt_b",
    });
    expect(resolved.resolution?.choiceId).toBe("opt_b");
  });

  test("M5 & M7: rejects >16 KiB body with 413 and pre-aborted SSE closes cleanly", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const app = buildTestApp({ store, events });
    const { card } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
    });

    const hugePrompt = "x".repeat(20_000);
    const tooBig = await app.request(`/api/action-cards/${card.id}/steer`, {
      method: "POST",
      headers: {
        "x-test-user": "user_a",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
        "content-type": "application/json",
      },
      body: JSON.stringify({ prompt: hugePrompt }),
    });
    expect(tooBig.status).toBe(413);

    const aborted = new AbortController();
    aborted.abort();
    const sseRes = await app.request("/api/action-cards/stream", {
      headers: { "x-test-user": "user_a" },
      signal: aborted.signal,
    });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const chunk = await reader.read();
    expect(chunk.done).toBe(true);
    expect(events.subscriberCount("user_a")).toBe(0);
  });

  test("B2, M3 & M9: wiring handles hand-off, undo-409, already-decided reconciliation, external sync, and live streaming steer", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const decidedCalls: Array<{ id: string; decision: string }> = [];

    const mockApprovals = new Map<string, ApprovalRecord>();
    const makeApproval = (
      id: string,
      status: ApprovalRecord["status"],
      handOff = false,
    ): ApprovalRecord =>
      ({
        id,
        ownerUserId: "user_a",
        status,
        action: {
          actorId: "user_a",
          botId: "bot_1",
          toolRef: "github:merge_pr",
          effect: "write",
          scope: "external",
          target: {},
          args: {},
          ...(handOff
            ? { policy: { behaviour: "hand_off", reason: "Do it yourself" } }
            : {}),
        },
      }) as unknown as ApprovalRecord;

    mockApprovals.set(
      "apr_handoff",
      makeApproval("apr_handoff", "pending", true),
    );
    mockApprovals.set(
      "apr_already",
      makeApproval("apr_already", "denied", false),
    );
    mockApprovals.set(
      "apr_refused",
      makeApproval("apr_refused", "pending", false),
    );
    mockApprovals.set(
      "apr_external",
      makeApproval("apr_external", "pending", false),
    );

    const approvals: ApprovalBridge = {
      async get(_owner, id) {
        return mockApprovals.get(id) ?? null;
      },
      async decide(_owner, id, decision) {
        decidedCalls.push({ id, decision });
        if (id === "apr_already") {
          throw new ApprovalAlreadyAnsweredError(
            "This approval has already been answered.",
          );
        }
        if (id === "apr_refused") {
          throw new ApprovalRefusedError("Policy blocks this decision.");
        }
        const existing = mockApprovals.get(id)!;
        const updated = {
          ...existing,
          status: decision === "deny" ? "denied" : "approved",
          decision,
        } as ApprovalRecord;
        mockApprovals.set(id, updated);
        return updated;
      },
    };

    let capturedInitiator: unknown;
    let capturedUserMessage: unknown;
    const wiring = createActionCardWiring({
      store,
      events,
      approvals,
      resolveSteerThread: async () => "thread_1",
      runSteerTurn: async (input) => {
        capturedInitiator = input.initiator;
        capturedUserMessage = input.userMessage;
        input.onText?.("Trimmed ");
        input.onText?.("Trimmed the draft.");
        return { replyText: "Trimmed the draft." };
      },
    });

    const app = buildTestApp({
      store,
      events,
      onResolve: wiring.onResolve,
      dispatchSteer: wiring.dispatchSteer,
    });

    // 1. Hand-off approval uses "handled" and emitter sets "Slide to mark done"
    const emitters = createActionCardEmitters({ store, events });
    emitters.emitApprovalPending({
      ownerUserId: "user_a",
      botId: "bot_1",
      approvalId: "apr_handoff",
      actionPhrase: "wire bank transfer",
      handOff: true,
    });
    await Bun.sleep(20);
    const handOffCard = (await store.findBySource(
      "user_a",
      "approval",
      "apr_handoff",
    ))!;
    expect(handOffCard.ctaLabel).toBe("Slide to mark done");

    const handOffRes = await app.request(
      `/api/action-cards/${handOffCard.id}/resolve`,
      {
        method: "POST",
        headers: {
          "x-test-user": "user_a",
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
          "content-type": "application/json",
        },
        body: JSON.stringify({ outcome: "approved" }),
      },
    );
    expect(handOffRes.status).toBe(200);
    expect(decidedCalls).toContainEqual({
      id: "apr_handoff",
      decision: "handled",
    });

    // 2. Undo on approval card returns 409
    const undoRes = await app.request(
      `/api/action-cards/${handOffCard.id}/resolve`,
      {
        method: "POST",
        headers: {
          "x-test-user": "user_a",
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
          "content-type": "application/json",
        },
        body: JSON.stringify({ outcome: "undo" }),
      },
    );
    expect(undoRes.status).toBe(409);

    // 3. Already-decided approval reconciles card to actual approval status ("rejected")
    const { card: alreadyCard } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_already",
    });
    const alreadyRes = await app.request(
      `/api/action-cards/${alreadyCard.id}/resolve`,
      {
        method: "POST",
        headers: {
          "x-test-user": "user_a",
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
          "content-type": "application/json",
        },
        body: JSON.stringify({ outcome: "approved" }),
      },
    );
    expect(alreadyRes.status).toBe(200);
    const alreadyBody = (await alreadyRes.json()) as { card: ActionCard };
    expect(alreadyBody.card.resolution?.outcome).toBe("rejected");

    // 4. ApprovalRefusedError maps to 400 (never 500)
    const { card: refusedCard } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_refused",
    });
    const refusedRes = await app.request(
      `/api/action-cards/${refusedCard.id}/resolve`,
      {
        method: "POST",
        headers: {
          "x-test-user": "user_a",
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
          "content-type": "application/json",
        },
        body: JSON.stringify({ outcome: "approved" }),
      },
    );
    expect(refusedRes.status).toBe(400);

    // 5. External approval decision syncs Action Card automatically
    const { card: externalCard } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_external",
    });
    wiring.syncApprovalSettled({
      ownerUserId: "user_a",
      approvalId: "apr_external",
      status: "approved",
    });
    await Bun.sleep(20);
    const synced = await store.getForOwner("user_a", externalCard.id);
    expect(synced?.status).toBe("done");
    expect(synced?.resolution?.outcome).toBe("approved");

    // 6. Live streaming steer emits incremental deltas with PERSON_INITIATOR + real userMessage
    const deltas: string[] = [];
    const { card: steerCard } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
    });
    const steerResult = await wiring.dispatchSteer({
      ownerUserId: "user_a",
      card: steerCard,
      prompt: "Shorten it",
      steerId: "steer_1",
      emitDelta: (d) => deltas.push(d),
    });
    expect(steerResult.text).toBe("Trimmed the draft.");
    expect(deltas).toEqual(["Trimmed ", "the draft."]);
    expect(capturedInitiator).toEqual(PERSON_INITIATOR);
    expect(capturedUserMessage).toBeDefined();
  });
});

describe("presence-aware Action Cards, push deep-link, and prompt guidance", () => {
  test("ChannelPresenceTracker ref-counts tabs and isolates owners/channels", () => {
    const presence = createChannelPresenceTracker();
    expect(presence.isUserViewingChannel("user_a", "chan_1")).toBe(false);

    const leaveTab1 = presence.enterChannel("user_a", "chan_1");
    const leaveTab2 = presence.enterChannel("user_a", "chan_1");
    expect(presence.isUserViewingChannel("user_a", "chan_1")).toBe(true);
    expect(presence.isUserViewingChannel("user_a", "chan_2")).toBe(false);
    expect(presence.isUserViewingChannel("user_b", "chan_1")).toBe(false);
    expect(presence.activeViewers("chan_1")).toBe(2);

    // Leaving one tab keeps user viewing while tab 2 is open (and double-leave is idempotent)
    leaveTab1();
    leaveTab1();
    expect(presence.isUserViewingChannel("user_a", "chan_1")).toBe(true);
    expect(presence.activeViewers("chan_1")).toBe(1);

    leaveTab2();
    expect(presence.isUserViewingChannel("user_a", "chan_1")).toBe(false);
    expect(presence.activeViewers("chan_1")).toBe(0);
  });

  test("buildActionCardPushPayload deep-links to /board?card=<id> with bot avatar", () => {
    const payload = buildActionCardPushPayload({
      cardId: "card_abc",
      botId: "bot_1",
      botName: "Devin",
      headline: "PR-412 ready to ship",
      summary: "All tests pass.",
      secret: "test-secret",
    });
    expect(payload.title).toBe("Devin");
    expect(payload.body).toBe("PR-412 ready to ship");
    expect(payload.url).toBe("/board?card=card_abc");
    expect(payload.tag).toBe("supabots-card-card_abc");
    expect(payload.icon).toContain("/api/bots/bot_1/avatar.png");
  });

  test("suppresses push when user is viewing channel, fires push when away", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const presence = createChannelPresenceTracker();
    const pushed: Array<{ cardId: string; ownerUserId: string }> = [];

    const tools = createActionCardTools({
      store,
      events,
      presence,
      notifyPush: (card, ownerUserId) =>
        pushed.push({ cardId: card.id, ownerUserId }),
      ownerUserId: "user_a",
      botId: "bot_1",
      channelId: "chan_1",
    });
    const propose = tools.find(
      (t) => t.definition.name === "propose_action_card",
    )!;

    // While viewing chan_1: card persists, push is suppressed
    const leave = presence.enterChannel("user_a", "chan_1");
    const whileViewing = (await propose.execute(baseProposal, {
      signal: new AbortController().signal,
      toolCallId: "tc_p1",
    })) as { ok: boolean; card: ActionCard };
    expect(whileViewing.ok).toBe(true);
    expect(pushed).toEqual([]);

    // After stepping away: card persists AND push fires
    leave();
    const whileAway = (await propose.execute(baseProposal, {
      signal: new AbortController().signal,
      toolCallId: "tc_p2",
    })) as { ok: boolean; card: ActionCard };
    expect(whileAway.ok).toBe(true);
    expect(pushed).toEqual([
      { cardId: whileAway.card.id, ownerUserId: "user_a" },
    ]);
  });

  test("ACTION_CARD_PROMPT_GUIDANCE instructs tool-authored scannable cards", () => {
    expect(ACTION_CARD_PROMPT_GUIDANCE).toContain("propose_action_card");
    expect(ACTION_CARD_PROMPT_GUIDANCE).toContain("When NOT to call");
    expect(ACTION_CARD_PROMPT_GUIDANCE).toContain("table");
  });
});

describe("Wave 2 PE fixes (B2, B6, M1, M3)", () => {
  test("B2: resolveCardArchetype maps BGA steps/artifact and needs_you approval cards to approval", () => {
    expect(
      resolveCardArchetype({
        kind: "steps",
        sourceKind: "background_agent",
        status: "needs_you",
      }),
    ).toBe("approval");
    expect(
      resolveCardArchetype({
        kind: "artifact",
        sourceKind: "background_agent",
        status: "needs_you",
      }),
    ).toBe("approval");
    expect(
      resolveCardArchetype({
        kind: "steps",
        sourceKind: "background_agent",
        status: "ready",
      }),
    ).toBe("approval");
    expect(
      resolveCardArchetype({
        kind: "artifact",
        sourceKind: "background_agent",
        status: "ready",
      }),
    ).toBe("approval");
    expect(
      resolveCardArchetype({
        kind: "briefing",
        sourceKind: "approval",
        status: "needs_you",
      }),
    ).toBe("approval");
    expect(
      resolveCardArchetype({
        kind: "briefing",
        sourceKind: "background_agent",
        status: "needs_you",
      }),
    ).toBe("approval");
    // Decision, choice, and questions cards keep their own archetypes even on needs_you
    expect(
      resolveCardArchetype({
        kind: "decision",
        sourceKind: "background_agent",
        status: "needs_you",
      }),
    ).toBe("decision");
    expect(
      resolveCardArchetype({
        kind: "choice",
        sourceKind: "background_agent",
        status: "needs_you",
      }),
    ).toBe("decision");
    expect(
      resolveCardArchetype({
        kind: "questions",
        sourceKind: "background_agent",
        status: "needs_you",
      }),
    ).toBe("questions");
    // Non-BGA, non-approval steps/artifact cards remain briefing
    expect(
      resolveCardArchetype({
        kind: "steps",
        sourceKind: "routine",
        status: "ready",
      }),
    ).toBe("briefing");
  });

  test("M1: redacts secrets in command preview before persistence and validates answer keys", async () => {
    const store = createInMemoryActionCardStore();
    const { card: cmdCard } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "approval",
      preview: {
        type: "command",
        command:
          "curl -H 'Authorization: Bearer sk-proj-supersecretkey1234567890'",
        target: "prod-api Bearer sk-proj-targetsecret9876543210",
        impact: "Rotates token sk-proj-impactsecret5555555555",
      },
    });
    expect(cmdCard.preview?.type).toBe("command");
    if (cmdCard.preview?.type === "command") {
      expect(cmdCard.preview.command).not.toContain("sk-proj-supersecretkey");
      expect(cmdCard.preview.command).toContain("[REDACTED]");
      expect(cmdCard.preview.target).not.toContain("sk-proj-targetsecret");
      expect(cmdCard.preview.target).toContain("[REDACTED]");
      expect(cmdCard.preview.impact).not.toContain("sk-proj-impactsecret");
      expect(cmdCard.preview.impact).toContain("[REDACTED]");
    }

    // Schema bounds on ActionCardAnswersSchema
    expect(
      ActionCardAnswersSchema.safeParse(JSON.parse('{"__proto__":"evil"}'))
        .success,
    ).toBe(false);
    expect(
      ActionCardAnswersSchema.safeParse({ constructor: "evil" }).success,
    ).toBe(false);
    expect(
      ActionCardAnswersSchema.safeParse({ prototype: "evil" }).success,
    ).toBe(false);
    expect(
      ActionCardAnswersSchema.safeParse({ ["k".repeat(65)]: "val" }).success,
    ).toBe(false);
    expect(
      ActionCardAnswersSchema.safeParse(
        Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`q${i}`, "v"])),
      ).success,
    ).toBe(false);

    // Store validates answer keys against card.preview.items
    const { card: qCard } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "questions",
      preview: {
        type: "questions",
        items: [
          { id: "env", prompt: "Target environment?" },
          { id: "window", prompt: "Deploy window?" },
        ],
      },
    });

    await expect(
      store.resolveCard("user_a", qCard.id, {
        outcome: "approved",
        answers: { unknown_key: "staging" },
      }),
    ).rejects.toThrow(ActionCardValidationError);

    const resolvedQ = await store.resolveCard("user_a", qCard.id, {
      outcome: "approved",
      answers: { env: "staging", window: "tonight" },
    });
    expect(resolvedQ.resolution?.answers).toEqual({
      env: "staging",
      window: "tonight",
    });
  });

  test("B6: wiring forwards formatted resolution.answers to the Bot on questions resolve", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const steerInstructions: string[] = [];

    const wiring = createActionCardWiring({
      store,
      events,
      approvals: {
        get: async () => null,
        decide: async () => {
          throw new Error("unused");
        },
      },
      resolveSteerThread: async () => "thread_q",
      runSteerTurn: async (input) => {
        steerInstructions.push(input.instruction);
        return { replyText: "Got it, deploying to staging." };
      },
    });

    const app = buildTestApp({
      store,
      events,
      onResolve: wiring.onResolve,
    });

    const { card: qCard } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "questions",
      preview: {
        type: "questions",
        items: [
          { id: "env", prompt: "Which environment?" },
          { id: "notify", prompt: "Notify Slack?" },
        ],
      },
    });

    const res = await app.request(`/api/action-cards/${qCard.id}/resolve`, {
      method: "POST",
      headers: {
        "x-test-user": "user_a",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        outcome: "approved",
        answers: { env: "staging", notify: "yes" },
      }),
    });
    expect(res.status).toBe(200);
    await Bun.sleep(20);
    expect(steerInstructions.length).toBe(1);
    expect(steerInstructions[0]).toContain("Which environment?: staging");
    expect(steerInstructions[0]).toContain("Notify Slack?: yes");
  });

  test("M3: rejects non-undo resolve on already-done card before onResolve side effects run", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    let decideCalls = 0;

    const wiring = createActionCardWiring({
      store,
      events,
      approvals: {
        get: async () =>
          ({
            id: "apr_once",
            ownerUserId: "user_a",
            status: "pending",
            action: {
              actorId: "user_a",
              botId: "bot_1",
              toolRef: "github:merge_pr",
              effect: "write",
              scope: "external",
              target: {},
              args: {},
            },
          }) as unknown as ApprovalRecord,
        decide: async () => {
          decideCalls += 1;
          return {
            id: "apr_once",
            ownerUserId: "user_a",
            status: "approved",
          } as unknown as ApprovalRecord;
        },
      },
      resolveSteerThread: async () => "thread_1",
      runSteerTurn: async () => ({ replyText: "ok" }),
    });

    const app = buildTestApp({
      store,
      events,
      onResolve: wiring.onResolve,
    });

    const { card } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_once",
    });

    const first = await app.request(`/api/action-cards/${card.id}/resolve`, {
      method: "POST",
      headers: {
        "x-test-user": "user_a",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
        "content-type": "application/json",
      },
      body: JSON.stringify({ outcome: "approved" }),
    });
    expect(first.status).toBe(200);
    expect(decideCalls).toBe(1);

    // Second resolve on already-done card returns 409 without invoking approvals.decide again
    const second = await app.request(`/api/action-cards/${card.id}/resolve`, {
      method: "POST",
      headers: {
        "x-test-user": "user_a",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
        "content-type": "application/json",
      },
      body: JSON.stringify({ outcome: "approved" }),
    });
    expect(second.status).toBe(409);
    expect(decideCalls).toBe(1);

    // Direct store resolveCard also rejects double-resolve with ActionCardConflictError
    await expect(
      store.resolveCard("user_a", card.id, { outcome: "rejected" }),
    ).rejects.toThrow(ActionCardConflictError);
  });
});
