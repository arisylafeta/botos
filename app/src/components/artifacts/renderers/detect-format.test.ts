import { describe, expect, test } from "bun:test";
import type { ArtifactSnapshot } from "@/lib/artifacts";
import { detectArtifactFormat, formatBadgeLabel } from "./detect-format";
import type { ArtifactFormat } from "./types";

function makeSnapshot(
  overrides: Partial<ArtifactSnapshot> = {},
): ArtifactSnapshot {
  return {
    id: "art-1",
    organizationId: "org-1",
    ownerUserId: "user-1",
    originChannelId: null,
    originBotId: null,
    kind: "doc",
    title: "Untitled",
    icon: null,
    visibility: "private",
    latestVersion: 1,
    stateRevision: 1,
    errorCount: 0,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
    sourceText: "",
    state: {},
    errors: [],
    collections: [],
    ...overrides,
  };
}

describe("detectArtifactFormat", () => {
  test("detects format from state.format", () => {
    expect(
      detectArtifactFormat(makeSnapshot({ state: { format: "html" } })),
    ).toBe("html");
    expect(
      detectArtifactFormat(makeSnapshot({ state: { format: "slides" } })),
    ).toBe("slides");
    expect(
      detectArtifactFormat(makeSnapshot({ state: { format: "PDF" } })),
    ).toBe("pdf");
    expect(
      detectArtifactFormat(makeSnapshot({ state: { format: "docx" } })),
    ).toBe("docx");
    expect(
      detectArtifactFormat(makeSnapshot({ state: { format: "xlsx" } })),
    ).toBe("sheet");
    expect(
      detectArtifactFormat(makeSnapshot({ state: { format: "source" } })),
    ).toBe("source");
  });

  test("detects format from state.mimeType, state.dataUrl, and state.url", () => {
    expect(
      detectArtifactFormat(
        makeSnapshot({ state: { mimeType: "application/pdf; charset=utf-8" } }),
      ),
    ).toBe("pdf");
    expect(
      detectArtifactFormat(
        makeSnapshot({
          state: {
            mimeType:
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          },
        }),
      ),
    ).toBe("docx");
    expect(
      detectArtifactFormat(
        makeSnapshot({
          state: {
            dataUrl:
              "data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,UEs=",
          },
        }),
      ),
    ).toBe("slides");
    expect(
      detectArtifactFormat(
        makeSnapshot({
          state: { url: "/api/files/quarterly-report.pdf?download=1" },
        }),
      ),
    ).toBe("pdf");
    expect(
      detectArtifactFormat(
        makeSnapshot({ state: { slides: [{ markdown: "# Intro" }] } }),
      ),
    ).toBe("slides");
  });

  test("detects format from title file extension", () => {
    const cases: Array<[string, ArtifactFormat]> = [
      ["landing.html", "html"],
      ["PREVIEW.HTM", "html"],
      ["notes.md", "markdown"],
      ["README.markdown", "markdown"],
      ["metrics.csv", "sheet"],
      ["export.tsv", "sheet"],
      ["budget.xlsx", "sheet"],
      ["pitch-deck.pptx", "slides"],
      ["contract.docx", "docx"],
      ["invoice.pdf", "pdf"],
      ["script.py", "source"],
      ["index.ts", "source"],
      ["App.tsx", "source"],
      ["bundle.js", "source"],
      ["Component.jsx", "source"],
      ["package.json", "source"],
      ["config.yaml", "source"],
      ["docker-compose.yml", "source"],
      ["deploy.sh", "source"],
      ["schema.sql", "source"],
      ["styles.css", "source"],
      ["main.rs", "source"],
      ["server.go", "source"],
      ["Main.java", "source"],
      ["Rakefile.rb", "source"],
      ["Cargo.toml", "source"],
      ["sitemap.xml", "source"],
    ];

    for (const [title, expected] of cases) {
      expect(detectArtifactFormat(makeSnapshot({ title }))).toBe(expected);
    }
  });

  test("uses kind === sheet directly when no override is present", () => {
    expect(
      detectArtifactFormat(
        makeSnapshot({ kind: "sheet", title: "Q4 Pipeline", sourceText: "" }),
      ),
    ).toBe("sheet");

    // Sheet kind takes precedence over code-file extensions like .json.
    expect(
      detectArtifactFormat(
        makeSnapshot({
          kind: "sheet",
          title: "sales.json",
          sourceText: '[{"region":"US","revenue":100}]',
        }),
      ),
    ).toBe("sheet");
  });

  test("does not treat prose titles with whitespace ending in code extensions as source", () => {
    expect(
      detectArtifactFormat(
        makeSnapshot({
          kind: "doc",
          title: "Intro to Node.js",
          sourceText: "# Intro to Node.js\n\nWelcome!",
        }),
      ),
    ).toBe("markdown");

    expect(
      detectArtifactFormat(
        makeSnapshot({
          kind: "doc",
          title: "Migrating to Next.js",
          sourceText: "# Migration Guide",
        }),
      ),
    ).toBe("markdown");
  });

  test("sniffs HTML from sourceText", () => {
    expect(
      detectArtifactFormat(
        makeSnapshot({
          sourceText: "<!DOCTYPE html><html><body><h1>Hi</h1></body></html>",
        }),
      ),
    ).toBe("html");

    expect(
      detectArtifactFormat(
        makeSnapshot({
          sourceText: "<html lang='en'><body>Hello</body></html>",
        }),
      ),
    ).toBe("html");

    expect(
      detectArtifactFormat(
        makeSnapshot({
          sourceText:
            "<div id='app'>Hi</div><style>#app{color:red}</style><script>console.log(1)</script>",
        }),
      ),
    ).toBe("html");

    // Markdown containing HTML/CSS/JS inside fenced code blocks must stay markdown.
    const markdownWithHtmlFence = [
      "# Frontend Snippet",
      "",
      "```html",
      "<div id='app'>Hi</div>",
      "<style>#app { color: red; }</style>",
      "<script>console.log(1);</script>",
      "```",
    ].join("\n");
    expect(
      detectArtifactFormat(
        makeSnapshot({
          title: "Frontend Guide",
          sourceText: markdownWithHtmlFence,
        }),
      ),
    ).toBe("markdown");
  });

  test("sniffs PDF and OOXML data URLs from sourceText", () => {
    expect(
      detectArtifactFormat(
        makeSnapshot({
          sourceText: "data:application/pdf;base64,JVBERi0xLjQK",
        }),
      ),
    ).toBe("pdf");

    expect(
      detectArtifactFormat(
        makeSnapshot({
          sourceText:
            "data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,UEsDBBQ=",
        }),
      ),
    ).toBe("sheet");

    expect(
      detectArtifactFormat(
        makeSnapshot({
          sourceText:
            "data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,UEsDBBQ=",
        }),
      ),
    ).toBe("slides");

    expect(
      detectArtifactFormat(
        makeSnapshot({
          sourceText:
            "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,UEsDBBQ=",
        }),
      ),
    ).toBe("docx");
  });

  test("sniffs Marp slides and does not misclassify ordinary Markdown with horizontal rules", () => {
    const marpDeck = [
      "---",
      "marp: true",
      "theme: default",
      "---",
      "# Slide 1",
      "---",
      "# Slide 2",
    ].join("\n");

    expect(
      detectArtifactFormat(
        makeSnapshot({ title: "roadmap.md", sourceText: marpDeck }),
      ),
    ).toBe("slides");

    const regularMarkdown = [
      "# Section 1",
      "Some text.",
      "---",
      "## Section 2",
      "More text.",
      "---",
      "## Section 3",
    ].join("\n");

    expect(
      detectArtifactFormat(
        makeSnapshot({ title: "Design Doc", sourceText: regularMarkdown }),
      ),
    ).toBe("markdown");
  });

  test("sniffs CSV/TSV in doc artifacts without false-positiving on prose", () => {
    const csv = [
      "Name,Role,Department",
      "Alice,Engineer,Platform",
      "Bob,Designer,Product",
    ].join("\n");
    expect(detectArtifactFormat(makeSnapshot({ sourceText: csv }))).toBe(
      "sheet",
    );

    const prose = [
      "Hello, team.",
      "Please review the attached notes, and share feedback.",
    ].join("\n");
    expect(detectArtifactFormat(makeSnapshot({ sourceText: prose }))).toBe(
      "markdown",
    );
  });

  test("falls back to markdown for doc and source for unknown kinds", () => {
    expect(
      detectArtifactFormat(
        makeSnapshot({ kind: "doc", sourceText: "# Hello\n\nWorld" }),
      ),
    ).toBe("markdown");

    expect(
      detectArtifactFormat(
        makeSnapshot({
          kind: "widget",
          title: "Raw Output",
          sourceText: "plain log output",
        }),
      ),
    ).toBe("source");
  });
});

describe("formatBadgeLabel", () => {
  test("returns expected labels for every ArtifactFormat", () => {
    expect(formatBadgeLabel("markdown")).toBe("Document");
    expect(formatBadgeLabel("html")).toBe("HTML");
    expect(formatBadgeLabel("sheet")).toBe("Spreadsheet");
    expect(formatBadgeLabel("slides")).toBe("Slides");
    expect(formatBadgeLabel("docx")).toBe("Word Doc");
    expect(formatBadgeLabel("pdf")).toBe("PDF");
    expect(formatBadgeLabel("source")).toBe("Source");
  });
});
