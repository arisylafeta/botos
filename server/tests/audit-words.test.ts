import { expect, test } from "bun:test";
import {
  AUDIT_EVENT_WORDS,
  auditActionWords,
  auditEventWords,
  DATA_FUNCTION_WORDS,
  dataWords,
} from "@openbot/shared/audit-words";
import { auditEventTypes } from "../src/audit";
import { DATA_FUNCTIONS } from "../src/components/functions";

/**
 * Every event the trail records has words for Activity and Audit.
 *
 * A row's What used to be its stored name, so a person read "mcp.tools_discovered" and "write_file".
 * The words live in `shared/audit-words.ts`, and this file fails on a type registered here without
 * an entry there, so the next one added reaches the screen in words the day it lands.
 */

/**
 * Events `shared/audit-words.ts` has words for that this server does not record. `shared/` is the
 * upstream OpenBot contract, and these come from upstream's server (organizations, a Bot's agents,
 * idle computers being suspended, replacing the AI connection, delegation), which this fork's server
 * does not have. Named one by one, so any other word with no event here still fails as stale, and an
 * event this server starts recording must be taken off the list.
 */
const UPSTREAM_ONLY_EVENTS = [
  "ai_connection.replaced",
  "computer.suspended",
  "computer.resumed",
  "bot_agent.created",
  "bot_agent.updated",
  "bot_agent.deleted",
  "bot_agent.callback_token_issued",
  "bot_agent.callback_token_revoked",
  "bot.delegation_changed",
  "organization.created",
  "organization.renamed",
  "organization.member_invited",
  "organization.invitation_canceled",
  "organization.member_joined",
  "organization.member_removed",
  "organization.member_role_changed",
];

test("every registered audit event has words, and nothing else does", () => {
  const missing = auditEventTypes.filter(
    (type) => !Object.hasOwn(AUDIT_EVENT_WORDS, type),
  );
  expect(missing).toEqual([]);
  const stale = Object.keys(AUDIT_EVENT_WORDS).filter(
    (type) =>
      !(auditEventTypes as readonly string[]).includes(type) &&
      !UPSTREAM_ONLY_EVENTS.includes(type),
  );
  expect(stale).toEqual([]);
  const recordedHere = UPSTREAM_ONLY_EVENTS.filter((type) =>
    (auditEventTypes as readonly string[]).includes(type),
  );
  expect(recordedHere).toEqual([]);
  for (const type of UPSTREAM_ONLY_EVENTS)
    expect(Object.hasOwn(AUDIT_EVENT_WORDS, type)).toBe(true);
});

test("every data function a component can read has words, so a grant or a read names it", () => {
  const missing = DATA_FUNCTIONS.map(({ name }) => name).filter(
    (name) => !Object.hasOwn(DATA_FUNCTION_WORDS, name),
  );
  expect(missing).toEqual([]);
  expect(dataWords(["botActivity", "recentRefusals"])).toBe(
    "your Bots' activity and what was refused",
  );
});

test("no event's words are its stored name, or carry one", () => {
  for (const type of auditEventTypes) {
    const words = auditEventWords(type);
    expect(words).not.toContain(".");
    expect(words).not.toContain("_");
    expect(words.charAt(0)).toBe(words.charAt(0).toUpperCase());
    // Settings > Activity is anybody's page: no broker's name and no OAuth ("Register an OAuth client").
    expect(words).not.toMatch(/composio|arcade|oauth/i);
  }
});

test("an action reads as what was asked for, in the words a conversation uses for an app", () => {
  expect(auditActionWords("computer_write_file")).toBe("Save a file");
  expect(auditActionWords("host/read_file")).toBe("Read a file");
  // Older rows record a computer's action without its namespace.
  expect(auditActionWords("click")).toBe("Click on a page");
  expect(auditActionWords("parallel/web_search")).toBe("Search the web");
  expect(auditActionWords("composio-gmail/GMAIL_SEND_EMAIL")).toBe(
    "Send email",
  );
  expect(auditActionWords("gmail/*")).toBe("Use Gmail");
  expect(auditActionWords("bot/message_bot")).toBe("Ask another Bot");
  // A name with no words of its own is still split into words.
  expect(auditActionWords("computer_hover_element")).toBe("Hover element");
});
