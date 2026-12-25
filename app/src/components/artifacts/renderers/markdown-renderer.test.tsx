import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ArtifactSnapshot } from "@/lib/artifacts";
import { MarkdownRenderer } from "./markdown-renderer";

beforeAll(() => {
  GlobalRegistrator.register();
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

afterEach(() => {
  cleanup();
});

function makeSnapshot(
  sourceText: string,
  overrides: Partial<ArtifactSnapshot> = {},
): ArtifactSnapshot {
  return {
    id: "art_doc_1",
    organizationId: "org_1",
    ownerUserId: "user_1",
    originChannelId: "chan_1",
    originBotId: "bot_1",
    kind: "doc",
    title: "Quarterly Research Brief.md",
    icon: "file-text",
    visibility: "private",
    latestVersion: 1,
    version: 1,
    stateRevision: 0,
    errorCount: 0,
    archivedAt: null,
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
    sourceText,
    state: {},
    errors: [],
    collections: [],
    ...overrides,
  };
}

describe("MarkdownRenderer", () => {
  test("renders headings, reading stats, and collapsible outline when >= 3 headings", () => {
    const markdown = [
      "# Executive Summary",
      "",
      "This brief summarizes the Q4 portfolio performance across all regions.",
      "",
      "## Key Findings",
      "",
      "Growth accelerated in enterprise accounts.",
      "",
      "### Next Steps",
      "",
      "Expand coverage in Q1.",
      "",
      "```bash",
      "# Not a heading inside fenced code",
      "echo ok",
      "```",
    ].join("\n");

    const view = render(<MarkdownRenderer snapshot={makeSnapshot(markdown)} />);

    expect(view.container.querySelector("h1")?.textContent).toBe(
      "Executive Summary",
    );
    expect(view.container.querySelector("h2")?.textContent).toBe(
      "Key Findings",
    );
    expect(view.container.querySelector("h3")?.textContent).toBe("Next Steps");

    const meta = view.container.querySelector('[data-slot="markdown-meta"]');
    expect(meta?.textContent).toContain("words");
    expect(meta?.textContent).toContain("min read");

    // Outline toggle appears for >= 3 headings and ignores headings inside fenced code blocks.
    const toggle = view.getByRole("button", { name: /Outline/i });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("(3)");
    expect(
      view.container.querySelector('[data-slot="markdown-outline"]'),
    ).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const outline = view.getByRole("navigation", { name: "Document outline" });
    expect(outline.textContent).toContain("Executive Summary");
    expect(outline.textContent).toContain("Key Findings");
    expect(outline.textContent).toContain("Next Steps");
    expect(outline.textContent).not.toContain("Not a heading");
  });

  test("omits outline toggle when fewer than 3 headings exist", () => {
    const markdown = "# Only Title\n\n## One Section\n\nShort body paragraph.";
    const view = render(<MarkdownRenderer snapshot={makeSnapshot(markdown)} />);

    expect(view.container.querySelector("h1")?.textContent).toBe("Only Title");
    expect(view.queryByRole("button", { name: /Outline/i })).toBeNull();
  });

  test("renders clickable external links safely with target=_blank and rel=noreferrer noopener", () => {
    const markdown =
      "Read the [Annual Report](https://example.com/report) for full figures.";
    const view = render(<MarkdownRenderer snapshot={makeSnapshot(markdown)} />);

    const link = view.getByRole("link", { name: "Annual Report" });
    expect(link.getAttribute("href")).toBe("https://example.com/report");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noreferrer noopener");
  });

  test("renders GFM tables inside a scrollable table wrapper", () => {
    const markdown = [
      "| Region | Revenue | Growth |",
      "| --- | ---: | ---: |",
      "| North America | $4.2M | +18% |",
      "| Europe | $2.9M | +24% |",
    ].join("\n");

    const view = render(<MarkdownRenderer snapshot={makeSnapshot(markdown)} />);

    const table = view.container.querySelector("table");
    expect(table).not.toBeNull();
    expect(view.container.textContent).toContain("Region");
    expect(view.container.textContent).toContain("North America");
    expect(view.container.textContent).toContain("$4.2M");
    expect(view.container.textContent).toContain("+24%");

    const wrapper = view.container.querySelector(
      '[data-streamdown="table-wrapper"]',
    );
    expect(wrapper).not.toBeNull();
  });

  test("renders clean empty state for empty or whitespace-only source", () => {
    const emptyView = render(<MarkdownRenderer snapshot={makeSnapshot("")} />);
    expect(
      emptyView.container.querySelector('[data-slot="markdown-empty-state"]'),
    ).not.toBeNull();
    expect(emptyView.container.textContent).toContain("This document is empty");
    emptyView.unmount();

    const whitespaceView = render(
      <MarkdownRenderer snapshot={makeSnapshot("   \n\t  ")} />,
    );
    expect(
      whitespaceView.container.querySelector(
        '[data-slot="markdown-empty-state"]',
      ),
    ).not.toBeNull();
    expect(whitespaceView.container.textContent).toContain(
      "This document is empty",
    );
  });
});
