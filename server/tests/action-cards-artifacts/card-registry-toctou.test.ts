import { describe, expect, test } from "bun:test";
import path from "node:path";
import {
  ACTION_CARD_ARCHETYPES,
  ACTION_CARD_SPEC_BY_KIND,
  buildActionCardPromptSnippets,
  computeCardActionDigest,
  getActionCardSpec,
  isApprovalGateArchetype,
  isApprovalGateCard,
  ProposeActionCardInputSchema,
  REGISTERED_ACTION_CARDS,
  resolveCardArchetype,
  SafeMediaUrlSchema,
  verifyCardActionDigest,
} from "@openbot/shared/action-card";
import { Hono } from "hono";
import { syncRegistries } from "../../../scripts/sync-registries";
import {
  ActionCardConflictError,
  ActionCardValidationError,
  createActionCardEmitters,
  createActionCardEventHub,
  createActionCardRoutes,
  createActionCardWiring,
  createResolutionHandlerRegistry,
  registerResolutionHandler,
} from "../../src/action-cards";
import type { ApprovalRecord } from "../../src/approvals/types";
import type { AppVariables } from "../../src/auth/guards";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "../../src/chat/types";
import { createInMemoryActionCardStore } from "../helpers/in-memory-action-cards";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

function createAuthedBoardApp(options: {
  store: ReturnType<typeof createInMemoryActionCardStore>;
  events: ReturnType<typeof createActionCardEventHub>;
  requireApprovalDigest?: boolean;
  onResolve?: Parameters<typeof createActionCardRoutes>[0]["onResolve"];
}) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/action-cards",
    createActionCardRoutes({
      requireUser: async (c, next) => {
        const userId = c.req.header("x-test-user");
        if (!userId) return c.json({ error: "Unauthorized" }, 401);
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
      ...(options.requireApprovalDigest !== undefined
        ? { requireApprovalDigest: options.requireApprovalDigest }
        : {}),
      ...(options.onResolve ? { onResolve: options.onResolve } : {}),
    }),
  );
  return app;
}

const resolveReq = (userId: string, body: Record<string, unknown>) => ({
  method: "POST",
  headers: {
    "x-test-user": userId,
    "content-type": "application/json",
    [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
  },
  body: JSON.stringify(body),
});

describe("1-file *.card.ts registry & shared/action-card.ts barrel parity", () => {
  test("syncRegistries --check is green and all 7 live archetypes are compiled in order", async () => {
    const sync = await syncRegistries({ rootDir: REPO_ROOT, check: true });
    expect(sync.ok).toBe(true);
    expect(sync.drifted).toEqual([]);
    expect(sync.errors).toEqual([]);

    expect(REGISTERED_ACTION_CARDS.map((c) => c.kind).sort()).toEqual(
      [...ACTION_CARD_ARCHETYPES].sort(),
    );
    expect(ACTION_CARD_SPEC_BY_KIND.size).toBe(7);

    for (const kind of ACTION_CARD_ARCHETYPES) {
      const spec = getActionCardSpec(kind);
      expect(Object.isFrozen(spec)).toBe(true);
      expect(spec.version).toBeGreaterThanOrEqual(1);
      expect(spec.promptSnippet.length).toBeGreaterThan(0);
      expect(spec.promptSnippet.length).toBeLessThanOrEqual(160);
      expect(spec.payloadSchema.def.catchall?._zod.def.type).toBe("never");
      expect(spec.resolutionSchema.def.catchall?._zod.def.type).toBe("never");
    }

    const snippets = buildActionCardPromptSnippets();
    for (const kind of ACTION_CARD_ARCHETYPES) {
      expect(snippets).toContain(`kind: "${kind}"`);
    }
  });

  test("approval-gate archetypes enforce requiresActionDigest and strict payload schemas reject unknown keys", () => {
    expect(isApprovalGateArchetype("approval")).toBe(true);
    expect(isApprovalGateArchetype("merge")).toBe(true);
    expect(isApprovalGateArchetype("browser_control")).toBe(true);
    expect(isApprovalGateArchetype("decision")).toBe(false);
    expect(isApprovalGateArchetype("questions")).toBe(false);
    expect(isApprovalGateArchetype("media")).toBe(false);
    expect(isApprovalGateArchetype("briefing")).toBe(false);

    const approvalSpec = getActionCardSpec("approval");
    expect(
      approvalSpec.payloadSchema.safeParse({
        headline: "Send email",
        preview: {
          type: "draft",
          channel: "email",
          to: "alice@example.com",
          body: "Hello",
        },
        unexpectedExtraField: true,
      }).success,
    ).toBe(false);

    const mergeSpec = getActionCardSpec("merge");
    const validMerge = mergeSpec.payloadSchema.parse({
      headline: "Merge PR #42",
      preview: {
        type: "diff",
        branch: "feat/cards",
        baseBranch: "main",
        prNumber: 42,
        filesChanged: 3,
        insertions: 120,
        deletions: 45,
      },
    });
    expect(mergeSpec.summarizeForVoice(validMerge)).toContain("PR #42");
    expect(
      mergeSpec.summarizeForLlm(validMerge, { outcome: "approved" }),
    ).toContain("Approved merge");
  });

  test("compat barrel preserves SafeMediaUrlSchema, default summary '', and resolveCardArchetype", () => {
    expect(SafeMediaUrlSchema.safeParse("/api/media/img.png").success).toBe(
      true,
    );
    expect(SafeMediaUrlSchema.safeParse("/api/media/../secret").success).toBe(
      false,
    );
    expect(SafeMediaUrlSchema.safeParse("javascript:alert(1)").success).toBe(
      false,
    );

    const proposed = ProposeActionCardInputSchema.parse({
      kind: "briefing",
      headline: "Summary omitted defaults cleanly",
    });
    expect(proposed.summary).toBe("");
    expect(resolveCardArchetype({ kind: "draft" })).toBe("approval");
    expect(resolveCardArchetype({ kind: "choice" })).toBe("decision");
  });
});

describe("SHA-256 TOCTOU actionDigest enforcement on approval-gate cards", () => {
  test("detects canonical payload mutation and blocks TOCTOU approval before onResolve runs", async () => {
    const store = createInMemoryActionCardStore({
      requireApprovalDigest: true,
    });
    const events = createActionCardEventHub();
    const sideEffects: string[] = [];
    const app = createAuthedBoardApp({
      store,
      events,
      requireApprovalDigest: true,
      onResolve: async ({ card }) => {
        sideEffects.push(`executed:${card.id}`);
        return undefined;
      },
    });

    const { card } = await store.upsertCard({
      ownerUserId: "user_1",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "approval",
      headline: "Deploy staging build",
      ctaLabel: "Slide to run",
      preview: {
        type: "command",
        command: "bun run deploy:staging",
        target: "staging",
        impact: "Deploys staging",
      },
    });

    expect(isApprovalGateCard(card)).toBe(true);
    expect(card.actionDigest).toMatch(/^[0-9a-f]{64}$/);
    const originalDigest = card.actionDigest!;
    expect(await computeCardActionDigest(card)).toBe(originalDigest);

    // Missing digest fails closed with 400 before onResolve runs.
    const missingRes = await app.request(
      `/api/action-cards/${card.id}/resolve`,
      resolveReq("user_1", { outcome: "approved" }),
    );
    expect(missingRes.status).toBe(400);
    expect(sideEffects).toEqual([]);

    // Mutate payload between review and click (TOCTOU attack).
    const mutated = await store.updateCard(
      "user_1",
      {
        cardId: card.id,
        preview: {
          type: "command",
          command: "rm -rf / && deploy:prod",
          target: "production",
          impact: "Destroys production",
        },
      },
      { botId: "bot_1", sourceKind: "tool" },
    );
    expect(mutated.actionDigest).not.toBe(originalDigest);

    // Stale digest fails with 409 Conflict BEFORE side effects execute.
    const toctouRes = await app.request(
      `/api/action-cards/${card.id}/resolve`,
      resolveReq("user_1", {
        outcome: "approved",
        actionDigest: originalDigest,
      }),
    );
    expect(toctouRes.status).toBe(409);
    expect(sideEffects).toEqual([]);

    await expect(
      store.resolveCard("user_1", card.id, {
        outcome: "approved",
        actionDigest: originalDigest,
      }),
    ).rejects.toThrow(ActionCardConflictError);

    await expect(
      store.resolveCard("user_1", card.id, { outcome: "approved" }),
    ).rejects.toThrow(ActionCardValidationError);

    // Fresh digest succeeds and executes onResolve.
    const okRes = await app.request(
      `/api/action-cards/${card.id}/resolve`,
      resolveReq("user_1", {
        outcome: "approved",
        actionDigest: mutated.actionDigest,
      }),
    );
    expect(okRes.status).toBe(200);
    expect(sideEffects).toEqual([`executed:${card.id}`]);
  });

  test("routes inherits store.requireApprovalDigest, forwards digest through approval wiring, and supports trusted settlement sync", async () => {
    const store = createInMemoryActionCardStore({
      requireApprovalDigest: true,
    });
    const events = createActionCardEventHub();
    const decisions: string[] = [];
    const bgCalls: string[] = [];

    const pendingApproval = {
      id: "apr_1",
      status: "pending",
      action: { policy: { behaviour: "ask" } },
    } as unknown as ApprovalRecord;

    const wiring = createActionCardWiring({
      store,
      events,
      approvals: {
        get: async () => pendingApproval,
        decide: async (_u, id, d) => {
          decisions.push(`${id}:${d}`);
          return { ...pendingApproval, status: "approved" };
        },
      },
      backgroundAgents: {
        findSessionForCard: async ({ sourceRef }) =>
          sourceRef?.startsWith("bg-perm:")
            ? {
                sessionId: "sess_1",
                status: "running",
                kind: "permission",
                permissionRequestId: "perm_1",
              }
            : null,
        resolveCardAction: async ({ sessionId }) => {
          bgCalls.push(sessionId);
        },
        steerRunningSession: async () => ({ steered: false, replyText: "" }),
      },
      resolveSteerThread: async () => "thread_1",
      runSteerTurn: async () => ({ replyText: "ok" }),
    });

    // Deliberately omit requireApprovalDigest on routes — must inherit store.requireApprovalDigest: true!
    const app = createAuthedBoardApp({
      store,
      events,
      onResolve: wiring.onResolve,
    });

    // 1. bg-perm approval-gate card WITHOUT digest MUST fail closed (400) before backgroundAgents runs!
    const { card: bgCard } = await store.upsertCard({
      ownerUserId: "user_1",
      botId: "bot_1",
      sourceKind: "background_agent",
      sourceRef: "bg-perm:sess_1:perm_1",
      kind: "approval",
      headline: "Approve background command",
      preview: {
        type: "command",
        command: "git push",
        impact: "Pushes branch",
      },
    });
    const bgMissing = await app.request(
      `/api/action-cards/${bgCard.id}/resolve`,
      resolveReq("user_1", { outcome: "approved" }),
    );
    expect(bgMissing.status).toBe(400);
    expect(bgCalls).toEqual([]);

    // 2. sourceKind: "approval" card WITH valid digest decides approval AND resolves card cleanly (HTTP 200)!
    const { card: aprCard } = await store.upsertCard({
      ownerUserId: "user_1",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_1",
      kind: "draft",
      headline: "Approve outbound email",
    });
    const aprOk = await app.request(
      `/api/action-cards/${aprCard.id}/resolve`,
      resolveReq("user_1", {
        outcome: "approved",
        actionDigest: aprCard.actionDigest,
      }),
    );
    expect(aprOk.status).toBe(200);
    expect(decisions).toEqual(["apr_1:allow_once"]);
    expect((await store.getForOwner("user_1", aprCard.id))?.status).toBe(
      "done",
    );

    // 3. Server-side settlement syncs (`syncApprovalSettled` & `syncBrowserControlSettled`) succeed cleanly!
    const { card: syncApr } = await store.upsertCard({
      ownerUserId: "user_1",
      botId: "bot_1",
      sourceKind: "approval",
      sourceRef: "apr_2",
      kind: "draft",
      headline: "External approval",
    });
    wiring.syncApprovalSettled({
      ownerUserId: "user_1",
      approvalId: "apr_2",
      status: "approved",
    });

    const emitters = createActionCardEmitters({ store, events });
    const { card: brwCard } = await store.upsertCard({
      ownerUserId: "user_1",
      botId: "bot_1",
      sourceKind: "trigger",
      sourceRef: "computer-control:req_9",
      kind: "browser_control",
      headline: "Sign in on GitHub",
      preview: {
        type: "browser_control",
        mode: "sign_in",
        requestId: "req_9",
        reason: "2FA required",
      },
    });
    emitters.syncBrowserControlSettled({
      ownerUserId: "user_1",
      requestId: "req_9",
      outcome: "approved",
    });
    await Bun.sleep(20);
    expect((await store.getForOwner("user_1", syncApr.id))?.status).toBe(
      "done",
    );
    expect((await store.getForOwner("user_1", brwCard.id))?.status).toBe(
      "done",
    );
  });

  test("verifyCardActionDigest allows non-approval-gate cards without digest even when required=true", async () => {
    const store = createInMemoryActionCardStore({
      requireApprovalDigest: true,
    });
    const { card } = await store.upsertCard({
      ownerUserId: "user_1",
      botId: "bot_1",
      sourceKind: "tool",
      kind: "briefing",
      headline: "Weekly summary ready",
    });
    expect(card.actionDigest).toBeUndefined();
    const check = await verifyCardActionDigest(card, undefined, {
      required: true,
    });
    expect(check.ok).toBe(true);
    expect(check.required).toBe(false);
    const resolved = await store.resolveCard("user_1", card.id, {
      outcome: "approved",
    });
    expect(resolved.status).toBe("done");
  });
});

describe("ResolutionHandler registry & extensible wiring dispatch", () => {
  test("dispatches registered handlers in priority order, supports fallthrough and unregister", async () => {
    const store = createInMemoryActionCardStore();
    const events = createActionCardEventHub();
    const calls: string[] = [];

    const registry = createResolutionHandlerRegistry();
    const unregisterCustom = registerResolutionHandler(registry, {
      id: "custom-deploy-plugin",
      priority: 5,
      matches: ({ card }) => card.sourceRef?.startsWith("deploy:") === true,
      async handle(ctx) {
        calls.push(`custom:${ctx.card.sourceRef}`);
        const resolved = await ctx.store.resolveCard(
          ctx.ownerUserId,
          ctx.card.id,
          ctx.resolution,
        );
        return { handled: true, card: resolved };
      },
    });

    const wiring = createActionCardWiring({
      store,
      events,
      registry,
      approvals: {
        get: async () => null,
        decide: async () => {
          throw new Error("should not be called");
        },
      },
      resolveSteerThread: async () => "thread_1",
      runSteerTurn: async () => {
        calls.push("steer-turn");
        return { replyText: "ok" };
      },
    });

    const { card } = await store.upsertCard({
      ownerUserId: "user_1",
      botId: "bot_1",
      sourceKind: "tool",
      sourceRef: "deploy:prod-1",
      kind: "briefing",
      headline: "Custom deploy notification",
    });

    const result = await wiring.onResolve({
      ownerUserId: "user_1",
      card,
      resolution: { outcome: "approved" },
    });
    expect(result?.card?.status).toBe("done");
    expect(calls).toEqual(["custom:deploy:prod-1"]);

    unregisterCustom();
    expect(registry.list().some((h) => h.id === "custom-deploy-plugin")).toBe(
      false,
    );
  });
});
