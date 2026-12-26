import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  ASKING_GUIDANCE,
  appConnectionsGuidance,
  BROUGHT_BOT_ASKING_GUIDANCE,
  COMPONENT_GUIDANCE,
  computerGuidance,
  DESTRUCTIVE_TOOL_NOTE,
  DOCUMENT_GUIDANCE,
  delegatingGuidance,
  frameworkGuidance,
  HOW_TO_WORK_GUIDANCE,
  howToWorkGuidance,
  modelGuidance,
  NO_ANSWER_CAME,
  PROVENANCE_GUIDANCE,
  promptSection,
  REPLY_GUIDANCE,
  ROLE_SCOPE_GUIDANCE,
  readsBack,
  runModeGuidance,
  todayGuidance,
  workingGuidance,
} from "./bot-prompt";
import { RESEARCH_APP_NAMES } from "./research";

const WITH_SEARCH = computerGuidance({ search: true });
const WITHOUT_SEARCH = computerGuidance({ search: false });
const flat = (text: string) => text.toLowerCase().replace(/\s+/g, " ");

describe("slimmed shared/bot-prompt.ts contracts", () => {
  test("shared/bot-prompt.ts stays <= 200 LOC while preserving all core prompt helpers", () => {
    const lines = readFileSync(
      path.join(import.meta.dir, "bot-prompt.ts"),
      "utf8",
    )
      .trimEnd()
      .split("\n").length;
    expect(lines).toBeLessThanOrEqual(200);
    expect(DESTRUCTIVE_TOOL_NOTE).toContain("Don't ask them first.");
    expect(ROLE_SCOPE_GUIDANCE).toContain("Your role applies");
    expect(NO_ANSWER_CAME).toStartWith("Not run: ");
    expect(modelGuidance("Claude Sonnet")).toContain("Claude Sonnet");
    expect(frameworkGuidance("Supabots")).toContain("Supabots");
    expect(todayGuidance(new Date("2026-04-15T12:00:00Z"))).toContain(
      "2026-04-15 (UTC)",
    );
    expect(
      todayGuidance(new Date("2026-04-15T12:00:00Z"), "America/Los_Angeles"),
    ).toContain("America/Los_Angeles");
    expect(appConnectionsGuidance({ personal: true })).toContain(
      "request_app_connect",
    );
  });

  test("extracted detailed guidance exists under skills/**/SKILL.md", () => {
    const repoRoot = path.resolve(import.meta.dir, "..");
    for (const rel of [
      "skills/artifacts/artifact-design/SKILL.md",
      "skills/workspace/computer-use/SKILL.md",
      "skills/workspace/documents-and-spreadsheets/SKILL.md",
      "skills/workspace/working-style/SKILL.md",
    ]) {
      const abs = path.join(repoRoot, rel);
      expect(existsSync(abs)).toBe(true);
      const raw = readFileSync(abs, "utf8");
      expect(raw.startsWith("---\n")).toBe(true);
      expect(raw).toContain("name:");
      expect(raw).toContain("description:");
    }
  });
});

describe("computerGuidance", () => {
  test.each([
    ["with search", WITH_SEARCH],
    ["without search", WITHOUT_SEARCH],
  ])(
    "preserves paragraph breaks and core navigation/handover rules (%s)",
    (_, guidance) => {
      expect(guidance).toContain("\n\n");
      expect(guidance).not.toContain("  ");
      expect(flat(guidance)).toContain("computer_navigate");
      expect(guidance).toContain(
        "Call computer_request_secret with that field's ref and a short label, without clicking the field first",
      );
      expect(guidance).not.toMatch(/Click the field first, then call/);
      const acronyms = new Set(["CAPTCHA"]);
      const shouted = (guidance.match(/\b[A-Z]{2,}\b/g) ?? []).filter(
        (word) => !acronyms.has(word),
      );
      expect(shouted).toEqual([]);
    },
  );

  test("routes search appropriately with and without search tools", () => {
    expect(flat(WITH_SEARCH)).toContain("use your search tool");
    expect(flat(WITH_SEARCH)).not.toContain("cannot search");
    expect(flat(WITHOUT_SEARCH)).toContain(
      "never drive your browser to a search engine",
    );
    expect(flat(WITHOUT_SEARCH)).toContain("show_app_access");
    for (const name of RESEARCH_APP_NAMES) {
      expect(flat(WITHOUT_SEARCH)).toContain(name.toLowerCase());
    }
    expect(
      flat(
        computerGuidance({
          search: false,
          canRequestAppConnect: true,
          personal: true,
        }),
      ),
    ).toContain("request_app_connect");
    expect(
      flat(
        computerGuidance({
          search: true,
          installed: "Node.js, Bun, curl and unzip",
        }),
      ),
    ).toContain("node.js, bun, curl and unzip installed");
    expect(flat(WITH_SEARCH)).not.toContain("installed");
  });
});

describe("workingGuidance, readsBack, components, replies, and run modes", () => {
  test("readsBack omits read-back on Claude Opus 5+ and keeps it elsewhere", () => {
    for (const model of ["claude-opus-5-5", "claude-opus-5", "claude-opus-6"]) {
      expect(readsBack(model)).toBe(false);
      expect(flat(howToWorkGuidance(model))).not.toContain(
        "read the result back once",
      );
      expect(flat(howToWorkGuidance(model))).toContain(
        "only when a tool result in this conversation showed it",
      );
    }
    for (const model of [undefined, "claude-sonnet-5-5", "gpt-5.6-terra"]) {
      expect(readsBack(model)).toBe(true);
      expect(flat(howToWorkGuidance(model))).toContain(
        "read the result back once",
      );
    }
  });

  test("workingGuidance emits exact section tags without deferred leaks or uppercase tool IDs", () => {
    for (const brought of [false, true]) {
      const sections = workingGuidance({
        brought,
        untrusted: "Untrusted.",
        model: "claude-sonnet-5-5",
      });
      expect(sections.map((section) => /^<(\w+)>/.exec(section)?.[1])).toEqual([
        "how_to_work",
        "asking",
        "sources",
        "answer_format",
        "replies",
        "documents",
        "untrusted_content",
      ]);
      const joined = sections.join("\n");
      expect(joined.toLowerCase()).not.toContain("deferred");
      expect(joined).not.toMatch(/\b[A-Z]+_[A-Z_]{3,}\b/);
    }
  });

  test("preserves key behavioral invariants across guidance constants", () => {
    expect(COMPONENT_GUIDANCE).toMatch(
      /recommendations[^.]*never a checklist/i,
    );
    expect(flat(ASKING_GUIDANCE)).toContain(
      "only when you cannot go on without them",
    );
    expect(flat(BROUGHT_BOT_ASKING_GUIDANCE)).toContain("tools of your own");
    expect(flat(HOW_TO_WORK_GUIDANCE)).toContain(
      "an inference, however likely, is still unconfirmed",
    );
    expect(flat(REPLY_GUIDANCE)).toContain("never name a tool");
    expect(flat(DOCUMENT_GUIDANCE)).toContain("live formulas");
    expect(flat(PROVENANCE_GUIDANCE)).toContain("where an answer came from");
    expect(flat(runModeGuidance("routine"))).toStartWith(
      "nobody is watching this run",
    );
    expect(flat(runModeGuidance("routine"))).toContain(
      "'what i could not confirm'",
    );
    expect(flat(runModeGuidance("check-in"))).not.toContain(
      "what i could not confirm",
    );
    expect(runModeGuidance("attended")).toBe("");
    expect(promptSection("role", " Be helpful. ")).toEqual([
      "<role>\nBe helpful.\n</role>",
    ]);
    expect(promptSection("role", "   ")).toEqual([]);
    expect(delegatingGuidance([{ name: "delegate" }])).toHaveLength(1);
    expect(delegatingGuidance([{ name: "other" }])).toEqual([]);
  });

  test("no working rule shouts", () => {
    for (const guidance of [
      HOW_TO_WORK_GUIDANCE,
      REPLY_GUIDANCE,
      DOCUMENT_GUIDANCE,
      ASKING_GUIDANCE,
      BROUGHT_BOT_ASKING_GUIDANCE,
      PROVENANCE_GUIDANCE,
      COMPONENT_GUIDANCE,
      runModeGuidance("routine"),
      runModeGuidance("check-in"),
    ]) {
      expect(
        (
          guidance.replace(/#[A-Z]+[!?]/g, "").match(/\b[A-Z]{2,}\b/g) ?? []
        ).filter((word) => word !== "ID"),
      ).toEqual([]);
    }
  });
});
