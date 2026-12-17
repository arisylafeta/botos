import { describe, expect, test } from "bun:test";
import {
  GetAuditEventVocabularyResponse,
  GetReviewerGuidanceReplaySampleResponse,
  GetReviewerGuidanceResponse,
  GetWhatIfVocabularyResponse,
  ListAuditEventsResponse,
  ListIdentityProvidersResponse,
  ListTeamBotsResponse,
  ListTeamsResponse,
} from "../../../app/src/lib/api/generated/index.zod";
import {
  assertProblem,
  createExtensionHarness,
  expectSchema,
} from "./support/extension-harness";

describe("API v2 enterprise stubs — typed empty reads", () => {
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
    "GET %s answers a schema-valid empty value",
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

  test("audit export answers an empty CSV with only its header", async () => {
    const { call } = createExtensionHarness();
    const response = await call("GET", "/audit-events/export");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    const text = await response.text();
    expect(text.trim().split("\n")).toHaveLength(1);
  });
});

describe("API v2 enterprise stubs — refusals are RFC-9457, never a raw 404", () => {
  test.each([
    ["POST", "/audit-events/ask"],
    ["POST", "/identity-providers"],
    ["PUT", "/reviewer-guidance"],
    ["POST", "/reviewer-guidance/check"],
    ["POST", "/reviewer-guidance/replay"],
    ["PUT", "/team-bots/bot-1"],
    ["PUT", "/team-bots/bot-1/group-assignments/eng"],
    ["POST", "/teams"],
    ["POST", "/what-if/ask"],
    ["POST", "/what-if/check"],
  ])("%s %s → 501 enterprise_only", async (method, path) => {
    const { call } = createExtensionHarness();
    await assertProblem(await call(method, path, {}), 501, "enterprise_only");
  });

  test.each([
    ["GET", "/team-bots/bot-1", "team_bot_not_found"],
    ["DELETE", "/team-bots/bot-1", "team_bot_not_found"],
    ["POST", "/team-bots/bot-1/answer-consent", "team_bot_not_found"],
    ["GET", "/teams/team-1", "team_not_found"],
    ["PATCH", "/teams/team-1", "team_not_found"],
    ["GET", "/teams/team-1/members", "team_not_found"],
    ["DELETE", "/identity-providers/idp-1", "identity_provider_not_found"],
    ["GET", "/what-if/explanations/evt-1", "audit_event_not_found"],
  ])("%s %s → 404 %s naming the missing thing", async (method, path, code) => {
    const { call } = createExtensionHarness();
    await assertProblem(await call(method, path), 404, code);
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

describe("API v2 enterprise stubs — authorization", () => {
  test.each([
    ["GET", "/audit-events"],
    ["GET", "/audit-events/export"],
    ["GET", "/audit-events/vocabulary"],
    ["GET", "/identity-providers"],
    ["GET", "/reviewer-guidance"],
    ["DELETE", "/reviewer-guidance"],
    ["GET", "/what-if/vocabulary"],
    ["PUT", "/team-bots/bot-1"],
  ])("a member is refused %s %s with 403 admin_only", async (method, path) => {
    const { call } = createExtensionHarness({ as: "member" });
    await assertProblem(await call(method, path), 403, "admin_only");
  });

  test("a member can read the (empty) Team Bots and teams lists", async () => {
    const { call } = createExtensionHarness({ as: "member" });
    await expectSchema(await call("GET", "/team-bots"), ListTeamBotsResponse);
    await expectSchema(await call("GET", "/teams"), ListTeamsResponse);
  });

  test("signed out is a 401 problem", async () => {
    const { call } = createExtensionHarness({ as: null });
    await assertProblem(await call("GET", "/teams"), 401);
    await assertProblem(await call("GET", "/audit-events"), 401);
  });
});
