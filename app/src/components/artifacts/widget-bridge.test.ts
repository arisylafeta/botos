import { describe, expect, test } from "bun:test";
import { ClientError } from "@/lib/client";
import {
  createWidgetBridge,
  MAX_SEND_PAYLOAD_BYTES,
  MAX_SENDS_PER_MINUTE,
  type PostMessageTarget,
  SEND_OUTSIDE_CHANNEL_ERROR,
} from "./widget-bridge";

function createFakeWindow() {
  const posted: Array<{ message: Record<string, unknown>; origin: string }> =
    [];
  const win: PostMessageTarget = {
    postMessage(message, targetOrigin) {
      posted.push({
        message: message as Record<string, unknown>,
        origin: targetOrigin,
      });
    },
  };
  return { win, posted };
}

describe("createWidgetBridge (postMessage security & RPC routing)", () => {
  test("ignores messages with spoofed source or wrong/missing channel nonce", async () => {
    const { win, posted } = createFakeWindow();
    const attackerWin = createFakeWindow().win;
    let patchCalls = 0;

    const bridge = createWidgetBridge({
      artifactId: "art-1",
      title: "Sales CRM",
      mountNonce: "nonce-secret-1234",
      getTargetWindow: () => win,
      sync: {
        getState: () => ({ state: { ok: true }, revision: 1 }),
        patchState: async () => {
          patchCalls += 1;
          return {
            state: {},
            revision: 2,
            batchId: "b1",
            deduplicated: false,
          };
        },
      },
    });

    // Wrong source, right nonce -> ignored.
    const fromAttacker = await bridge.handleMessageEvent({
      source: attackerWin,
      data: {
        channel: "nonce-secret-1234",
        type: "supabots.state.patch",
        requestId: "req-1",
        patch: { pwned: true },
      },
    });
    expect(fromAttacker).toBe(false);

    // Right source, wrong nonce -> ignored.
    const wrongNonce = await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "wrong-nonce",
        type: "supabots.state.patch",
        requestId: "req-2",
        patch: { pwned: true },
      },
    });
    expect(wrongNonce).toBe(false);

    // Right source, missing nonce -> ignored.
    const missingNonce = await bridge.handleMessageEvent({
      source: win,
      data: {
        type: "supabots.state.get",
        requestId: "req-3",
      },
    });
    expect(missingNonce).toBe(false);

    expect(patchCalls).toBe(0);
    expect(posted).toHaveLength(0);
  });

  test("rejects supabots.send() immediately when channelId is undefined (never falls back to originChannelId)", async () => {
    const { win, posted } = createFakeWindow();
    let sendCalled = false;

    const bridge = createWidgetBridge({
      artifactId: "art-1",
      title: "Standalone Widget",
      mountNonce: "nonce-abc",
      getTargetWindow: () => win,
      channelId: undefined,
      sendToChannel: async () => {
        sendCalled = true;
      },
      sync: {
        getState: () => ({ state: {}, revision: 0 }),
        patchState: async () => ({
          state: {},
          revision: 1,
          batchId: null,
          deduplicated: false,
        }),
      },
    });

    const handled = await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "nonce-abc",
        type: "supabots.send",
        requestId: "req-send-1",
        payload: { action: "submit" },
      },
    });

    expect(handled).toBe(true);
    expect(sendCalled).toBe(false);
    expect(posted).toEqual([
      {
        origin: "*",
        message: {
          channel: "nonce-abc",
          type: "supabots.rpc.result",
          requestId: "req-send-1",
          ok: false,
          error: SEND_OUTSIDE_CHANNEL_ERROR,
          code: "NO_OPEN_CHANNEL",
        },
      },
    ]);
  });

  test("routes supabots.send() strictly to open channelId with formatting, deduplication, size cap, and rate limit", async () => {
    const { win, posted } = createFakeWindow();
    const sent: Array<{ channelId: string; text: string }> = [];
    let clock = 1_000;

    const bridge = createWidgetBridge({
      artifactId: "art-crm",
      title: 'Pipeline "Q4"',
      mountNonce: "nonce-send",
      getTargetWindow: () => win,
      channelId: "chan-open-42",
      nowMs: () => clock,
      sendToChannel: async (channelId, formatted) => {
        sent.push({ channelId, text: formatted });
      },
      sync: {
        getState: () => ({ state: {}, revision: 0 }),
        patchState: async () => ({
          state: {},
          revision: 1,
          batchId: null,
          deduplicated: false,
        }),
      },
    });

    // Valid send.
    await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "nonce-send",
        type: "supabots.send",
        requestId: "req-1",
        payload: { dealId: "d-7" },
        batchId: "batch-dup",
      },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.channelId).toBe("chan-open-42");
    expect(sent[0]?.text).toContain(
      '<artifact-send artifactId="art-crm" title="Pipeline &quot;Q4&quot;">',
    );
    expect(posted.at(-1)?.message).toMatchObject({
      requestId: "req-1",
      ok: true,
      result: { sent: true, deduplicated: false, channelId: "chan-open-42" },
    });

    // Duplicate batchId is deduplicated without calling sendToChannel again.
    await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "nonce-send",
        type: "supabots.send",
        requestId: "req-2",
        payload: { dealId: "d-7" },
        batchId: "batch-dup",
      },
    });
    expect(sent).toHaveLength(1);
    expect(posted.at(-1)?.message).toMatchObject({
      requestId: "req-2",
      ok: true,
      result: { sent: true, deduplicated: true, channelId: "chan-open-42" },
    });

    // Oversized payload (> 64 KiB) is rejected.
    await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "nonce-send",
        type: "supabots.send",
        requestId: "req-big",
        payload: "x".repeat(MAX_SEND_PAYLOAD_BYTES + 1),
        batchId: "batch-big",
      },
    });
    expect(posted.at(-1)?.message).toMatchObject({
      requestId: "req-big",
      ok: false,
      code: "PAYLOAD_TOO_LARGE",
    });

    // Exhaust remaining rate limit (already 1 sent in window).
    for (let i = 1; i < MAX_SENDS_PER_MINUTE; i += 1) {
      clock += 100;
      await bridge.handleMessageEvent({
        source: win,
        data: {
          channel: "nonce-send",
          type: "supabots.send",
          requestId: `req-rate-${i}`,
          payload: `msg-${i}`,
          batchId: `batch-rate-${i}`,
        },
      });
    }
    expect(sent).toHaveLength(MAX_SENDS_PER_MINUTE);

    // 11th send inside 60s window is rate-limited.
    await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "nonce-send",
        type: "supabots.send",
        requestId: "req-rate-over",
        payload: "too-many",
        batchId: "batch-rate-over",
      },
    });
    expect(posted.at(-1)?.message).toMatchObject({
      requestId: "req-rate-over",
      ok: false,
      code: "RATE_LIMITED",
    });
  });

  test("routes ready, state, db (including 409 conflict current record), and deduplicated error reports", async () => {
    const { win, posted } = createFakeWindow();
    const reportedErrors: Array<{ message: string; source?: string | null }> =
      [];
    let clock = 5_000;

    const currentRecord = {
      id: "rec-1",
      artifactId: "art-1",
      collectionName: "deals",
      data: { stage: "won" },
      revision: 3,
      createdBy: "user-1",
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
    };

    const bridge = createWidgetBridge({
      artifactId: "art-1",
      title: "CRM",
      mountNonce: "nonce-xyz",
      getTargetWindow: () => win,
      nowMs: () => clock,
      sync: {
        getState: () => ({ state: { tab: "board" }, revision: 2 }),
        patchState: async (patch, batchId) => ({
          state: { tab: "board", ...patch },
          revision: 3,
          batchId: batchId ?? null,
          deduplicated: false,
        }),
      },
      api: {
        listRecords: async () => ({
          records: [currentRecord],
          nextCursor: null,
        }),
        updateRecord: async () => {
          throw new ClientError("Revision conflict", 409, undefined, {
            error: "Revision conflict",
            current: currentRecord,
          });
        },
        reportError: async (_id, err) => {
          reportedErrors.push({ message: err.message, source: err.source });
          return { errors: [], count: reportedErrors.length };
        },
      },
    });

    // ready -> parent pushes current state update.
    await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "nonce-xyz",
        type: "supabots.ready",
        artifactId: "art-1",
        version: 1,
      },
    });
    expect(posted.at(-1)?.message).toEqual({
      channel: "nonce-xyz",
      type: "supabots.state.update",
      state: { tab: "board" },
      revision: 2,
    });

    // state.patch -> calls sync.patchState and replies ok.
    await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "nonce-xyz",
        type: "supabots.state.patch",
        requestId: "req-patch",
        patch: { filter: "open" },
        batchId: "b-1",
      },
    });
    expect(posted.at(-1)?.message).toMatchObject({
      channel: "nonce-xyz",
      type: "supabots.rpc.result",
      requestId: "req-patch",
      ok: true,
      result: {
        state: { tab: "board", filter: "open" },
        revision: 3,
        batchId: "b-1",
      },
    });

    // db.list -> returns records.
    await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "nonce-xyz",
        type: "supabots.db.list",
        requestId: "req-list",
        collection: "deals",
        options: { filter: { stage: "won" }, limit: 20 },
      },
    });
    expect(posted.at(-1)?.message).toMatchObject({
      requestId: "req-list",
      ok: true,
      result: { records: [currentRecord], nextCursor: null },
    });

    // db.update 409 Conflict -> forwards `code: "CONFLICT"` and `current` record.
    await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "nonce-xyz",
        type: "supabots.db.update",
        requestId: "req-upd",
        collection: "deals",
        recordId: "rec-1",
        data: { stage: "lost" },
        baseRevision: 1,
        merge: true,
      },
    });
    expect(posted.at(-1)?.message).toEqual({
      channel: "nonce-xyz",
      type: "supabots.rpc.result",
      requestId: "req-upd",
      ok: false,
      error: "Revision conflict",
      code: "CONFLICT",
      current: currentRecord,
    });

    // supabots.error -> deduplicates identical error within 30s window.
    await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "nonce-xyz",
        type: "supabots.error",
        error: {
          message: "ReferenceError: foo",
          line: 12,
          col: 4,
          source: "window.onerror",
        },
      },
    });
    await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "nonce-xyz",
        type: "supabots.error",
        error: {
          message: "ReferenceError: foo",
          line: 12,
          col: 4,
          source: "window.onerror",
        },
      },
    });
    expect(reportedErrors).toHaveLength(1);

    // After 30s window, same error can be reported again.
    clock += 31_000;
    await bridge.handleMessageEvent({
      source: win,
      data: {
        channel: "nonce-xyz",
        type: "supabots.error",
        error: {
          message: "ReferenceError: foo",
          line: 12,
          col: 4,
          source: "window.onerror",
        },
      },
    });
    expect(reportedErrors).toHaveLength(2);
  });
});
