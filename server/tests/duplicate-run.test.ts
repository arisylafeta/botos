import { describe, expect, test } from "bun:test";
import { runForDuplicate } from "../src/agents/profile-store";

/**
 * What a duplicated coworker runs on.
 *
 * A pure decision, tested without a database, because the failure it exists to stop is silent: the
 * copy is created, appears on the roster, answers when asked, and is a different coworker from the
 * one that was copied.
 */
describe("what a copy runs on", () => {
  test("keeps a built-in Bot's prompt, and stays built-in", () => {
    expect(
      runForDuplicate({
        type: "built_in",
        configuration: { systemPrompt: "Never answer from memory." },
      }),
    ).toEqual({
      type: "built_in",
      configuration: { systemPrompt: "Never answer from memory." },
    });
  });

  test("returns null when a built-in Bot has no system prompt", () => {
    expect(runForDuplicate({ type: "built_in", configuration: {} })).toBeNull();
  });

  test("treats a blank prompt as no prompt, the way the runtime does", () => {
    // `registeredAgentFromRow` refuses to build a Bot from a whitespace prompt, so copying one as
    // `built_in` would produce a coworker that cannot be built at all.
    expect(
      runForDuplicate({
        type: "built_in",
        configuration: { systemPrompt: "   " },
      }),
    ).toBeNull();
  });

  test.each(["remote_ag_ui", "remote_mastra"] as const)(
    "refuses to copy a legacy %s row even if it carries a stray systemPrompt",
    (type) => {
      expect(
        runForDuplicate({
          type,
          configuration: {
            systemPrompt: "ignored",
          },
        }),
      ).toBeNull();
    },
  );
});
