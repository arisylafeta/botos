import { describe, expect, test } from "bun:test";
import type { LiveVisualArtifact } from "../src/voice/live-sideband";
import {
  createPresentOnStageTool,
  MAX_STAGE_HIGHLIGHT_CHARS,
  MAX_STAGE_HIGHLIGHTS,
  MAX_STAGE_PAYLOAD_BYTES,
  MAX_STAGE_TITLE_CHARS,
} from "../src/voice/stage-tool";

const execCtx = (aborted = false) => {
  const controller = new AbortController();
  if (aborted) controller.abort("cancelled");
  return { toolCallId: "tc-stage-1", signal: controller.signal };
};

describe("createPresentOnStageTool", () => {
  test("accepts valid html, svg, markdown, and code artifacts and invokes onVisual", async () => {
    const presented: LiveVisualArtifact[] = [];
    const tool = createPresentOnStageTool((artifact) =>
      presented.push(artifact),
    );

    expect(tool.definition.name).toBe("present_on_stage");

    const cases: Array<{
      kind: LiveVisualArtifact["kind"];
      title: string;
      payload: string;
      language?: string;
    }> = [
      {
        kind: "html",
        title: "Pricing Comparison",
        payload: "<section><h1>Slack vs Linear</h1></section>",
      },
      {
        kind: "svg",
        title: "System Architecture",
        payload:
          '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>',
      },
      {
        kind: "markdown",
        title: "Rollout Plan",
        payload: "## Step 1\n- Ship P2A-2\n- Verify tests",
      },
      {
        kind: "code",
        title: "Stage Tool Handler",
        payload: "export const ok = true;\n",
        language: "ts",
      },
    ];

    for (const c of cases) {
      const result = await tool.execute(c, execCtx());
      expect(result).toBe(
        `Presented "${c.title}" on the main stage. Speak a brief 1–2 sentence walkthrough instead of reading the content aloud.`,
      );
    }

    expect(presented).toHaveLength(4);
    for (let i = 0; i < cases.length; i += 1) {
      const item = presented[i]!;
      const expected = cases[i]!;
      expect(item.id).toMatch(/^[0-9a-f-]{36}$/i);
      expect(item.kind).toBe(expected.kind);
      expect(item.title).toBe(expected.title);
      expect(item.payload).toBe(expected.payload);
      expect(item.language).toBe(expected.language);
      expect(Number.isNaN(Date.parse(item.updatedAt))).toBe(false);
    }
  });

  test("rejects payloads exceeding 64 KB UTF-8 bytes without invoking onVisual", async () => {
    const presented: LiveVisualArtifact[] = [];
    const tool = createPresentOnStageTool((artifact) =>
      presented.push(artifact),
    );

    // Exact 64 KB ASCII payload succeeds.
    const exactLimit = "a".repeat(MAX_STAGE_PAYLOAD_BYTES);
    const okResult = await tool.execute(
      { kind: "markdown", title: "Exact Limit", payload: exactLimit },
      execCtx(),
    );
    expect(String(okResult)).toContain('Presented "Exact Limit"');
    expect(presented).toHaveLength(1);

    // 1 byte over ASCII fails.
    const overAscii = "a".repeat(MAX_STAGE_PAYLOAD_BYTES + 1);
    const errAscii = await tool.execute(
      { kind: "markdown", title: "Too Big", payload: overAscii },
      execCtx(),
    );
    expect(String(errAscii)).toContain("Payload too large");
    expect(String(errAscii)).toContain(String(MAX_STAGE_PAYLOAD_BYTES));
    expect(presented).toHaveLength(1);

    // Multi-byte UTF-8: fewer than 65,536 chars, but > 65,536 bytes.
    const multibyte = "🚀".repeat(20_000); // 20k chars, 80k bytes
    expect(multibyte.length).toBeLessThan(MAX_STAGE_PAYLOAD_BYTES);
    expect(Buffer.byteLength(multibyte, "utf8")).toBeGreaterThan(
      MAX_STAGE_PAYLOAD_BYTES,
    );
    const errMulti = await tool.execute(
      { kind: "html", title: "Emoji Flood", payload: multibyte },
      execCtx(),
    );
    expect(String(errMulti)).toContain("Payload too large");
    expect(presented).toHaveLength(1);
  });

  test("bounds title and highlights, validates tones, and stamps UUIDs", async () => {
    const presented: LiveVisualArtifact[] = [];
    const tool = createPresentOnStageTool((artifact) =>
      presented.push(artifact),
    );

    const longTitle = `   ${"T".repeat(MAX_STAGE_TITLE_CHARS + 50)}   `;
    const longLabel = `  ${"H".repeat(MAX_STAGE_HIGHLIGHT_CHARS + 30)}  `;
    const highlights = [
      { label: longLabel, tone: "green" },
      { label: "  Latency < 200ms  ", tone: "info" },
      { label: "Needs review", tone: "amber" },
      { label: "Unknown tone ignored", tone: "red" },
      { label: "   " }, // blank -> skipped
      { label: "Fifth pill" },
      { label: "Sixth pill" },
      { label: "Seventh pill dropped" },
    ];

    const result = await tool.execute(
      {
        kind: "html",
        title: longTitle,
        payload: "<div>ok</div>",
        highlights,
      },
      execCtx(),
    );

    expect(presented).toHaveLength(1);
    const artifact = presented[0]!;
    expect(artifact.title).toHaveLength(MAX_STAGE_TITLE_CHARS);
    expect(artifact.title).toBe("T".repeat(MAX_STAGE_TITLE_CHARS));
    expect(String(result)).toContain(`Presented "${artifact.title}"`);

    expect(artifact.highlights).toBeDefined();
    expect(artifact.highlights).toHaveLength(MAX_STAGE_HIGHLIGHTS);
    expect(artifact.highlights![0]!.label).toBe(
      "H".repeat(MAX_STAGE_HIGHLIGHT_CHARS),
    );
    expect(artifact.highlights![0]!.tone).toBe("green");
    expect(artifact.highlights![1]!.label).toBe("Latency < 200ms");
    expect(artifact.highlights![1]!.tone).toBe("info");
    expect(artifact.highlights![2]!.tone).toBe("amber");
    expect(artifact.highlights![3]!.label).toBe("Unknown tone ignored");
    expect(artifact.highlights![3]!.tone).toBeUndefined();
    expect(artifact.highlights![4]!.label).toBe("Fifth pill");
    expect(artifact.highlights![5]!.label).toBe("Sixth pill");

    for (const pill of artifact.highlights!) {
      expect(pill.id).toMatch(/^[0-9a-f-]{36}$/i);
    }
  });

  test("rejects invalid kind, empty title/payload, non-object args, and aborted signals", async () => {
    const presented: LiveVisualArtifact[] = [];
    const tool = createPresentOnStageTool((artifact) =>
      presented.push(artifact),
    );

    const badKind = await tool.execute(
      { kind: "pdf", title: "Spec", payload: "content" },
      execCtx(),
    );
    expect(String(badKind)).toContain("Invalid kind");

    const emptyTitle = await tool.execute(
      { kind: "markdown", title: "   ", payload: "content" },
      execCtx(),
    );
    expect(String(emptyTitle)).toContain("Invalid title");

    const emptyPayload = await tool.execute(
      { kind: "markdown", title: "Title", payload: "   " },
      execCtx(),
    );
    expect(String(emptyPayload)).toContain("Invalid payload");

    const nonObject = await tool.execute("not-an-object", execCtx());
    expect(String(nonObject)).toContain("Invalid arguments");

    await expect(
      tool.execute(
        { kind: "markdown", title: "Title", payload: "Body" },
        execCtx(true),
      ),
    ).rejects.toThrow("aborted");

    expect(presented).toHaveLength(0);
  });
});
