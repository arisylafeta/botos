import { describe, expect, test } from "bun:test";
import {
  computeActionCardDigest,
  defineActionCard,
  z,
} from "./action-card-def";

describe("defineActionCard — 1-file L0 contract and TOCTOU SHA-256 digest", () => {
  test("compiles valid strict action card spec and sets requiresActionDigest on approval-gate", () => {
    const mergeCard = defineActionCard({
      kind: "merge_request",
      version: 1,
      label: "Merge Request",
      sensitivity: "approval-gate",
      promptSnippet: "Propose a pull-request merge for explicit user approval.",
      payloadSchema: z
        .object({
          repo: z.string().min(1),
          prNumber: z.number().int().positive(),
          title: z.string().max(160),
        })
        .strict(),
      resolutionSchema: z
        .object({
          decision: z.enum(["approve", "reject", "steer"]),
          note: z.string().max(500).optional(),
        })
        .strict(),
      summarizeForVoice: (p) =>
        `Merge pull request #${p.prNumber} in ${p.repo}: ${p.title}`.slice(
          0,
          280,
        ),
      summarizeForLlm: (p, r) =>
        r
          ? `PR #${p.prNumber} resolved: ${r.decision}`
          : `Awaiting decision on PR #${p.prNumber}.`,
    });

    expect(Object.isFrozen(mergeCard)).toBe(true);
    expect(mergeCard.requiresActionDigest).toBe(true);
    expect(
      mergeCard.summarizeForVoice({
        repo: "supabots/core",
        prNumber: 42,
        title: "Add defineTool",
      }),
    ).toBe("Merge pull request #42 in supabots/core: Add defineTool");
    expect(
      mergeCard.summarizeForLlm(
        { repo: "supabots/core", prNumber: 42, title: "Add defineTool" },
        { decision: "approve" },
      ),
    ).toBe("PR #42 resolved: approve");

    const infoCard = defineActionCard({
      kind: "status_briefing",
      version: 1,
      label: "Status Briefing",
      sensitivity: "informational",
      promptSnippet: "Summarize completed work.",
      payloadSchema: z.strictObject({ summary: z.string() }),
      resolutionSchema: z.strictObject({ acknowledged: z.boolean() }),
      summarizeForVoice: (p) => p.summary,
      summarizeForLlm: (p) => p.summary,
    });
    expect(infoCard.requiresActionDigest).toBe(false);
  });

  test("rejects non-strict schemas, invalid kinds, bad versions, and oversized snippets", () => {
    const valid = {
      kind: "deploy_check",
      version: 1,
      label: "Deploy Check",
      sensitivity: "decision" as const,
      promptSnippet: "Review deployment.",
      payloadSchema: z.object({ env: z.string() }).strict(),
      resolutionSchema: z.object({ ok: z.boolean() }).strict(),
      summarizeForVoice: () => "deploy",
      summarizeForLlm: () => "deploy",
    };

    expect(() => defineActionCard({ ...valid, kind: "Invalid-Kind" })).toThrow(
      /snake_case/,
    );
    expect(() => defineActionCard({ ...valid, version: 0 })).toThrow(
      /positive integer/,
    );
    expect(() =>
      defineActionCard({ ...valid, promptSnippet: "a".repeat(161) }),
    ).toThrow(/promptSnippet/);
    expect(() =>
      defineActionCard({
        ...valid,
        payloadSchema: z.object({ env: z.string() }),
      }),
    ).toThrow(/payloadSchema/);
    expect(() =>
      defineActionCard({
        ...valid,
        resolutionSchema: z.object({ ok: z.boolean() }),
      }),
    ).toThrow(/resolutionSchema/);
  });

  test("computeActionCardDigest is canonical across key ordering and detects payload mutation", async () => {
    const a = await computeActionCardDigest("merge_request", 1, {
      repo: "supabots/core",
      prNumber: 42,
    });
    const b = await computeActionCardDigest("merge_request", 1, {
      prNumber: 42,
      repo: "supabots/core",
    });
    const mutated = await computeActionCardDigest("merge_request", 1, {
      repo: "supabots/core",
      prNumber: 43,
    });

    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
    expect(a).not.toBe(mutated);
  });
});
