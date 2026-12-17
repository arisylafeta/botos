import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import * as z from "../../../app/src/lib/api/generated/index.zod";
import { loadConfig } from "../../src/config";
import { createV2Routes } from "../../src/v2";
import { testEnvironment } from "../support/environment";
import {
  ADMIN,
  assertProblem,
  createExtensionHarness,
  expectSchema,
  MEMBER,
  ORG,
} from "./support/extension-harness";

/**
 * `/api/v2` Capabilities, Approvals, Approval rules, Boundaries and Network policies
 * (server/src/v2/capabilities.ts).
 *
 * Two shapes:
 * - an adapter mounted over a scripted v1 (`v1Fetch` fake) checks each operation reaches the right v1
 *   route with the right body, and maps the answer into the generated zod envelope;
 * - the real `createApp` with no enterprise controls, approvals or computer checks the degraded
 *   answers: empty pages and defaults to read, clean refusals to write.
 */

type V1Call = { method: string; path: string; search: string; body: unknown };
type V1Handler = (call: V1Call) => Response | undefined;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const unmounted = () =>
  new Response("404 Not Found", {
    status: 404,
    headers: { "content-type": "text/plain" },
  });

function createAdapter(handler: V1Handler, as: "admin" | "member" = "admin") {
  const calls: V1Call[] = [];
  const user = as === "admin" ? ADMIN : MEMBER;
  const app = new Hono();
  app.route(
    "/api/v2",
    createV2Routes({
      config: loadConfig(testEnvironment()),
      requireUser: async (c, next) => {
        c.set("actor", {
          id: user.id,
          email: user.email,
          name: user.name,
          role: as === "admin" ? "admin" : "user",
        });
        return next();
      },
      v1Fetch: async (request) => {
        const url = new URL(request.url);
        const text = await request.text();
        const call = {
          method: request.method,
          path: url.pathname,
          search: url.search,
          body: text ? JSON.parse(text) : undefined,
        };
        calls.push(call);
        return handler(call) ?? unmounted();
      },
    }),
  );
  const call = (method: string, path: string, body?: unknown) =>
    app.request(`${ORG}${path}`, {
      method,
      ...(body !== undefined
        ? {
            body: JSON.stringify(body),
            headers: { "content-type": "application/json" },
          }
        : {}),
    });
  return { call, calls };
}

const CREATED = "2026-01-01T00:00:00.000Z";

const v1Overview = {
  capabilities: [
    {
      capability: "useBots",
      title: "Use Bots",
      description: "Talk to Bots.",
      default: true,
      organization: null,
      roles: { user: false, admin: true },
      groups: { engineering: true },
    },
  ],
  network: [
    {
      scopeKind: "group",
      scopeId: "engineering",
      mode: "allowlist_only",
      rules: [{ type: "domain", value: "github.com" }],
      locked: false,
      updatedBy: ADMIN.email,
      updatedAt: CREATED,
    },
    {
      scopeKind: "organization",
      scopeId: "",
      mode: "defaults_plus_allowlist",
      rules: [],
      locked: true,
      updatedBy: null,
      updatedAt: CREATED,
    },
  ],
};

const approval = {
  id: "appr-1",
  ownerUserId: ADMIN.id,
  status: "pending",
  decision: null,
  result: null,
  createdAt: CREATED,
  decidedAt: null,
  consumedAt: null,
  completedAt: null,
  action: {
    botId: "bot-1",
    toolRef: "gmail.send",
    effect: "send",
    scope: "*",
    threadId: "thread-1",
    toolCallId: "call-1",
  },
};

const personRule = {
  id: "rule-1",
  ownerUserId: ADMIN.id,
  botId: "*",
  toolRef: "gmail.send",
  effect: "*",
  scope: "*",
  behaviour: "ask",
  revokedAt: null,
  createdAt: CREATED,
};

const teamRule = {
  id: "team-1",
  botId: "*",
  toolRef: "github.*",
  effect: "*",
  scope: "*",
  behaviour: "allow",
  createdBy: ADMIN.email,
  revokedAt: null,
  createdAt: CREATED,
};

const inbox = {
  enabled: true,
  requests: [approval],
  rules: [personRule, { ...personRule, id: "rule-old", revokedAt: CREATED }],
  teamRules: [teamRule],
  conversationGrants: [
    {
      id: "grant-1",
      threadId: "thread-1",
      botId: "bot-1",
      toolRef: "gmail.send",
      effect: "send",
      scope: "*",
      createdAt: CREATED,
    },
  ],
  preferences: { enabled: true, autoReview: false, hostCommands: "allow" },
  team: {
    enforceAutoReview: false,
    customRulesEnabled: true,
    hostCommandsCap: "ask",
    actionKinds: { payments: "ask" },
  },
  hostCommands: "ask",
  questions: [
    {
      id: "q-1",
      botId: "bot-1",
      conversationBotId: "bot-1",
      threadId: "thread-1",
      question: "Which repo?",
      createdAt: CREATED,
    },
  ],
};

describe("API v2 Capabilities — permission switches", () => {
  test("GET /capabilities maps v1 rows (user role → member) into ListCapabilitiesResponse", async () => {
    const { call } = createAdapter((v1) =>
      v1.path === "/api/admin/enterprise" ? json(v1Overview) : undefined,
    );
    const body = await expectSchema<{
      capabilities: Array<Record<string, unknown>>;
    }>(await call("GET", "/capabilities"), z.ListCapabilitiesResponse);
    expect(body.capabilities[0]).toMatchObject({
      id: "useBots",
      roles: { member: false, admin: true },
      groups: { engineering: true },
    });
  });

  test("GET /capabilities answers every default where no enterprise controls are installed", async () => {
    const { call } = createExtensionHarness();
    const body = await expectSchema<{ capabilities: unknown[] }>(
      await call("GET", "/capabilities"),
      z.ListCapabilitiesResponse,
    );
    expect(body.capabilities.length).toBeGreaterThan(5);
  });

  test("a member is refused the switches with a 403 problem", async () => {
    const { call } = createExtensionHarness({ as: "member" });
    await assertProblem(await call("GET", "/capabilities"), 403, "admin_only");
    await assertProblem(
      await call("POST", "/capabilities/translate", { text: "x" }),
      403,
      "admin_only",
    );
    await assertProblem(
      await call("POST", "/capabilities/batch-update", { changes: [] }),
      403,
      "admin_only",
    );
  });

  test("POST /capabilities/translate delegates to v1 and maps role scopes", async () => {
    const { call, calls } = createAdapter((v1) =>
      v1.path === "/api/admin/enterprise/capabilities/translate"
        ? json({
            changes: [
              {
                scopeKind: "role",
                scopeId: "user",
                capability: "cloudBrowser",
                allowed: false,
              },
            ],
            summary: "Members lose the cloud browser.",
            explanation: null,
            check: { ok: true },
            warning: null,
          })
        : undefined,
    );
    const body = await expectSchema<{ changes: Array<{ scopeId: string }> }>(
      await call("POST", "/capabilities/translate", {
        text: "Members may not use the cloud browser",
      }),
      z.TranslateCapabilityChangesResponse,
    );
    expect(body.changes[0]?.scopeId).toBe("member");
    expect(calls[0]?.body).toEqual({
      text: "Members may not use the cloud browser",
    });
  });

  test("POST /capabilities/preview sends v1 roles and maps people back", async () => {
    const { call, calls } = createAdapter((v1) =>
      v1.path === "/api/admin/enterprise/capabilities/preview"
        ? json({
            check: { ok: true },
            people: [
              {
                id: MEMBER.id,
                email: MEMBER.email,
                name: MEMBER.name,
                role: "user",
                groups: [],
                capabilities: [],
              },
            ],
            counts: {
              people: 1,
              losing: 0,
              gaining: 0,
              keeping: 0,
              unchanged: 1,
            },
            activity: { days: 30, unmapped: [] },
            warning: null,
          })
        : undefined,
    );
    const body = await expectSchema<{ people: Array<{ role: string }> }>(
      await call("POST", "/capabilities/preview", {
        changes: [
          {
            scopeKind: "role",
            scopeId: "member",
            capability: "useBots",
            allowed: true,
          },
        ],
      }),
      z.PreviewCapabilityChangesResponse,
    );
    expect(body.people[0]?.role).toBe("member");
    expect(calls[0]?.body).toEqual({
      changes: [
        {
          scopeKind: "role",
          scopeId: "user",
          capability: "useBots",
          allowed: true,
        },
      ],
    });
  });

  test("POST /capabilities/batch-update saves through v1 batch", async () => {
    const { call, calls } = createAdapter((v1) =>
      v1.path === "/api/admin/enterprise/capabilities/batch"
        ? json({
            saved: [
              {
                scopeKind: "organization",
                scopeId: "",
                capability: "proactive",
                allowed: false,
              },
            ],
          })
        : undefined,
    );
    const body = await expectSchema<{ saved: unknown[] }>(
      await call("POST", "/capabilities/batch-update", {
        changes: [
          {
            scopeKind: "organization",
            capability: "proactive",
            allowed: false,
          },
        ],
        authoring: { source: "english", text: "Turn check-ins off" },
      }),
      z.BatchUpdateCapabilitiesResponse,
    );
    expect(body.saved).toEqual([
      { scopeKind: "organization", capability: "proactive", allowed: false },
    ]);
    expect(calls[0]?.method).toBe("POST");
  });

  test("v1 refusals keep their status as RFC-9457 problems", async () => {
    const { call } = createAdapter((v1) =>
      v1.path === "/api/admin/enterprise/capabilities/batch"
        ? json(
            { error: "Nobody is in that group.", problems: [{ row: 0 }] },
            400,
          )
        : undefined,
    );
    const body = await assertProblem(
      await call("POST", "/capabilities/batch-update", {
        changes: [
          {
            scopeKind: "group",
            scopeId: "ghost",
            capability: "useBots",
            allowed: true,
          },
        ],
      }),
      400,
    );
    expect(body.detail).toBe("Nobody is in that group.");
    expect(body.problems).toEqual([{ row: 0 }]);
  });

  test("translate without enterprise controls is a 503 problem, never a 404", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(
      await call("POST", "/capabilities/translate", { text: "x" }),
      503,
    );
  });

  test("PATCH /capabilities/:id writes each level as one batch and answers the switch", async () => {
    const { call, calls } = createAdapter((v1) => {
      if (v1.path === "/api/admin/enterprise/capabilities/batch")
        return json({ saved: [] });
      if (v1.path === "/api/admin/enterprise") return json(v1Overview);
      return undefined;
    });
    await expectSchema(
      await call("PATCH", "/capabilities/useBots", {
        organization: true,
        roles: { member: false },
      }),
      z.UpdateCapabilityResponse,
    );
    expect(calls[0]?.body).toEqual({
      changes: [
        { scopeKind: "organization", capability: "useBots", allowed: true },
        {
          scopeKind: "role",
          scopeId: "user",
          capability: "useBots",
          allowed: false,
        },
      ],
    });
  });

  test("PATCH /capabilities/:id on an unknown switch is a 404 problem", async () => {
    const { call } = createAdapter(() => undefined);
    await assertProblem(
      await call("PATCH", "/capabilities/flying", { organization: true }),
      404,
      "capability_not_found",
    );
  });

  test("GET /people/me/capabilities answers defaults, unenforced, without controls", async () => {
    const { call } = createExtensionHarness({ as: "member" });
    const body = await expectSchema<{ enforced: boolean }>(
      await call("GET", "/people/me/capabilities"),
      z.GetPersonCapabilitiesResponse,
    );
    expect(body.enforced).toBe(false);
  });

  test("a member reading somebody else's permissions is refused", async () => {
    const { call } = createExtensionHarness({ as: "member" });
    await assertProblem(
      await call("GET", `/people/${ADMIN.id}/capabilities`),
      403,
      "admin_only",
    );
  });
});

describe("API v2 Network policies", () => {
  test("GET /network-policies lists the organization first with v2 ids", async () => {
    const { call } = createAdapter((v1) =>
      v1.path === "/api/admin/enterprise" ? json(v1Overview) : undefined,
    );
    const body = await expectSchema<{
      networkPolicies: Array<{ id: string }>;
    }>(await call("GET", "/network-policies"), z.ListNetworkPoliciesResponse);
    expect(body.networkPolicies.map((policy) => policy.id)).toEqual([
      "organization",
      "group:engineering",
    ]);
  });

  test("GET /network-policies is an empty page without controls", async () => {
    const { call } = createExtensionHarness();
    const body = await expectSchema(
      await call("GET", "/network-policies"),
      z.ListNetworkPoliciesResponse,
    );
    expect(body).toEqual({ networkPolicies: [], nextCursor: null });
  });

  test("PUT /network-policies/group:<name> saves through v1 and answers the policy", async () => {
    const { call, calls } = createAdapter((v1) => {
      if (v1.path === "/api/admin/enterprise/network" && v1.method === "PUT")
        return json({ saved: v1.body });
      if (v1.path === "/api/admin/enterprise") return json(v1Overview);
      return undefined;
    });
    const body = await expectSchema<{ id: string }>(
      await call("PUT", "/network-policies/group:engineering", {
        mode: "allowlist_only",
        rules: [{ type: "domain", value: "github.com" }],
        locked: false,
      }),
      z.ReplaceNetworkPolicyResponse,
    );
    expect(body.id).toBe("group:engineering");
    expect(calls[0]?.body).toMatchObject({
      scopeKind: "group",
      scopeId: "engineering",
      mode: "allowlist_only",
    });
  });

  test("DELETE /network-policies/:id answers 204, and 404 for one never set", async () => {
    let removed = true;
    const { call, calls } = createAdapter((v1) =>
      v1.path === "/api/admin/enterprise/network/group"
        ? json({ removed })
        : undefined,
    );
    const ok = await call("DELETE", "/network-policies/group:engineering");
    expect(ok.status).toBe(204);
    expect(calls[0]?.search).toBe("?group=engineering");
    removed = false;
    await assertProblem(
      await call("DELETE", "/network-policies/group:engineering"),
      404,
      "network_policy_not_found",
    );
  });

  test("POST /network-policies/replay unwraps the v1 report", async () => {
    const report = {
      scanned: 3,
      covered: 3,
      wouldBlock: 1,
      wouldAllow: 0,
      undecided: 0,
      unchanged: 2,
      hosts: [],
      sites: 2,
    };
    const { call } = createAdapter((v1) =>
      v1.path === "/api/admin/enterprise/network/replay"
        ? json({ report })
        : undefined,
    );
    const body = await expectSchema(
      await call("POST", "/network-policies/replay", {
        scopeKind: "organization",
        mode: "allowlist_only",
        rules: [],
        locked: false,
      }),
      z.ReplayNetworkPolicyResponse,
    );
    expect(body).toEqual(report);
  });
});

describe("API v2 Boundaries", () => {
  test("GET /boundaries reads the computer policy with labels", async () => {
    const { call } = createAdapter((v1) =>
      v1.path === "/api/computers/policy"
        ? json({
            policy: { mode: "dry-run", deny: ["false"], allow: ["true"] },
          })
        : undefined,
    );
    const body = await expectSchema(
      await call("GET", "/boundaries"),
      z.GetBoundariesResponse,
    );
    expect(body).toEqual({
      mode: "dry-run",
      deny: ["false"],
      allow: ["true"],
      labels: {},
    });
  });

  test("GET /boundaries without a computer answers the default boundary", async () => {
    const { call } = createExtensionHarness();
    const body = await expectSchema(
      await call("GET", "/boundaries"),
      z.GetBoundariesResponse,
    );
    expect(body).toMatchObject({ mode: "enforce", deny: [], allow: ["true"] });
  });

  test("PUT /boundaries without a computer is a 503 problem", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(
      await call("PUT", "/boundaries", {
        mode: "enforce",
        deny: [],
        allow: [],
      }),
      503,
      "computers_unavailable",
    );
  });

  test("POST /boundaries/replay sends { policy, limit } to v1 dry-run and unwraps the report", async () => {
    const report = {
      scanned: 0,
      wouldRefuse: 0,
      wouldAllow: 0,
      unchanged: 0,
      changes: [],
    };
    const { call, calls } = createAdapter((v1) =>
      v1.path === "/api/computers/policy-dry-run"
        ? json({ report })
        : undefined,
    );
    const body = await expectSchema(
      await call("POST", "/boundaries/replay", {
        boundaries: { mode: "enforce", deny: [], allow: ["true"] },
        limit: 50,
      }),
      z.ReplayBoundariesResponse,
    );
    expect(body).toEqual(report);
    expect(calls[0]?.body).toEqual({
      policy: { mode: "enforce", deny: [], allow: ["true"] },
      limit: 50,
    });
  });

  test("a member is refused the boundaries", async () => {
    const { call } = createExtensionHarness({ as: "member" });
    await assertProblem(await call("GET", "/boundaries"), 403, "admin_only");
  });
});

describe("API v2 Approvals — the person's own", () => {
  const inboxAdapter = (extra: V1Handler = () => undefined) =>
    createAdapter((v1) =>
      v1.path === "/api/approvals" && v1.method === "GET"
        ? json(inbox)
        : extra(v1),
    );

  test("GET /people/me/approvals, questions, conversation grants and rules read the inbox", async () => {
    const { call } = inboxAdapter();
    const approvals = await expectSchema<{ approvals: unknown[] }>(
      await call("GET", "/people/me/approvals"),
      z.ListApprovalsResponse,
    );
    expect(approvals.approvals).toHaveLength(1);
    await expectSchema(
      await call("GET", "/people/me/questions"),
      z.ListQuestionsResponse,
    );
    await expectSchema(
      await call("GET", "/people/me/conversation-grants"),
      z.ListConversationGrantsResponse,
    );
    const rules = await expectSchema<{ approvalRules: Array<{ id: string }> }>(
      await call("GET", "/people/me/approval-rules"),
      z.ListPersonApprovalRulesResponse,
    );
    expect(rules.approvalRules.map((rule) => rule.id)).toEqual(["rule-1"]);
    const preferences = await expectSchema(
      await call("GET", "/people/me/approval-preferences"),
      z.GetApprovalPreferencesResponse,
    );
    expect(preferences).toEqual({
      enabled: true,
      autoReview: false,
      hostCommands: "allow",
      effectiveHostCommands: "ask",
    });
  });

  test("POST decide delegates to v1 decision and answers the decided approval", async () => {
    const { call, calls } = inboxAdapter((v1) =>
      v1.path === "/api/approvals/appr-1/decision"
        ? json({ id: "appr-1", status: "approved" })
        : undefined,
    );
    await expectSchema(
      await call("POST", "/people/me/approvals/appr-1/decide", {
        decision: "allow_once",
      }),
      z.DecideApprovalResponse,
    );
    expect(calls[0]?.body).toEqual({ decision: "allow_once" });
  });

  test("respond maps continueHere; dismiss and deletes answer 204", async () => {
    const { call } = createAdapter((v1) => {
      if (v1.path === "/api/approvals/questions/q-1/respond")
        return json({ id: "q-1", queued: true });
      if (v1.path === "/api/approvals/questions/q-1/dismiss")
        return json({ id: "q-1", dismissed: true });
      if (v1.method === "DELETE") return json({ revoked: true });
      return undefined;
    });
    const body = await expectSchema(
      await call("POST", "/people/me/questions/q-1/respond", {
        response: "openbot",
      }),
      z.RespondToQuestionResponse,
    );
    expect(body).toEqual({ id: "q-1", continueHere: false });
    expect(
      (await call("POST", "/people/me/questions/q-1/dismiss")).status,
    ).toBe(204);
    expect(
      (await call("DELETE", "/people/me/approval-rules/rule-1")).status,
    ).toBe(204);
    expect(
      (await call("DELETE", "/people/me/conversation-grants/grant-1")).status,
    ).toBe(204);
  });

  test("POST /people/me/approval-rules answers 201 with the rule", async () => {
    const { call } = createAdapter((v1) =>
      v1.path === "/api/approvals/rules"
        ? json({ rule: personRule }, 201)
        : undefined,
    );
    await expectSchema(
      await call("POST", "/people/me/approval-rules", {
        botId: "*",
        toolRef: "gmail.send",
        effect: "*",
        scope: "*",
        behaviour: "ask",
      }),
      z.CreatePersonApprovalRuleResponse,
      201,
    );
  });

  test("computer-steps maps v1 waiting and done answers", async () => {
    let waiting = true;
    const { call, calls } = createAdapter((v1) =>
      v1.path === "/api/approvals/computer/bot-1"
        ? waiting
          ? json(
              { waiting: true, approvalId: "appr-9", reason: "Asks first." },
              202,
            )
          : json({ result: { ok: true } })
        : undefined,
    );
    const conversation = {
      runId: "r",
      threadId: "t",
      toolCallId: "c",
      toolName: "computer_click",
      messages: [],
      context: [],
    };
    const first = await expectSchema(
      await call("POST", "/people/me/computer-steps", {
        botId: "bot-1",
        conversation,
      }),
      z.RunComputerStepResponse,
    );
    expect(first).toEqual({
      outcome: "waiting",
      approvalId: "appr-9",
      reason: "Asks first.",
    });
    expect(calls[0]?.body).toEqual(conversation);
    waiting = false;
    const second = await expectSchema(
      await call("POST", "/people/me/computer-steps", {
        botId: "bot-1",
        conversation,
      }),
      z.RunComputerStepResponse,
    );
    expect(second).toEqual({ outcome: "done", result: { ok: true } });
  });

  test("another person's approvals are refused with forbidden_person_scope", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(
      await call("GET", `/people/${MEMBER.id}/approvals`),
      403,
      "forbidden_person_scope",
    );
  });

  test("without approvals configured, reads are empty and writes are a 503 problem", async () => {
    const { call } = createExtensionHarness();
    const approvals = await expectSchema(
      await call("GET", "/people/me/approvals"),
      z.ListApprovalsResponse,
    );
    expect(approvals).toEqual({ approvals: [], nextCursor: null });
    const mode = await expectSchema(
      await call("GET", "/people/me/approval-modes/thread-1"),
      z.GetApprovalModeResponse,
    );
    expect(mode).toEqual({ asksEveryStep: false });
    await assertProblem(
      await call("POST", "/people/me/approvals/appr-1/decide", {
        decision: "deny",
      }),
      503,
      "approvals_unavailable",
    );
  });
});

describe("API v2 Approval rules & settings — the organization's", () => {
  test("GET /approval-settings and /approval-rules read the inbox for any member", async () => {
    const { call } = createAdapter(
      (v1) => (v1.path === "/api/approvals" ? json(inbox) : undefined),
      "member",
    );
    const settings = await expectSchema(
      await call("GET", "/approval-settings"),
      z.GetApprovalSettingsResponse,
    );
    expect(settings).toMatchObject({
      hostCommandsCap: "ask",
      actionKinds: { payments: "ask" },
    });
    await expectSchema(
      await call("GET", "/approval-rules"),
      z.ListApprovalRulesResponse,
    );
  });

  test("approval settings and rules default where approvals are not configured", async () => {
    const { call } = createExtensionHarness({ as: "member" });
    await expectSchema(
      await call("GET", "/approval-settings"),
      z.GetApprovalSettingsResponse,
    );
    const rules = await expectSchema(
      await call("GET", "/approval-rules"),
      z.ListApprovalRulesResponse,
    );
    expect(rules).toEqual({ approvalRules: [], nextCursor: null });
  });

  test("writes to the organization's rules are admin only", async () => {
    const { call } = createExtensionHarness({ as: "member" });
    await assertProblem(
      await call("POST", "/approval-rules", { toolRef: "x", behaviour: "ask" }),
      403,
      "admin_only",
    );
    await assertProblem(
      await call("PATCH", "/approval-settings", { enforceAutoReview: true }),
      403,
      "admin_only",
    );
  });

  test("create, batch-create, replay and translate reach the v1 team-rule routes", async () => {
    const { call, calls } = createAdapter((v1) => {
      if (v1.path === "/api/approvals/team/rules" && v1.method === "POST")
        return json({ rule: teamRule }, 201);
      if (v1.path === "/api/approvals/team/rules/batch")
        return json({ rules: [teamRule] }, 201);
      if (v1.path === "/api/approvals/team/rules/backtest")
        return json({
          check: { ok: true },
          warning: null,
          report: {
            scanned: 0,
            matched: 0,
            changed: 0,
            removedAsks: 0,
            removedDenied: 0,
            addedAsks: 0,
            fixed: 0,
            changes: [],
          },
        });
      if (v1.path === "/api/approvals/team/rules/translate")
        return json({
          rules: [],
          summary: null,
          explanation: null,
          check: { ok: true },
          warning: null,
        });
      return undefined;
    });
    const rule = {
      botId: "*",
      toolRef: "github.*",
      effect: "*",
      scope: "*",
      behaviour: "allow",
    };
    await expectSchema(
      await call("POST", "/approval-rules", rule),
      z.CreateApprovalRuleResponse,
      201,
    );
    await expectSchema(
      await call("POST", "/approval-rules/batch-create", { rules: [rule] }),
      z.BatchCreateApprovalRulesResponse,
      201,
    );
    await expectSchema(
      await call("POST", "/approval-rules/replay", { rules: [rule] }),
      z.ReplayApprovalRulesResponse,
    );
    await expectSchema(
      await call("POST", "/approval-rules/translate", { text: "Allow GitHub" }),
      z.TranslateApprovalRulesResponse,
    );
    expect(calls.map((c) => c.path)).toEqual([
      "/api/approvals/team/rules",
      "/api/approvals/team/rules/batch",
      "/api/approvals/team/rules/backtest",
      "/api/approvals/team/rules/translate",
    ]);
  });
});
