import { describe, expect, test } from "bun:test";
import { type LiveVoiceEvent, parseSseData } from "../src/lib/voice/live";
import {
  applyLiveTurnEvent,
  type LiveVoiceTurn,
  MAX_DONE_TOOLS,
  MAX_LIVE_TURNS,
  THINKING_LABEL,
  toolActivityLabel,
  visibleLiveTurns,
} from "../src/lib/voice/live-turns";

function fold(events: LiveVoiceEvent[]): readonly LiveVoiceTurn[] {
  return events.reduce<readonly LiveVoiceTurn[]>(applyLiveTurnEvent, []);
}

const user = (seq: number, text: string): LiveVoiceEvent => ({
  kind: "transcript",
  entry: { seq, role: "user", text },
});
const spoken = (seq: number, text: string): LiveVoiceEvent => ({
  kind: "transcript",
  entry: { seq, role: "assistant", text },
});
const start = (delegationId: string, userText = ""): LiveVoiceEvent => ({
  kind: "delegation_start",
  delegationId,
  userText,
});

describe("applyLiveTurnEvent", () => {
  test("a spoken request grows live, then moves through THINKING, tool pill, PARTIAL text and IDLE", () => {
    let turns = fold([
      user(1, "Compare Slack"),
      user(1, "Compare Slack pricing"),
    ]);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      userText: "Compare Slack pricing",
      phase: "LISTENING",
      text: "",
    });

    turns = applyLiveTurnEvent(turns, start("d1", "Compare Slack pricing"));
    expect(turns[0]).toMatchObject({
      delegationId: "d1",
      phase: "THINKING",
      activity: THINKING_LABEL,
      source: "brain",
    });

    turns = applyLiveTurnEvent(turns, {
      kind: "tool",
      toolName: "web_search",
      delegationId: "d1",
    });
    expect(turns[0]?.activity).toBe("Using web search…");

    turns = applyLiveTurnEvent(turns, {
      kind: "tool_end",
      toolName: "web_search",
      delegationId: "d1",
    });
    expect(turns[0]?.activity).toBe(THINKING_LABEL);

    turns = applyLiveTurnEvent(turns, {
      kind: "brain_delta",
      delegationId: "d1",
      delta: "Slack Pro ",
    });
    turns = applyLiveTurnEvent(turns, {
      kind: "brain_delta",
      delegationId: "d1",
      delta: "is $8.75.",
    });
    expect(turns[0]).toMatchObject({
      phase: "PARTIAL",
      text: "Slack Pro is $8.75.",
    });
    expect(turns[0]?.activity).toBeUndefined();

    turns = applyLiveTurnEvent(turns, {
      kind: "commentary",
      text: "Slack Pro is $8.75 per seat.",
      final: true,
      delegationId: "d1",
    });
    turns = applyLiveTurnEvent(turns, {
      kind: "delegation_done",
      delegationId: "d1",
      status: "done",
    });
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      phase: "IDLE",
      text: "Slack Pro is $8.75 per seat.",
    });
    expect(turns[0]?.activity).toBeUndefined();
  });

  test("text after a tool starts a new span, so pre-tool narration is replaced rather than stacked", () => {
    const turns = fold([
      user(1, "What's new?"),
      start("d1"),
      { kind: "brain_delta", delegationId: "d1", delta: "Let me look." },
      { kind: "tool", toolName: "web_search", delegationId: "d1" },
      { kind: "brain_delta", delegationId: "d1", delta: "Here is the news." },
    ]);
    expect(turns[0]?.text).toBe("Here is the news.");
  });

  test("the voice model's own words fill a turn it handles alone, and are dropped once Pi takes over", () => {
    let turns = fold([user(1, "Hi"), spoken(2, "Hello there!")]);
    expect(turns[0]).toMatchObject({
      phase: "PARTIAL",
      source: "spoken",
      text: "Hello there!",
    });

    turns = fold([user(1, "Look it up"), spoken(2, "One sec"), start("d1")]);
    expect(turns[0]).toMatchObject({ text: "", source: "brain" });

    // Read-back of a delegated answer does not overwrite Pi's text.
    turns = applyLiveTurnEvent(turns, {
      kind: "commentary",
      text: "Found it.",
      final: true,
      delegationId: "d1",
    });
    expect(applyLiveTurnEvent(turns, spoken(3, "Found it, reading"))).toBe(
      turns,
    );
  });

  test("talking over a spoken reply marks it INTERRUPTED; a new user turn settles the previous one", () => {
    let turns = fold([
      user(1, "Tell me a story"),
      spoken(2, "Once upon"),
      { kind: "state", state: "INTERRUPTED" },
    ]);
    expect(turns[0]?.phase).toBe("INTERRUPTED");

    turns = fold([user(1, "Hi"), spoken(2, "Hello"), user(3, "Bye")]);
    expect(turns.map((turn) => turn.phase)).toEqual(["IDLE", "LISTENING"]);
  });

  test("a superseding delegation replaces a running one in place; a stale id is ignored", () => {
    let turns = fold([
      user(1, "Search A"),
      start("d1"),
      { kind: "brain_delta", delegationId: "d1", delta: "partial A" },
      start("d2", "Search A"),
    ]);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      delegationId: "d2",
      text: "",
      userText: "Search A",
    });
    const before = turns;
    turns = applyLiveTurnEvent(turns, {
      kind: "brain_delta",
      delegationId: "d1",
      delta: "stale",
    });
    expect(turns).toBe(before);
  });

  test("a delegation after a finished one starts a new turn without repeating the same words", () => {
    const turns = fold([
      user(1, "Weather?"),
      start("d1"),
      { kind: "delegation_done", delegationId: "d1", status: "done" },
      start("d2", "Weather?"),
    ]);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toMatchObject({ userText: "", delegationId: "d2" });
  });

  test("finished tools collect as chips, marked when they failed, and a new delegation starts clean", () => {
    let turns = fold([user(1, "Research it"), start("d1", "Research it")]);
    for (const [toolName, error] of [
      ["web_search", false],
      ["mcp.fetchPage", true],
    ] as const) {
      turns = applyLiveTurnEvent(turns, {
        kind: "tool",
        toolName,
        delegationId: "d1",
      });
      turns = applyLiveTurnEvent(turns, {
        kind: "tool_end",
        toolName,
        delegationId: "d1",
        ...(error ? { error: true } : {}),
      });
    }
    expect(turns[0]?.doneTools).toEqual([
      { seq: 1, name: "web search" },
      { seq: 2, name: "fetch page", failed: true },
    ]);

    for (let i = 0; i < MAX_DONE_TOOLS + 2; i++) {
      turns = applyLiveTurnEvent(turns, {
        kind: "tool_end",
        toolName: `step_${i}`,
        delegationId: "d1",
      });
    }
    expect(turns[0]?.doneTools).toHaveLength(MAX_DONE_TOOLS);
    expect(turns[0]?.doneTools.at(-1)).toEqual({
      seq: MAX_DONE_TOOLS + 4,
      name: "step 7",
    });

    turns = applyLiveTurnEvent(turns, start("d2", "Research it"));
    expect(turns[0]?.doneTools).toEqual([]);
  });

  test("a failed delegation lands in ERROR and clears the pill", () => {
    const turns = fold([
      user(1, "Do it"),
      start("d1"),
      { kind: "tool", toolName: "web_search", delegationId: "d1" },
      { kind: "delegation_done", delegationId: "d1", status: "error" },
    ]);
    expect(turns[0]?.phase).toBe("ERROR");
    expect(turns[0]?.activity).toBeUndefined();
  });

  test("replayed transcript snapshots change nothing and the list is capped", () => {
    const once = fold([user(1, "Hello")]);
    expect(applyLiveTurnEvent(once, user(1, "Hello"))).toBe(once);
    expect(applyLiveTurnEvent(once, user(2, "   "))).toBe(once);

    const many = fold(
      Array.from({ length: MAX_LIVE_TURNS + 5 }, (_, i) =>
        user(i + 1, `q${i}`),
      ),
    );
    expect(many).toHaveLength(MAX_LIVE_TURNS);
    expect(many.at(-1)?.userText).toBe(`q${MAX_LIVE_TURNS + 4}`);
  });
});

describe("visibleLiveTurns", () => {
  test("hides a finished Pi answer once the thread holds it, keeping running and unmatched turns", () => {
    const turns = fold([
      user(1, "First"),
      start("d1"),
      {
        kind: "commentary",
        text: "Answer one.",
        final: true,
        delegationId: "d1",
      },
      user(3, "Second"),
      start("d2"),
      { kind: "brain_delta", delegationId: "d2", delta: "Answer two" },
    ]);
    expect(visibleLiveTurns(turns, [])).toBe(turns);

    const shown = visibleLiveTurns(turns, [
      { role: "user", content: "First" },
      { role: "assistant", content: " Answer one. " },
    ]);
    expect(shown.map((turn) => turn.userText)).toEqual(["Second"]);
  });
});

describe("toolActivityLabel", () => {
  test("reads tool names the way a person would", () => {
    expect(toolActivityLabel("web_search")).toBe("Using web search…");
    expect(toolActivityLabel("mcp:readFile")).toBe("Using read file…");
    expect(toolActivityLabel("  ")).toBe("Working…");
  });
});

describe("parseSseData streaming events", () => {
  test("parses the new streaming kinds and rejects malformed ones", () => {
    const parse = (payload: unknown) =>
      parseSseData(`data: ${JSON.stringify(payload)}`);
    expect(
      parse({ kind: "delegation_start", delegationId: "d1", userText: "hi" }),
    ).toEqual({ kind: "delegation_start", delegationId: "d1", userText: "hi" });
    expect(parse({ kind: "thinking", delegationId: "d1" })).toEqual({
      kind: "thinking",
      delegationId: "d1",
    });
    expect(
      parse({ kind: "brain_delta", delegationId: "d1", delta: "x" }),
    ).toEqual({ kind: "brain_delta", delegationId: "d1", delta: "x" });
    expect(
      parse({
        kind: "tool_end",
        delegationId: "d1",
        toolName: "web_search",
        error: true,
      }),
    ).toEqual({
      kind: "tool_end",
      delegationId: "d1",
      toolName: "web_search",
      error: true,
    });
    expect(
      parse({ kind: "delegation_done", delegationId: "d1", status: "done" }),
    ).toEqual({ kind: "delegation_done", delegationId: "d1", status: "done" });

    expect(parse({ kind: "brain_delta", delegationId: "d1" })).toBeNull();
    expect(
      parse({ kind: "delegation_done", delegationId: "d1", status: "maybe" }),
    ).toBeNull();
    expect(parse({ kind: "thinking" })).toBeNull();
  });

  test("parses thread_persisted and rejects it without an integer generation", () => {
    const parse = (payload: unknown) =>
      parseSseData(`data: ${JSON.stringify(payload)}`);
    expect(
      parse({ kind: "thread_persisted", delegationId: "d1", generation: 3 }),
    ).toEqual({ kind: "thread_persisted", delegationId: "d1", generation: 3 });
    expect(parse({ kind: "thread_persisted", delegationId: "d1" })).toBeNull();
    expect(
      parse({ kind: "thread_persisted", delegationId: "d1", generation: 1.5 }),
    ).toBeNull();
  });

  test("thread_persisted changes no turn; the stored answer hides the settled one", () => {
    const turns = fold([
      start("d1", "Show my pipeline"),
      { kind: "brain_delta", delegationId: "d1", delta: "Here it is." },
      {
        kind: "commentary",
        delegationId: "d1",
        text: "Here it is.",
        final: true,
      },
    ]);
    expect(
      applyLiveTurnEvent(turns, {
        kind: "thread_persisted",
        delegationId: "d1",
        generation: 1,
      }),
    ).toBe(turns);
    expect(
      visibleLiveTurns(turns, [
        { role: "user", content: "Show my pipeline" },
        { role: "assistant", content: "Here it is." },
      ]),
    ).toEqual([]);
  });
});
