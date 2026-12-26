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

describe("action card management (list, delete, SSE card.deleted) and interactive feedback", () => {
  test("store.deleteCard enforces owner & scope isolation and clears sourceIndex for re-proposing", async () => {
    const store = createInMemoryActionCardStore();
    const { card: bot1Tool } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      sourceRef: "weekly-brief",
    });
    const { card: approvalCard } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_protected",
    });
    const { card: bgCard } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "background_agent",
      sourceRef: "bg-perm:sess_1:req_1",
    });

    // Wrong owner rejected
    await expect(
      store.deleteCard("user_b", bot1Tool.id, {
        botId: "bot_1",
        sourceKind: "tool",
      }),
    ).rejects.toThrow(ActionCardNotFoundError);

    // Wrong bot rejected
    await expect(
      store.deleteCard("user_a", bot1Tool.id, {
        botId: "bot_2",
        sourceKind: "tool",
      }),
    ).rejects.toThrow(ActionCardNotFoundError);

    // Non-tool sourceKind cards CANNOT be deleted with tool scope
    await expect(
      store.deleteCard("user_a", approvalCard.id, {
        botId: "bot_1",
        sourceKind: "tool",
      }),
    ).rejects.toThrow(ActionCardNotFoundError);
    await expect(
      store.deleteCard("user_a", bgCard.id, {
        botId: "bot_1",
        sourceKind: "tool",
      }),
    ).rejects.toThrow(ActionCardNotFoundError);

    // Own tool card deletes cleanly and clears sourceIndex
    const deleted = await store.deleteCard("user_a", bot1Tool.id, {
      botId: "bot_1",
      sourceKind: "tool",
    });
    expect(deleted.deleted).toBe(true);
    expect(deleted.card.id).toBe(bot1Tool.id);
    expect(await store.getForOwner("user_a", bot1Tool.id)).toBeNull();
    expect(
      await store.findBySource("user_a", "tool", "weekly-brief"),
    ).toBeNull();

    // Re-proposing the same sourceRef creates a fresh card
    const reproposed = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      sourceRef: "weekly-brief",
    });
    expect(reproposed.created).toBe(true);
    expect(reproposed.card.id).not.toBe(bot1Tool.id);
  });

  test("list_action_cards and delete_action_card enforce strict scoping, compact shape, and card.deleted SSE", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const published: ActionCardEvent[] = [];
    events.subscribe("user_a", (ev) => published.push(ev));

    const bot1Tools = createActionCardTools({
      store,
      events,
      ownerUserId: "user_a",
      botId: "bot_1",
      channelId: "chan_1",
    });
    const bot2Tools = createActionCardTools({
      store,
      events,
      ownerUserId: "user_a",
      botId: "bot_2",
      channelId: "chan_2",
    });

    const bot1List = bot1Tools.find(
      (t) => t.definition.name === "list_action_cards",
    )!;
    const bot1Delete = bot1Tools.find(
      (t) => t.definition.name === "delete_action_card",
    )!;
    const bot2List = bot2Tools.find(
      (t) => t.definition.name === "list_action_cards",
    )!;
    const bot2Delete = bot2Tools.find(
      (t) => t.definition.name === "delete_action_card",
    )!;

    const { card: bot1Card } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      sourceRef: "bot1-ref",
      rows: [{ key: "Big", lead: "Heavy row payload" }],
    });
    const { card: bot1Done } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      headline: "Already done card",
    });
    await store.resolveCard("user_a", bot1Done.id, { outcome: "approved" });

    const { card: bot1Approval } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_guard",
    });
    const { card: bot1Bg } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "background_agent",
      sourceRef: "bg-session:s1",
    });
    const { card: bot1Routine } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "routine",
      sourceRef: "rtn_1",
    });
    const { card: bot2Card } = await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_a",
      botId: "bot_2",
      sourceKind: "tool",
      headline: "Bot 2 private card",
    });
    await store.upsertCard({
      ...baseProposal,
      ownerUserId: "user_b",
      botId: "bot_1",
      sourceKind: "tool",
      headline: "Other owner card",
    });

    const ctx = { signal: new AbortController().signal, toolCallId: "tc_mgmt" };

    // list_action_cards returns only bot_1's open cards for user_a in compact shape
    const listOpen = (await bot1List.execute({}, ctx)) as {
      ok: boolean;
      cards: Array<Record<string, unknown>>;
      summary: Record<string, number>;
    };
    expect(listOpen.ok).toBe(true);
    const openIds = listOpen.cards.map((c) => c.id);
    expect(openIds).toContain(bot1Card.id);
    expect(openIds).not.toContain(bot1Done.id);
    expect(openIds).not.toContain(bot2Card.id);
    // Compact entry omits rows/preview while retaining key metadata
    const compactEntry = listOpen.cards.find((c) => c.id === bot1Card.id)!;
    expect(compactEntry).toMatchObject({
      id: bot1Card.id,
      ref: bot1Card.ref,
      sourceKind: "tool",
      sourceRef: "bot1-ref",
      kind: bot1Card.kind,
      status: bot1Card.status,
      stopReason: bot1Card.stopReason,
      headline: bot1Card.headline,
      summary: bot1Card.summary,
      resolvedAt: null,
      resolution: null,
    });
    expect("rows" in compactEntry).toBe(false);
    expect("preview" in compactEntry).toBe(false);

    // includeResolved: true surfaces done cards for this bot only
    const listAll = (await bot1List.execute(
      { includeResolved: true },
      ctx,
    )) as { ok: boolean; cards: Array<{ id: string }> };
    expect(listAll.ok).toBe(true);
    expect(listAll.cards.map((c) => c.id)).toContain(bot1Done.id);
    expect(listAll.cards.map((c) => c.id)).not.toContain(bot2Card.id);

    // Bot 2 sees ONLY Bot 2's card AND Bot 2's summary excludes Bot 1's counts
    const bot2Listed = (await bot2List.execute({}, ctx)) as {
      ok: boolean;
      cards: Array<{ id: string }>;
      summary: {
        needsYou: number;
        ready: number;
        failed: number;
        working: number;
        doneToday: number;
      };
    };
    expect(bot2Listed.cards.map((c) => c.id)).toEqual([bot2Card.id]);
    expect(bot2Listed.summary).toEqual({
      needsYou: 1,
      ready: 0,
      failed: 0,
      working: 0,
      doneToday: 0,
    });
    // Bot 1's summary reflects Bot 1's cards only (4 open needs_you + 1 doneToday, excluding Bot 2's card)
    expect(listOpen.summary).toEqual({
      needsYou: 4,
      ready: 0,
      failed: 0,
      working: 0,
      doneToday: 1,
    });

    // Security: Bot 2 cannot delete Bot 1's card; Bot 1 cannot delete approval/background_agent/routine cards
    for (const forbidden of [
      bot2Delete.execute({ cardId: bot1Card.id }, ctx),
      bot1Delete.execute({ cardId: bot1Approval.id }, ctx),
      bot1Delete.execute({ cardId: bot1Bg.id }, ctx),
      bot1Delete.execute({ cardId: bot1Routine.id }, ctx),
    ]) {
      const res = (await forbidden) as { ok: boolean; error?: string };
      expect(res.ok).toBe(false);
    }
    expect(published.filter((e) => e.type === "card.deleted")).toHaveLength(0);
    expect(await store.getForOwner("user_a", bot1Approval.id)).not.toBeNull();
    expect(await store.getForOwner("user_a", bot1Bg.id)).not.toBeNull();
    expect(await store.getForOwner("user_a", bot1Routine.id)).not.toBeNull();

    // Bot 1 CAN delete its own tool card and emits card.deleted SSE event
    const delRes = (await bot1Delete.execute({ cardId: bot1Card.id }, ctx)) as {
      ok: boolean;
      deleted?: boolean;
      cardId?: string;
    };
    expect(delRes).toEqual({ ok: true, deleted: true, cardId: bot1Card.id });
    expect(published).toContainEqual({
      type: "card.deleted",
      cardId: bot1Card.id,
    });
    expect(await store.getForOwner("user_a", bot1Card.id)).toBeNull();

    // Prompt guidance documents all 4 management tools
    expect(ACTION_CARD_PROMPT_GUIDANCE).toContain("list_action_cards");
    expect(ACTION_CARD_PROMPT_GUIDANCE).toContain("update_action_card");
    expect(ACTION_CARD_PROMPT_GUIDANCE).toContain("delete_action_card");
  });

  test("wiring wakes Bot for interactive tool decisions/approvals/rejections, stays silent for briefing/routine/failed_run/trigger, and handles failures safely", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const wakeups: Array<{
      cardId: string;
      botId: string;
      instruction: string;
    }> = [];
    const loggedErrors: Array<{
      type: string;
      cardId?: string;
      error: string;
    }> = [];
    const published: ActionCardEvent[] = [];
    events.subscribe("user_a", (e) => published.push(e));

    let failNextWakeup = false;

    const wiring = createActionCardWiring({
      store,
      events,
      approvals: {
        get: async () => null,
        decide: async () => {
          throw new Error("unused");
        },
      },
      resolveSteerThread: async () => "thread_feedback",
      runSteerTurn: async (input, card) => {
        if (failNextWakeup) {
          failNextWakeup = false;
          throw new Error("Transient model failure");
        }
        wakeups.push({
          cardId: card.id,
          botId: input.agentId,
          instruction: input.instruction,
        });
        return { replyText: "Acknowledged." };
      },
      logError: (event) => loggedErrors.push(event),
    });

    const app = buildTestApp({
      store,
      events,
      onResolve: wiring.onResolve,
    });

    const resolveViaHttp = (cardId: string, body: Record<string, unknown>) =>
      app.request(`/api/action-cards/${cardId}/resolve`, {
        method: "POST",
        headers: {
          "x-test-user": "user_a",
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

    // 1. Decision card (kind: "decision") approve -> wakes Bot with choiceId, title & meta
    const { card: decisionCard } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "decision",
      headline: "Pick deploy window",
      summary: "Choose rollout slot.",
      ctaLabel: "Confirm choice",
      rows: [],
      preview: {
        type: "choices",
        options: [
          { id: "now", title: "Deploy now", meta: "Low traffic" },
          { id: "tonight", title: "Deploy at 02:00 UTC", meta: "Zero users" },
        ],
      },
    });
    // Invalid choiceId -> 400 and 0 wakeups
    const badChoice = await resolveViaHttp(decisionCard.id, {
      outcome: "approved",
      choiceId: "bogus",
    });
    expect(badChoice.status).toBe(400);
    await Bun.sleep(20);
    expect(wakeups).toHaveLength(0);

    const goodChoice = await resolveViaHttp(decisionCard.id, {
      outcome: "approved",
      choiceId: "tonight",
    });
    expect(goodChoice.status).toBe(200);
    await Bun.sleep(20);
    expect(wakeups).toHaveLength(1);
    expect(wakeups[0]!.instruction).toContain("tonight");
    expect(wakeups[0]!.instruction).toContain("Deploy at 02:00 UTC");
    expect(wakeups[0]!.instruction).toContain("Zero users");

    // 2. Approval card (kind: "approval", preview: "draft") approve -> wakes Bot with ref/headline/cta/recipient
    const { card: draftApproval } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "approval",
      headline: "Send investor update email",
      summary: "Q4 numbers ready to send.",
      ctaLabel: "Slide to send",
      rows: [],
      preview: {
        type: "draft",
        channel: "email",
        to: "investors@example.test",
        subject: "Q4 Update",
        body: "Revenue grew 3x.",
      },
    });
    expect(
      (await resolveViaHttp(draftApproval.id, { outcome: "approved" })).status,
    ).toBe(200);
    await Bun.sleep(20);
    expect(wakeups).toHaveLength(2);
    expect(wakeups[1]!.instruction).toContain(draftApproval.ref);
    expect(wakeups[1]!.instruction).toContain("Send investor update email");
    expect(wakeups[1]!.instruction).toContain("Slide to send");
    expect(wakeups[1]!.instruction).toContain("investors@example.test");

    // 3. Approval card (kind: "approval", preview: "command") approve with forward failure -> REOPENS card!
    const { card: cmdApproval } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "approval",
      headline: "Run database migration",
      summary: "Applies migration 0099.",
      ctaLabel: "Slide to run",
      rows: [],
      preview: {
        type: "command",
        command: "bun run db:migrate",
        target: "staging-db",
        impact: "Adds index on action_cards",
      },
    });
    failNextWakeup = true;
    expect(
      (await resolveViaHttp(cmdApproval.id, { outcome: "approved" })).status,
    ).toBe(200);
    await Bun.sleep(25);
    const reopenedCmd = await store.getForOwner("user_a", cmdApproval.id);
    expect(reopenedCmd?.status).toBe("needs_you");
    expect(reopenedCmd?.resolution).toBeNull();
    expect(loggedErrors.length).toBeGreaterThanOrEqual(1);

    // Succeed on retry and verify command details forwarded
    expect(
      (await resolveViaHttp(cmdApproval.id, { outcome: "approved" })).status,
    ).toBe(200);
    await Bun.sleep(20);
    expect(wakeups).toHaveLength(3);
    expect(wakeups[2]!.instruction).toContain("bun run db:migrate");
    expect(wakeups[2]!.instruction).toContain("staging-db");

    // 4. Briefing card approve & dismiss -> 100% SILENT (0 wakeups)
    const { card: briefingDismiss } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "briefing",
      status: "ready",
      stopReason: "review",
      headline: "Daily digest ready",
      summary: "3 items summarized.",
      ctaLabel: "Acknowledge",
      rows: [],
    });
    const { card: briefingApprove } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "briefing",
      status: "ready",
      stopReason: "review",
      headline: "Research notes ready",
      summary: "All links verified.",
      ctaLabel: "Acknowledge",
      rows: [],
    });
    expect(
      (await resolveViaHttp(briefingDismiss.id, { outcome: "rejected" }))
        .status,
    ).toBe(200);
    expect(
      (await resolveViaHttp(briefingApprove.id, { outcome: "approved" }))
        .status,
    ).toBe(200);
    await Bun.sleep(20);
    expect(wakeups).toHaveLength(3);

    // 5. Interactive tool cards (approval, decision, questions) REJECT -> wakes Bot with exact rejection note
    const { card: rejectedDecision } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "decision",
      headline: "Switch CDN vendor",
      summary: "Pick CDN option.",
      ctaLabel: "Confirm",
      rows: [],
      preview: {
        type: "choices",
        options: [
          { id: "cf", title: "Cloudflare", meta: "Fast" },
          { id: "fastly", title: "Fastly", meta: "Flexible" },
        ],
      },
    });
    expect(
      (await resolveViaHttp(rejectedDecision.id, { outcome: "rejected" }))
        .status,
    ).toBe(200);
    await Bun.sleep(20);
    expect(wakeups).toHaveLength(4);
    expect(wakeups[3]!.instruction).toBe(
      `Human rejected/dismissed Action Card ${rejectedDecision.ref} (cardId: ${rejectedDecision.id}, headline: "Switch CDN vendor"). Do not perform the proposed action or re-propose the same card unless asked.`,
    );

    // 6. Interactive tool REJECT forward failure -> logs cleanly WITHOUT reopening the dismissed card!
    const { card: rejectedFailCard } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "questions",
      headline: "Confirm release notes",
      summary: "Need 1 quick detail.",
      ctaLabel: "Submit",
      rows: [],
      preview: {
        type: "questions",
        items: [{ id: "q1", prompt: "Include changelog?" }],
      },
    });
    const errorsBeforeRejectFail = loggedErrors.length;
    const updatedCountBefore = published.filter(
      (e) => e.type === "card.updated" && e.card.id === rejectedFailCard.id,
    ).length;
    failNextWakeup = true;
    expect(
      (await resolveViaHttp(rejectedFailCard.id, { outcome: "rejected" }))
        .status,
    ).toBe(200);
    await Bun.sleep(25);
    const stayedDismissed = await store.getForOwner(
      "user_a",
      rejectedFailCard.id,
    );
    expect(stayedDismissed?.status).toBe("done");
    expect(stayedDismissed?.resolution?.outcome).toBe("rejected");
    expect(loggedErrors.length).toBe(errorsBeforeRejectFail + 1);
    expect(
      published.filter(
        (e) => e.type === "card.updated" && e.card.id === rejectedFailCard.id,
      ).length,
    ).toBe(updatedCountBefore);

    // 7. routine, failed_run, trigger cards stay silent on dismiss (and approve)
    for (const sourceKind of ["routine", "failed_run", "trigger"] as const) {
      const { card: sysCard } = await store.upsertCard({
        ownerUserId: "user_a",
        botId: "bot_1",
        sourceKind,
        kind: sourceKind === "failed_run" ? "error" : "briefing",
        status: sourceKind === "failed_run" ? "failed" : "ready",
        stopReason: sourceKind === "failed_run" ? "failed" : "review",
        headline: `System ${sourceKind} card`,
        summary: "Non-interactive card.",
        ctaLabel: "Clear",
        rows: [],
      });
      expect(
        (await resolveViaHttp(sysCard.id, { outcome: "rejected" })).status,
      ).toBe(200);
    }
    await Bun.sleep(20);
    expect(wakeups).toHaveLength(4);

    // 8. Proactive bg-proactive: interactive card wakes bound Bot; bg-proactive: briefing stays silent
    const { card: proactiveDecision } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "background_agent",
      sourceRef: "bg-proactive:bga_remote:deploy-choice",
      kind: "decision",
      status: "needs_you",
      stopReason: "decision",
      headline: "Remote agent asks deploy mode",
      summary: "Select canary or full.",
      ctaLabel: "Confirm choice",
      rows: [],
      preview: {
        type: "choices",
        options: [
          { id: "canary", title: "Canary 10%", meta: "Safer" },
          { id: "full", title: "Full 100%", meta: "Faster" },
        ],
      },
    });
    const { card: proactiveBriefing } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "background_agent",
      sourceRef: "bg-proactive:bga_remote:nightly-ok",
      kind: "briefing",
      status: "ready",
      stopReason: "review",
      headline: "Nightly check passed",
      summary: "All green.",
      ctaLabel: "Acknowledge",
      rows: [],
    });

    expect(
      (
        await resolveViaHttp(proactiveDecision.id, {
          outcome: "approved",
          choiceId: "canary",
        })
      ).status,
    ).toBe(200);
    expect(
      (await resolveViaHttp(proactiveBriefing.id, { outcome: "rejected" }))
        .status,
    ).toBe(200);
    await Bun.sleep(20);
    expect(wakeups).toHaveLength(5);
    expect(wakeups[4]!.botId).toBe("bot_1");
    expect(wakeups[4]!.instruction).toContain("Canary 10%");
  });

  test("merge, media, and browser_control store invariants, secret redaction, emitters, and wiring", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const published: ActionCardEvent[] = [];
    events.subscribe("user_a", (e) => published.push(e));

    // 1. Prompt guidance documents all 3 new archetypes
    expect(ACTION_CARD_PROMPT_GUIDANCE).toContain('kind: "merge"');
    expect(ACTION_CARD_PROMPT_GUIDANCE).toContain('kind: "media"');
    expect(ACTION_CARD_PROMPT_GUIDANCE).toContain('kind: "browser_control"');

    // 2. Store redacts secrets inside diff.patchPreview and enforces kind/preview invariants on update
    const { card: mergeCard } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "merge",
      status: "needs_you",
      stopReason: "decision",
      icons: ["pr"],
      headline: "Merge OAuth callback fix",
      summary: "All tests pass on feat/oauth-fix.",
      ctaLabel: "Merge PR #412",
      rows: [],
      preview: {
        type: "diff",
        branch: "feat/oauth-fix",
        baseBranch: "main",
        prUrl: "https://github.com/org/repo/pull/412",
        prNumber: 412,
        commitCount: 2,
        filesChanged: 2,
        insertions: 48,
        deletions: 7,
        files: [
          {
            path: "server/src/auth/oauth.ts",
            status: "modified",
            additions: 40,
            deletions: 7,
          },
        ],
        patchPreview:
          "+const token = 'Bearer sk-proj-supersecretkey1234567890';",
      },
    });
    expect(mergeCard.preview?.type).toBe("diff");
    if (mergeCard.preview?.type === "diff") {
      expect(mergeCard.preview.patchPreview).not.toContain(
        "sk-proj-supersecretkey",
      );
      expect(mergeCard.preview.patchPreview).toContain("[REDACTED]");
    }

    // Clearing preview on a merge card fails invariant
    await expect(
      store.updateCard("user_a", { cardId: mergeCard.id, preview: null }),
    ).rejects.toThrow(ActionCardValidationError);

    // Switching kind to media without media preview fails invariant
    await expect(
      store.updateCard("user_a", { cardId: mergeCard.id, kind: "media" }),
    ).rejects.toThrow(ActionCardValidationError);

    // Switching kind to browser_control without browser_control preview fails invariant
    await expect(
      store.updateCard("user_a", {
        cardId: mergeCard.id,
        kind: "browser_control",
      }),
    ).rejects.toThrow(ActionCardValidationError);

    // 3. Emitters: emitBrowserControlRequested & syncBrowserControlSettled
    const emitters = createActionCardEmitters({ store, events });
    emitters.emitBrowserControlRequested({
      ownerUserId: "user_a",
      botId: "bot_1",
      channelId: "chan_1",
      requestId: "req_cap_1",
      mode: "takeover",
      url: "https://dashboard.example.com/verify",
      reason: "Clear Cloudflare Turnstile challenge",
      botName: "Atlas",
    });
    emitters.emitBrowserControlRequested({
      ownerUserId: "user_a",
      botId: "bot_1",
      channelId: "chan_1",
      requestId: "req_sec_2",
      mode: "secret",
      url: "about:blank", // Non-http URL must be ignored cleanly rather than failing validation
      site: "bank.example.com",
      fieldLabel: "2FA code",
      reason: "Enter 2FA code directly into the page.",
      botName: "Atlas",
    });
    emitters.emitBrowserControlRequested({
      ownerUserId: "user_a",
      botId: "bot_1",
      channelId: "chan_1",
      requestId: "req_sign_3",
      mode: "sign_in",
      url: "https://github.com/login",
      reason: "Sign in to github.com",
      botName: "Atlas",
    });
    await Bun.sleep(25);

    const capCard = await store.findBySource(
      "user_a",
      "trigger",
      "computer-control:req_cap_1",
    );
    expect(capCard).not.toBeNull();
    expect(capCard?.kind).toBe("browser_control");
    expect(capCard?.status).toBe("needs_you");
    expect(capCard?.stopReason).toBe("blocked");
    expect(capCard?.ctaLabel).toBe("Take control");
    expect(capCard?.icons).toEqual(["browser"]);
    expect(capCard?.preview).toMatchObject({
      type: "browser_control",
      mode: "takeover",
      requestId: "req_cap_1",
      url: "https://dashboard.example.com/verify",
      site: "dashboard.example.com",
      reason: "Clear Cloudflare Turnstile challenge",
    });

    const secCard = await store.findBySource(
      "user_a",
      "trigger",
      "computer-control:req_sec_2",
    );
    expect(secCard).not.toBeNull();
    expect(secCard?.ctaLabel).toBe("Enter secret");
    if (secCard?.preview?.type === "browser_control") {
      expect(secCard.preview.mode).toBe("secret");
      expect(secCard.preview.url).toBeUndefined();
      expect(secCard.preview.fieldLabel).toBe("2FA code");
    }

    const signCard = await store.findBySource(
      "user_a",
      "trigger",
      "computer-control:req_sign_3",
    );
    expect(signCard?.ctaLabel).toBe("Sign in");

    // syncBrowserControlSettled resolves as approved on release & broadcasts card.resolved
    const resolvedBefore = published.filter(
      (e) => e.type === "card.resolved" && e.card.id === capCard!.id,
    ).length;
    emitters.syncBrowserControlSettled({
      ownerUserId: "user_a",
      requestId: "req_cap_1",
      outcome: "approved",
    });
    await Bun.sleep(25);
    const settledCap = await store.getForOwner("user_a", capCard!.id);
    expect(settledCap?.status).toBe("done");
    expect(settledCap?.resolution?.outcome).toBe("approved");
    expect(
      published.filter(
        (e) => e.type === "card.resolved" && e.card.id === capCard!.id,
      ).length,
    ).toBe(resolvedBefore + 1);

    // Calling syncBrowserControlSettled again is an idempotent no-op
    emitters.syncBrowserControlSettled({
      ownerUserId: "user_a",
      requestId: "req_cap_1",
      outcome: "approved",
    });
    await Bun.sleep(20);
    expect(
      published.filter(
        (e) => e.type === "card.resolved" && e.card.id === capCard!.id,
      ).length,
    ).toBe(resolvedBefore + 1);

    // 4. Wiring for merge, media, and browser_control cancelHelpRequest
    const wakeups: Array<{ cardId: string; instruction: string }> = [];
    const cancelledRequests: Array<{
      ownerUserId: string;
      botId: string;
      requestId: string;
    }> = [];
    const loggedErrors: Array<{ type: string; error: string }> = [];
    let failNextWakeup = false;
    let failCancel = false;

    const wiring = createActionCardWiring({
      store,
      events,
      approvals: {
        get: async () => null,
        decide: async () => {
          throw new Error("unused");
        },
      },
      computerControl: {
        cancelHelpRequest: async (input) => {
          if (failCancel) {
            failCancel = false;
            throw new Error("Request already expired");
          }
          cancelledRequests.push(input);
        },
      },
      resolveSteerThread: async () => "thr_new_cards",
      runSteerTurn: async (input, card) => {
        if (failNextWakeup) {
          failNextWakeup = false;
          throw new Error("Transient wakeup error");
        }
        wakeups.push({ cardId: card.id, instruction: input.instruction });
        return { replyText: "Done." };
      },
      logError: (event) => loggedErrors.push(event),
    });
    const app = buildTestApp({ store, events, onResolve: wiring.onResolve });
    const resolveViaHttp = (cardId: string, body: Record<string, unknown>) =>
      app.request(`/api/action-cards/${cardId}/resolve`, {
        method: "POST",
        headers: {
          "x-test-user": "user_a",
          [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

    // 4a. Merge approve failure reopens card (reopenOnFailure: true); retry succeeds with branch/PR details
    failNextWakeup = true;
    expect(
      (await resolveViaHttp(mergeCard.id, { outcome: "approved" })).status,
    ).toBe(200);
    await Bun.sleep(25);
    expect((await store.getForOwner("user_a", mergeCard.id))?.status).toBe(
      "needs_you",
    );

    expect(
      (await resolveViaHttp(mergeCard.id, { outcome: "approved" })).status,
    ).toBe(200);
    await Bun.sleep(25);
    expect(wakeups).toHaveLength(1);
    expect(wakeups[0]!.instruction).toContain("feat/oauth-fix -> main");
    expect(wakeups[0]!.instruction).toContain(
      "https://github.com/org/repo/pull/412",
    );
    expect(wakeups[0]!.instruction).toContain("#412");

    // 4b. Merge reject wakes Bot with rejection note and does NOT reopen on wakeup failure
    const { card: mergeRejectCard } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "merge",
      status: "needs_you",
      stopReason: "decision",
      headline: "Merge billing refactor",
      summary: "Refactors invoice retries.",
      ctaLabel: "Merge branch",
      rows: [],
      preview: {
        type: "diff",
        branch: "refactor/billing",
        filesChanged: 3,
        insertions: 90,
        deletions: 45,
        files: [],
      },
    });
    expect(
      (await resolveViaHttp(mergeRejectCard.id, { outcome: "rejected" }))
        .status,
    ).toBe(200);
    await Bun.sleep(25);
    expect(wakeups).toHaveLength(2);
    expect(wakeups[1]!.instruction).toContain("refactor/billing");
    expect(wakeups[1]!.instruction).toContain("rejected/requested changes");

    // 4c. Media card: dismiss is silent; ready-status approve is silent; needs_you approve wakes Bot
    const { card: readyMediaCard } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "media",
      status: "ready",
      stopReason: "review",
      icons: ["media"],
      headline: "Generated launch banner",
      summary: "PNG export ready.",
      ctaLabel: "Acknowledge",
      rows: [],
      preview: {
        type: "media",
        items: [{ url: "/api/artifacts/art_banner/raw", alt: "Launch banner" }],
      },
    });
    const { card: dismissMediaCard } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "media",
      status: "needs_you",
      stopReason: "decision",
      icons: ["media"],
      headline: "Approve hero video",
      summary: "Review before publishing.",
      ctaLabel: "Approve video",
      rows: [],
      preview: {
        type: "media",
        items: [
          {
            url: "https://cdn.example.com/hero.mp4",
            mimeType: "video/mp4",
            alt: "Hero clip",
          },
        ],
      },
    });
    const { card: approveMediaCard } = await store.upsertCard({
      ownerUserId: "user_a",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "media",
      status: "needs_you",
      stopReason: "decision",
      icons: ["media"],
      headline: "Approve ad creatives",
      summary: "2 images ready for sign-off.",
      ctaLabel: "Publish creatives",
      rows: [],
      preview: {
        type: "media",
        items: [
          { url: "/api/artifacts/ad_1/raw", alt: "Ad 1" },
          { url: "/api/artifacts/ad_2/raw", alt: "Ad 2" },
        ],
      },
    });

    expect(
      (await resolveViaHttp(readyMediaCard.id, { outcome: "approved" })).status,
    ).toBe(200);
    expect(
      (await resolveViaHttp(dismissMediaCard.id, { outcome: "rejected" }))
        .status,
    ).toBe(200);
    await Bun.sleep(25);
    expect(wakeups).toHaveLength(2); // Both stayed silent!

    expect(
      (await resolveViaHttp(approveMediaCard.id, { outcome: "approved" }))
        .status,
    ).toBe(200);
    await Bun.sleep(25);
    expect(wakeups).toHaveLength(3);
    expect(wakeups[2]!.instruction).toContain("Approve ad creatives");
    expect(wakeups[2]!.instruction).toContain("2 media items");

    // 4d. Dismissing trigger computer-control card cancels the live browser help request
    expect(
      (await resolveViaHttp(secCard!.id, { outcome: "rejected" })).status,
    ).toBe(200);
    expect(cancelledRequests).toEqual([
      { ownerUserId: "user_a", botId: "bot_1", requestId: "req_sec_2" },
    ]);
    expect((await store.getForOwner("user_a", secCard!.id))?.status).toBe(
      "done",
    );

    // If cancelHelpRequest throws (already expired), dismiss STILL succeeds cleanly
    failCancel = true;
    const errorsBeforeCancel = loggedErrors.length;
    expect(
      (await resolveViaHttp(signCard!.id, { outcome: "rejected" })).status,
    ).toBe(200);
    expect((await store.getForOwner("user_a", signCard!.id))?.status).toBe(
      "done",
    );
    expect(loggedErrors.length).toBe(errorsBeforeCancel + 1);
  });
});
