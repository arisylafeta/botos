import { describe, expect, test } from "bun:test";
import {
  AskAuditEventsResponse,
  AskWhatIfResponse,
  CheckReviewerGuidanceResponse,
  CheckWhatIfResponse,
  CreateIdentityProviderResponse,
  ExplainAuditEventResponse,
  GetAuditEventVocabularyResponse,
  GetReviewerGuidanceReplaySampleResponse,
  GetReviewerGuidanceResponse,
  GetTeamBotResponse,
  GetWhatIfVocabularyResponse,
  ListAuditEventsResponse,
  ListIdentityProvidersResponse,
  ListTeamBotsResponse,
  ListTeamsResponse,
  AssignTeamBotResponse,
  PublishTeamBotResponse,
  ReplaceReviewerGuidanceResponse,
  ReplayReviewerGuidanceResponse,
} from "../../../app/src/lib/api/generated/index.zod";
import {
  ADMIN,
  assertProblem,
  createExtensionHarness,
  expectSchema,
  MEMBER,
} from "./support/extension-harness";

const SAMPLE_EVENT_ID = "0b8f3a52-5d0e-4f5c-9a43-1c2b6c3e9f10";

const SAMPLE_AUDIT_EVENT = {
  id: SAMPLE_EVENT_ID,
  actorUserId: ADMIN.id,
  initiatorKind: "person",
  initiatorId: null,
  eventType: "mcp.call_succeeded",
  targetType: "mcp_tool",
  targetId: "gmail/list_emails",
  payload: {
    bot: "bot-1",
    actor: ADMIN.id,
    server: "gmail",
    tool: "list_emails",
    effect: "read",
  },
  createdAt: "2026-11-14T09:12:44.501Z",
};

function createDelegationHarness(as: "admin" | "member" | null = "admin") {
  const calls: string[] = [];
  const authBodies: Record<string, unknown>[] = [];
  let guidanceText: string | null = "Ask before deleting deals.";
  const providers = [
    {
      providerId: "acme-okta",
      issuer: "https://acme.okta.com",
      domain: "acme.com",
      protocol: "saml" as const,
      registeredBy: ADMIN.id,
    },
  ];
  const teamBotRow = {
    id: "bot-1",
    name: "Research Bot",
    title: "Research",
    roleDescription: "Finds answers for the team.",
    mine: true,
    audience: "team" as "team" | "people",
    publishedAt: "2026-11-14T09:00:00.000Z",
    assigned: false,
    visibleToTeam: true,
    people: [] as string[],
    groups: [] as string[],
    assignments: ["engineering"],
  };
  let published = true;

  const auditReader = {
    list: async (query: Record<string, unknown>) => {
      calls.push(`auditReader.list:${JSON.stringify(query)}`);
      return {
        events: [SAMPLE_AUDIT_EVENT],
        nextCursor: "cursor_abc",
      };
    },
  };

  const identityProviders = {
    list: async () => {
      calls.push("identityProviders.list");
      return [...providers];
    },
    remove: async (providerId: string) => {
      calls.push(`identityProviders.remove:${providerId}`);
      const index = providers.findIndex((p) => p.providerId === providerId);
      if (index === -1) return false;
      providers.splice(index, 1);
      return true;
    },
  };

  const user = as === "member" ? MEMBER : as === "admin" ? ADMIN : null;
  const auth = {
    handler: async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname === "/api/auth/sso/register") {
        const body = (await request.json()) as Record<string, unknown>;
        authBodies.push(body);
        calls.push(`auth.sso.register:${String(body.providerId)}`);
        return new Response(
          JSON.stringify({
            providerId: body.providerId,
            issuer: body.issuer,
            domain: body.domain,
            userId: user?.id ?? null,
            oidcConfig: body.oidcConfig
              ? {
                  ...(body.oidcConfig as Record<string, unknown>),
                  clientSecret: "super-secret-must-not-leak",
                }
              : null,
            samlConfig: body.samlConfig ?? null,
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response(null, { status: 204 });
    },
    api: { getSession: async () => (user ? { user } : null) },
  };

  const approvals = {
    store: {
      rules: async () => [],
      policy: {
        reviewerGuidance: async () => guidanceText,
        setReviewerGuidance: async (
          _actorId: string,
          input: { text: string | null },
        ) => {
          calls.push(`guidance.set:${input.text === null ? "null" : "text"}`);
          guidanceText = input.text ? input.text.trim() : null;
          return guidanceText;
        },
        recentRequests: async () => [],
        teamRules: async () => [],
        teamSettings: async () => ({ customRulesEnabled: false }),
      },
    },
    reviewer: async () => ({
      verdict: "proceed" as const,
      reason: "Routine read.",
    }),
  };

  const boundaryWriter = async () =>
    JSON.stringify({
      kind: "guidance",
      summary: "Asks before deleting deals.",
      explanation: "The reviewer will ask before any delete.",
    });

  const auditQuestions = {
    complete: async (
      _prompt: string,
      _signal?: AbortSignal,
      opts?: { schema?: { name?: string } },
    ) => {
      if (opts?.schema?.name === "audit_filters_reading") {
        return JSON.stringify({
          reading: "App calls by Research Bot.",
        });
      }
      return JSON.stringify({
        notes: "Filter by bot.",
        answerable: "yes",
        unanswered: "",
        eventTypes: [],
        bot: "bot-1",
        person: "",
        initiatorKinds: [],
        apps: [],
        tools: [],
        effect: "",
        intents: [],
        rule: "",
        from: "",
        to: "",
      });
    },
    vocabulary: async () => {
      calls.push("auditQuestions.vocabulary");
      return {
        bots: [{ id: "bot-1", name: "Research Bot" }],
        people: [{ id: ADMIN.id, name: ADMIN.name, email: ADMIN.email }],
        apps: [{ key: "gmail", name: "Gmail" }],
        tools: [{ app: "gmail", tool: "list_emails", calls: 3 }],
        rules: [],
      };
    },
  };

  const whatIf = {
    complete: async () =>
      JSON.stringify({
        notes: "One app call.",
        understood: "yes",
        unclear: "",
        bot: "bot-1",
        person: ADMIN.id,
        group: "",
        initiator: "person",
        surface: "app",
        app: "gmail",
        tool: "list_emails",
        intent: "",
        host: "",
        label: "",
        command: "",
        file: "",
      }),
    vocabulary: async () => {
      calls.push("whatIf.vocabulary");
      return {
        bots: [{ id: "bot-1", name: "Research Bot", owner: ADMIN.id }],
        people: [{ id: ADMIN.id, name: ADMIN.name, email: ADMIN.email }],
        groups: ["engineering"],
        apps: [
          {
            id: "gmail",
            name: "Gmail",
            tools: [
              {
                name: "list_emails",
                effect: "read" as const,
                destructive: false,
              },
            ],
          },
        ],
      };
    },
    readers: {
      policy: () => null,
      enterprise: () => null,
      grant: async () => ({
        allowed: true as const,
        reason: "granted",
        serverId: "gmail",
        toolName: "list_emails",
        serverUrl: "https://gmail.example.test",
        authScheme: null,
        hasCredential: true,
        credentialScope: "user" as const,
      }),
    },
    event: async (id: string) => {
      calls.push(`whatIf.event:${id}`);
      return id === SAMPLE_EVENT_ID ? SAMPLE_AUDIT_EVENT : null;
    },
  };

  // Minimal TeamBots mock matching createTeamBotRoutes expectations.
  const teamBots = {
    list: async (actor: { role: string }) => {
      calls.push(`teamBots.list:${actor.role}`);
      if (!published) return [];
      const row = { ...teamBotRow };
      if (actor.role !== "admin" && !row.mine) {
        return [];
      }
      return [row];
    },
    publishable: async () => [],
    publish: async (
      actor: { id: string; role: string },
      botId: string,
      input: {
        audience: "team" | "people";
        emails: string[];
        groups: string[];
      },
    ) => {
      calls.push(
        `teamBots.publish:${actor.id}:${botId}:${input.audience}:${input.groups.join(",")}`,
      );
      if (botId !== "bot-1") {
        const { TeamBotNotFoundError } = await import(
          "../../src/team-bots/team-bots"
        );
        throw new TeamBotNotFoundError();
      }
      published = true;
      teamBotRow.audience = input.audience;
      teamBotRow.groups = input.groups;
    },
    unpublish: async (actor: { id: string }, botId: string) => {
      calls.push(`teamBots.unpublish:${actor.id}:${botId}`);
      if (botId !== "bot-1") {
        const { TeamBotNotFoundError } = await import(
          "../../src/team-bots/team-bots"
        );
        throw new TeamBotNotFoundError();
      }
      published = false;
    },
    assign: async (actor: { id: string }, botId: string, group: string) => {
      calls.push(`teamBots.assign:${actor.id}:${botId}:${group}`);
      if (!teamBotRow.assignments.includes(group)) {
        teamBotRow.assignments.push(group);
      }
    },
    unassign: async (actor: { id: string }, botId: string, group: string) => {
      calls.push(`teamBots.unassign:${actor.id}:${botId}:${group}`);
      teamBotRow.assignments = teamBotRow.assignments.filter(
        (g) => g !== group,
      );
    },
    consent: async (
      actor: { id: string },
      botId: string,
      serverId: string,
      decision: string,
    ) => {
      calls.push(
        `teamBots.consent:${actor.id}:${botId}:${serverId}:${decision}`,
      );
    },
    clearConsents: async (actor: { id: string }) => {
      calls.push(`teamBots.clearConsents:${actor.id}`);
    },
  };

  // Override `whatIf.readers` with a minimal checkAction-compatible reader stub?
  // Wait: `checkAction` runs real governance checks; let's verify via `harness`.
  const harness = createExtensionHarness({
    as,
    args: {
      1: auth,
      3: auditReader,
      18: identityProviders,
      34: {
        approvals,
        boundaryWriter,
        auditQuestions,
        whatIf,
        teamBots,
      },
    },
  });

  return { ...harness, calls, authBodies };
}

describe("API v2 enterprise routes — unconfigured fallbacks", () => {
  test.each([
    ["/audit-events", ListAuditEventsResponse],
    ["/audit-events/vocabulary", GetAuditEventVocabularyResponse],
    ["/identity-providers", ListIdentityProvidersResponse],
    ["/reviewer-guidance", GetReviewerGuidanceResponse],
    ["/reviewer-guidance/replay", GetReviewerGuidanceReplaySampleResponse],
    ["/team-bots", ListTeamBotsResponse],
    ["/teams", ListTeamsResponse],
    ["/what-if/vocabulary", GetWhatIfVocabularyResponse],
  ] as const)(
    "GET %s answers a schema-valid empty value when store is absent",
    async (path, schema) => {
      const { call } = createExtensionHarness();
      await expectSchema(await call("GET", path), schema);
    },
  );

  test("empty pages end the list", async () => {
    const { call } = createExtensionHarness();
    const teams = await (await call("GET", "/teams")).json();
    expect(teams).toEqual({ teams: [], nextCursor: null, canCreate: false });
    const events = await (await call("GET", "/audit-events")).json();
    expect(events).toEqual({ auditEvents: [], nextCursor: null });
  });

  test("audit export answers an empty CSV with the v1 export columns when unconfigured", async () => {
    const { call } = createExtensionHarness();
    const response = await call("GET", "/audit-events/export");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    const lines = (await response.text()).trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("decisionAllowed");
  });

  test.each([
    ["POST", "/audit-events/ask", "audit_ask_not_configured"],
    ["PUT", "/reviewer-guidance", "reviewer_guidance_not_configured"],
    ["POST", "/reviewer-guidance/check", "reviewer_guidance_not_configured"],
    ["POST", "/reviewer-guidance/replay", "reviewer_guidance_not_configured"],
    ["PUT", "/team-bots/bot-1", "team_bots_not_configured"],
    [
      "PUT",
      "/team-bots/bot-1/group-assignments/eng",
      "team_bots_not_configured",
    ],
    ["POST", "/what-if/ask", "what_if_not_configured"],
    ["POST", "/what-if/check", "what_if_not_configured"],
  ])(
    "%s %s → 503 %s when backing v1 route is unmounted",
    async (method, path, code) => {
      const { call } = createExtensionHarness();
      await assertProblem(await call(method, path, {}), 503, code);
    },
  );

  test("POST /teams remains stubbed as 501 enterprise_only", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(
      await call("POST", "/teams", {}),
      501,
      "enterprise_only",
    );
  });

  test.each([
    ["GET", "/team-bots/bot-1", "team_bot_not_found"],
    ["DELETE", "/team-bots/bot-1", "team_bot_not_found"],
    ["POST", "/team-bots/bot-1/answer-consent", "team_bot_not_found"],
    ["GET", "/teams/team-1", "team_not_found"],
    ["PATCH", "/teams/team-1", "team_not_found"],
    ["GET", "/teams/team-1/members", "team_not_found"],
    ["GET", "/what-if/explanations/evt-1", "audit_event_not_found"],
  ])("%s %s → 404 %s naming the missing thing", async (method, path, code) => {
    const { call } = createExtensionHarness();
    await assertProblem(await call(method, path), 404, code);
  });

  test("DELETE /identity-providers/:id answers 503 problem when store is unconfigured", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(await call("DELETE", "/identity-providers/idp-1"), 503);
  });

  test("removing guidance that was never saved is a no-op 204", async () => {
    const { call } = createExtensionHarness();
    expect((await call("DELETE", "/reviewer-guidance")).status).toBe(204);
  });

  test("clearing my own Team Bot consents is a 204; someone else's is a 403", async () => {
    const { call } = createExtensionHarness();
    expect(
      (await call("POST", "/people/me/clear-team-bot-consents")).status,
    ).toBe(204);
    await assertProblem(
      await call("POST", "/people/someone-else/clear-team-bot-consents"),
      403,
      "forbidden_person_scope",
    );
  });
});

describe("API v2 enterprise routes — V2→V1 delegation", () => {
  test("audit trail list, export, vocabulary and ask delegate to v1", async () => {
    const { call, calls } = createDelegationHarness();

    const list = await expectSchema<{
      auditEvents: unknown[];
      nextCursor: string | null;
    }>(
      await call("GET", "/audit-events?bot=bot-1&limit=10&format=csv"),
      ListAuditEventsResponse,
    );
    expect(list.auditEvents).toHaveLength(1);
    expect(list.nextCursor).toBe("cursor_abc");
    expect(calls.some((entry) => entry.includes('"bot":"bot-1"'))).toBe(true);

    const exported = await call("GET", "/audit-events/export?bot=bot-1");
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-type")).toContain("text/csv");
    const csv = await exported.text();
    expect(csv).toContain(SAMPLE_EVENT_ID);

    const vocab = await expectSchema<{ bots: { id: string }[] }>(
      await call("GET", "/audit-events/vocabulary"),
      GetAuditEventVocabularyResponse,
    );
    expect(vocab.bots[0]?.id).toBe("bot-1");

    const ask = await expectSchema<{
      answerable: string;
      filters: { bot?: string };
    }>(
      await call("POST", "/audit-events/ask", {
        question: "What did Research Bot do?",
        timeZone: "UTC",
      }),
      AskAuditEventsResponse,
    );
    expect(ask.answerable).toBe("yes");
    expect(ask.filters.bot).toBe("bot-1");
  });

  test("identity providers list, register (OIDC + SAML without leaking secrets) and delete delegate to v1", async () => {
    const { call, authBodies } = createDelegationHarness();

    const list = await expectSchema<{
      identityProviders: {
        id: string;
        issuer: string;
        domain: string;
        protocol: string;
        registeredBy: string | null;
      }[];
      nextCursor: string | null;
    }>(await call("GET", "/identity-providers"), ListIdentityProvidersResponse);
    expect(list.identityProviders).toEqual([
      {
        id: "acme-okta",
        issuer: "https://acme.okta.com",
        domain: "acme.com",
        protocol: "saml",
        registeredBy: ADMIN.id,
      },
    ]);
    expect(list.nextCursor).toBeNull();

    const createdRes = await call("POST", "/identity-providers", {
      protocol: "oidc",
      id: "acme-google",
      domain: "acme.org",
      issuer: "https://accounts.google.com",
      clientId: "cid-1",
      clientSecret: "csecret-1",
    });
    expect(createdRes.headers.get("location")).toBe(
      "/api/v2/organizations/default/identity-providers/acme-google",
    );
    const createdText = await createdRes.clone().text();
    expect(createdText).not.toContain("super-secret-must-not-leak");
    const created = await expectSchema<{
      identityProvider: { id: string; protocol: string };
    }>(createdRes, CreateIdentityProviderResponse, 201);
    expect(created.identityProvider.id).toBe("acme-google");
    expect(created.identityProvider.protocol).toBe("oidc");
    expect(authBodies[0]).toEqual({
      providerId: "acme-google",
      domain: "acme.org",
      issuer: "https://accounts.google.com",
      oidcConfig: { clientId: "cid-1", clientSecret: "csecret-1" },
    });

    await assertProblem(
      await call("POST", "/identity-providers", { protocol: "oidc" }),
      400,
      "invalid_request",
    );

    const deleted = await call("DELETE", "/identity-providers/acme-okta");
    expect(deleted.status).toBe(204);
    await assertProblem(
      await call("DELETE", "/identity-providers/missing"),
      404,
      "identity_provider_not_found",
    );

    const samlRes = await call("POST", "/identity-providers", {
      protocol: "saml",
      id: "acme-saml",
      domain: "acme.net",
      issuer: "https://idp.acme.net",
      entryPoint: "https://idp.acme.net/sso",
      metadata: "<EntityDescriptor/>",
    });
    const samlCreated = await expectSchema<{
      identityProvider: { id: string; protocol: string };
    }>(samlRes, CreateIdentityProviderResponse, 201);
    expect(samlCreated.identityProvider.id).toBe("acme-saml");
    expect(samlCreated.identityProvider.protocol).toBe("saml");
    expect(authBodies[1]).toEqual({
      providerId: "acme-saml",
      domain: "acme.net",
      issuer: "https://idp.acme.net",
      samlConfig: {
        entryPoint: "https://idp.acme.net/sso",
        idpMetadata: { metadata: "<EntityDescriptor/>" },
      },
    });
  });

  test("reviewer guidance read, check, save, delete and replay delegate to v1", async () => {
    const { call, calls } = createDelegationHarness();

    const current = await expectSchema<{ guidance: string | null }>(
      await call("GET", "/reviewer-guidance"),
      GetReviewerGuidanceResponse,
    );
    expect(current.guidance).toBe("Ask before deleting deals.");

    const checked = await expectSchema<{ check: { ok: boolean } }>(
      await call("POST", "/reviewer-guidance/check", {
        text: "Ask before deleting deals.",
      }),
      CheckReviewerGuidanceResponse,
    );
    expect(checked.check.ok).toBe(true);

    const saved = await expectSchema<{ guidance: string }>(
      await call("PUT", "/reviewer-guidance", {
        text: "Ask before deleting any deal.",
      }),
      ReplaceReviewerGuidanceResponse,
    );
    expect(saved.guidance).toBe("Ask before deleting any deal.");

    const sample = await expectSchema<{ calls: number }>(
      await call("GET", "/reviewer-guidance/replay?limit=10"),
      GetReviewerGuidanceReplaySampleResponse,
    );
    expect(sample.calls).toBe(0);

    const replay = await expectSchema<{ sample: number }>(
      await call("POST", "/reviewer-guidance/replay", {
        text: "Ask before deleting deals.",
        limit: 5,
      }),
      ReplayReviewerGuidanceResponse,
    );
    expect(replay.sample).toBe(0);

    const removed = await call("DELETE", "/reviewer-guidance");
    expect(removed.status).toBe(204);
    expect(calls).toContain("guidance.set:null");
  });

  test("team bots list, get, publish, assign, unassign, consent, clear and unpublish delegate to v1", async () => {
    const { call, calls } = createDelegationHarness();

    const list = await expectSchema<{
      teamBots: { botId: string; assignedGroups?: string[] }[];
      nextCursor: string | null;
    }>(await call("GET", "/team-bots"), ListTeamBotsResponse);
    expect(list.teamBots[0]?.botId).toBe("bot-1");
    expect(list.teamBots[0]?.assignedGroups).toEqual(["engineering"]);

    const single = await expectSchema<{ teamBot: { botId: string } }>(
      await call("GET", "/team-bots/bot-1"),
      GetTeamBotResponse,
    );
    expect(single.teamBot.botId).toBe("bot-1");
    await assertProblem(
      await call("GET", "/team-bots/unknown"),
      404,
      "team_bot_not_found",
    );

    await assertProblem(
      await call("PUT", "/team-bots/bot-1", {
        audience: "people",
        teams: ["team-1"],
      }),
      400,
      "invalid_request",
    );

    const published = await expectSchema<{
      teamBot: { botId: string; audience: string };
      sharedApps: { approved: unknown[]; needsApproval: unknown[] };
    }>(
      await call("PUT", "/team-bots/bot-1", {
        audience: "people",
        groups: ["sales"],
      }),
      PublishTeamBotResponse,
    );
    expect(published.teamBot.audience).toBe("people");
    expect(published.sharedApps).toEqual({ approved: [], needsApproval: [] });

    const assigned = await expectSchema<{
      teamBot: { assignedGroups?: string[] };
    }>(
      await call("PUT", "/team-bots/bot-1/group-assignments/finance"),
      AssignTeamBotResponse,
    );
    expect(assigned.teamBot.assignedGroups).toContain("finance");

    expect(
      (await call("DELETE", "/team-bots/bot-1/group-assignments/finance"))
        .status,
    ).toBe(204);

    expect(
      (
        await call("POST", "/team-bots/bot-1/answer-consent", {
          serverId: "gmail",
          decision: "allow_always",
        })
      ).status,
    ).toBe(204);

    expect(
      (await call("POST", "/people/me/clear-team-bot-consents")).status,
    ).toBe(204);

    expect((await call("DELETE", "/team-bots/bot-1")).status).toBe(204);
    expect(calls).toContain(`teamBots.clearConsents:${ADMIN.id}`);
    expect(calls).toContain(`teamBots.unpublish:${ADMIN.id}:bot-1`);
  });

  test("what-if vocabulary, ask, check and explain delegate to v1", async () => {
    const { call } = createDelegationHarness();

    const vocab = await expectSchema<{
      bots: { id: string }[];
      teams?: unknown[];
    }>(await call("GET", "/what-if/vocabulary"), GetWhatIfVocabularyResponse);
    expect(vocab.bots[0]?.id).toBe("bot-1");
    expect(vocab.teams).toEqual([]);

    const ask = await expectSchema<{
      understood: string;
      action?: { bot: string; app: string; tool: string };
    }>(
      await call("POST", "/what-if/ask", {
        question: "Can Research Bot list emails in Gmail?",
      }),
      AskWhatIfResponse,
    );
    expect(ask.understood).toBe("yes");
    if (ask.understood === "yes") {
      expect(ask.action?.tool).toBe("list_emails");
    }

    const check = await expectSchema<{
      result: { outcome: string };
    }>(
      await call("POST", "/what-if/check", {
        action: {
          bot: "bot-1",
          person: ADMIN.id,
          group: "",
          initiator: "person",
          surface: "app",
          app: "gmail",
          tool: "list_emails",
          intent: "",
          host: "",
          label: "",
          command: "",
          file: "",
        },
      }),
      CheckWhatIfResponse,
    );
    expect(check.result.outcome).toBeDefined();

    const explained = await expectSchema<{
      recorded: { outcome: string };
    }>(
      await call("GET", `/what-if/explanations/${SAMPLE_EVENT_ID}`),
      ExplainAuditEventResponse,
    );
    expect(explained.recorded.outcome).toBe("allowed");

    // Also verify missing audit event maps to 404 audit_event_not_found.
    await assertProblem(
      await call("GET", "/what-if/explanations/missing-id"),
      404,
      "audit_event_not_found",
    );
  });
});

describe("API v2 enterprise routes — authorization", () => {
  test.each([
    ["GET", "/audit-events"],
    ["GET", "/audit-events/export"],
    ["GET", "/audit-events/vocabulary"],
    ["POST", "/audit-events/ask"],
    ["GET", "/identity-providers"],
    ["POST", "/identity-providers"],
    ["DELETE", "/identity-providers/acme-okta"],
    ["GET", "/reviewer-guidance"],
    ["PUT", "/reviewer-guidance"],
    ["DELETE", "/reviewer-guidance"],
    ["POST", "/reviewer-guidance/check"],
    ["GET", "/reviewer-guidance/replay"],
    ["POST", "/reviewer-guidance/replay"],
    ["GET", "/what-if/vocabulary"],
    ["POST", "/what-if/ask"],
    ["POST", "/what-if/check"],
    ["GET", `/what-if/explanations/${SAMPLE_EVENT_ID}`],
    ["PUT", "/team-bots/bot-1/group-assignments/eng"],
    ["DELETE", "/team-bots/bot-1/group-assignments/eng"],
  ])(
    "a member is refused %s %s with 403 admin_only (even when v1 is mounted)",
    async (method, path) => {
      const { call } = createDelegationHarness("member");
      await assertProblem(await call(method, path, {}), 403, "admin_only");
    },
  );

  test("a member can read the Team Bots and teams lists", async () => {
    const { call } = createExtensionHarness({ as: "member" });
    await expectSchema(await call("GET", "/team-bots"), ListTeamBotsResponse);
    await expectSchema(await call("GET", "/teams"), ListTeamsResponse);
  });

  test("a member Bot owner can publish their own Bot via v1 delegation", async () => {
    const { call, calls } = createDelegationHarness("member");
    const published = await expectSchema<{
      teamBot: { botId: string; audience: string };
    }>(
      await call("PUT", "/team-bots/bot-1", {
        audience: "people",
        groups: ["design"],
      }),
      PublishTeamBotResponse,
    );
    expect(published.teamBot.botId).toBe("bot-1");
    expect(published.teamBot.audience).toBe("people");
    expect(calls).toContain(
      `teamBots.publish:${MEMBER.id}:bot-1:people:design`,
    );
  });

  test("audit export maps X-Audit-Export-Truncated to OpenBot-Export-Truncated", async () => {
    const events = Array.from({ length: 5001 }, (_, i) => ({
      ...SAMPLE_AUDIT_EVENT,
      id: `evt-${i}`,
    }));
    const { call } = createExtensionHarness({
      args: {
        3: {
          list: async () => ({ events, nextCursor: undefined }),
        },
      },
    });
    const res = await call("GET", "/audit-events/export");
    expect(res.status).toBe(200);
    expect(res.headers.get("openbot-export-truncated")).toBe("5000");
  });

  test("signed out is a 401 problem", async () => {
    const { call } = createExtensionHarness({ as: null });
    await assertProblem(await call("GET", "/teams"), 401);
    await assertProblem(await call("GET", "/audit-events"), 401);
  });
});
