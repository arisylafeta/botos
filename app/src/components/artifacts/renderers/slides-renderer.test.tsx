import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ArtifactSnapshot } from "@/lib/artifacts";
import { parseSlides } from "./slides-parser";
import { SlidesRenderer } from "./slides-renderer";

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
  overrides: Partial<ArtifactSnapshot> = {},
): ArtifactSnapshot {
  return {
    id: "art_slides_1",
    organizationId: "org_1",
    ownerUserId: "user_1",
    originChannelId: "chan_1",
    originBotId: "bot_1",
    kind: "doc",
    title: "Q4 Roadmap.md",
    icon: null,
    visibility: "private",
    latestVersion: 1,
    version: 1,
    sourceText: "",
    state: {},
    stateRevision: 0,
    errors: [],
    collections: [],
    errorCount: 0,
    archivedAt: null,
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
    ...overrides,
  };
}

/** Build a minimal stored (method 0) ZIP archive for OOXML .pptx testing. */
function buildStoredZip(files: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;
  let entryCount = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const dataBytes = encoder.encode(content);
    entryCount += 1;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(8, 0, true); // stored
    localView.setUint32(18, dataBytes.length, true);
    localView.setUint32(22, dataBytes.length, true);
    localView.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    localChunks.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(centralHeader.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(10, 0, true); // stored
    centralView.setUint32(20, dataBytes.length, true);
    centralView.setUint32(24, dataBytes.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralChunks.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralChunks.reduce((sum, c) => sum + c.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entryCount, true);
  eocdView.setUint16(10, entryCount, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of [...localChunks, ...centralChunks, eocd]) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}

describe("parseSlides", () => {
  test("strips YAML frontmatter and splits Markdown on standalone --- while ignoring fenced ---", async () => {
    const sourceText = [
      "---",
      "marp: true",
      "theme: default",
      "---",
      "",
      "# Welcome",
      "Intro paragraph",
      "",
      "---",
      "",
      "# Code Sample",
      "```yaml",
      "---",
      "key: value",
      "---",
      "```",
      "",
      "~~~md",
      "---",
      "~~~",
      "",
      "---",
      "",
      "## Summary",
      "- Point A",
      "- Point B",
    ].join("\n");

    const slides = await parseSlides(makeSnapshot({ sourceText }));

    expect(slides).toHaveLength(3);
    expect(slides[0]).toMatchObject({ index: 0, title: "Welcome" });
    expect(slides[1]).toMatchObject({ index: 1, title: "Code Sample" });
    expect(slides[1].markdown).toContain("```yaml\n---\nkey: value\n---\n```");
    expect(slides[1].markdown).toContain("~~~md\n---\n~~~");
    expect(slides[2]).toMatchObject({ index: 2, title: "Summary" });
  });

  test("parses JSON slides from state.slides and sourceText", async () => {
    const fromState = await parseSlides(
      makeSnapshot({
        state: {
          slides: [
            {
              title: "Vision",
              bullets: ["Fast", "Reliable"],
              notes: "Emphasize speed.",
            },
            { markdown: "# Metrics\n\n99.99% uptime" },
          ],
        },
      }),
    );

    expect(fromState).toHaveLength(2);
    expect(fromState[0]).toEqual({
      index: 0,
      title: "Vision",
      markdown: "# Vision\n\n- Fast\n- Reliable",
      notes: "Emphasize speed.",
    });
    expect(fromState[1]).toMatchObject({
      index: 1,
      title: "Metrics",
      markdown: "# Metrics\n\n99.99% uptime",
    });

    const fromSource = await parseSlides(
      makeSnapshot({
        sourceText: JSON.stringify({
          slides: [{ title: "Only Slide", content: "Hello JSON" }],
        }),
      }),
    );
    expect(fromSource).toHaveLength(1);
    expect(fromSource[0].title).toBe("Only Slide");
  });

  test("extracts OOXML .pptx slides sorted numerically with headings, bullets, and notes", async () => {
    const zipBytes = buildStoredZip({
      "ppt/slides/slide10.xml":
        '<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Tenth Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      "ppt/slides/slide2.xml":
        "<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Second Slide</a:t></a:r></a:p><a:p><a:r><a:t>Bullet One</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>",
      "ppt/slides/slide1.xml":
        '<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>R&amp;D Update</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:p><a:pPr lvl="1"/><a:r><a:t>Nested Item</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      "ppt/notesSlides/notesSlide1.xml":
        "<p:notes><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Keep intro brief.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>",
    });

    const base64 = Buffer.from(zipBytes).toString("base64");
    const dataUrl = `data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,${base64}`;

    const slides = await parseSlides(
      makeSnapshot({ title: "deck.pptx", sourceText: dataUrl }),
    );

    expect(slides).toHaveLength(3);
    expect(slides[0].title).toBe("R&D Update");
    expect(slides[0].markdown).toContain("# R&D Update");
    expect(slides[0].markdown).toContain("  - Nested Item");
    expect(slides[0].notes).toBe("Keep intro brief.");
    expect(slides[1].title).toBe("Second Slide");
    expect(slides[1].markdown).toContain("- Bullet One");
    expect(slides[2].title).toBe("Tenth Slide");
  });

  test("orders .pptx slides via presentation.xml sldIdLst and maps notesSlide via slide .rels", async () => {
    const zipBytes = buildStoredZip({
      "ppt/presentation.xml":
        '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId1"/><p:sldId id="258" r:id="rId2"/></p:sldIdLst></p:presentation>',
      "ppt/_rels/presentation.xml.rels":
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/></Relationships>',
      "ppt/slides/slide1.xml":
        '<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Middle Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      "ppt/slides/slide2.xml":
        '<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Last Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      "ppt/slides/slide3.xml":
        '<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>First By Presentation Order</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      "ppt/slides/_rels/slide3.xml.rels":
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide99.xml"/></Relationships>',
      "ppt/notesSlides/notesSlide99.xml":
        "<p:notes><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Mapped via slide3 rels.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>",
    });

    const base64 = Buffer.from(zipBytes).toString("base64");
    const dataUrl = `data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,${base64}`;

    const slides = await parseSlides(
      makeSnapshot({ title: "reordered.pptx", sourceText: dataUrl }),
    );

    expect(slides.map((s) => s.title)).toEqual([
      "First By Presentation Order",
      "Middle Slide",
      "Last Slide",
    ]);
    expect(slides[0].notes).toBe("Mapped via slide3 rels.");
  });

  test("does not attach notesSlide{N}.xml when slide .rels exists without a notesSlide relationship", async () => {
    const zipBytes = buildStoredZip({
      "ppt/slides/slide1.xml":
        '<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>No Notes Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      "ppt/slides/_rels/slide1.xml.rels":
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>',
      "ppt/notesSlides/notesSlide1.xml":
        "<p:notes><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Unrelated notes for another slide.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>",
    });

    const base64 = Buffer.from(zipBytes).toString("base64");
    const dataUrl = `data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,${base64}`;

    const slides = await parseSlides(
      makeSnapshot({ title: "no-notes-rel.pptx", sourceText: dataUrl }),
    );

    expect(slides).toHaveLength(1);
    expect(slides[0].title).toBe("No Notes Slide");
    expect(slides[0].notes).toBeUndefined();
  });
});

describe("SlidesRenderer", () => {
  const deckMarkdown = [
    "---",
    "marp: true",
    "---",
    "# Slide One",
    "First slide body",
    "---",
    "# Slide Two",
    "```",
    "---",
    "```",
    "Second slide body",
    "---",
    "# Slide Three",
    "Final slide body",
  ].join("\n");

  test("navigates slides via Prev/Next buttons, pill strip, and ArrowLeft/ArrowRight keys", async () => {
    const { container, getByRole, getByText } = render(
      <SlidesRenderer snapshot={makeSnapshot({ sourceText: deckMarkdown })} />,
    );

    await waitFor(() => {
      expect(
        container.querySelector('[data-slot="slides-counter"]')?.textContent,
      ).toBe("1 / 3");
    });

    expect(getByText("First slide body")).toBeTruthy();

    const prevButton = getByRole("button", { name: "Previous slide" });
    const nextButton = getByRole("button", { name: "Next slide" });
    expect((prevButton as HTMLButtonElement).disabled).toBe(true);
    expect((nextButton as HTMLButtonElement).disabled).toBe(false);

    // Click Next -> Slide 2
    fireEvent.click(nextButton);
    expect(
      container.querySelector('[data-slot="slides-counter"]')?.textContent,
    ).toBe("2 / 3");
    expect(getByText("Second slide body")).toBeTruthy();

    // Keyboard ArrowRight -> Slide 3
    const stageRoot = container.querySelector(
      '[data-slot="slides-renderer"]',
    ) as HTMLElement;
    stageRoot.focus();
    fireEvent.keyDown(stageRoot, { key: "ArrowRight" });
    expect(
      container.querySelector('[data-slot="slides-counter"]')?.textContent,
    ).toBe("3 / 3");
    expect(getByText("Final slide body")).toBeTruthy();
    expect((nextButton as HTMLButtonElement).disabled).toBe(true);

    // Keyboard ArrowLeft -> Slide 2
    fireEvent.keyDown(stageRoot, { key: "ArrowLeft" });
    expect(
      container.querySelector('[data-slot="slides-counter"]')?.textContent,
    ).toBe("2 / 3");

    // Click first pill in strip -> Slide 1
    const firstTab = getByRole("tab", { name: /Slide One/ });
    fireEvent.click(firstTab);
    expect(
      container.querySelector('[data-slot="slides-counter"]')?.textContent,
    ).toBe("1 / 3");
  });

  test("renders empty state when presentation has no slides", async () => {
    const { getByText } = render(
      <SlidesRenderer snapshot={makeSnapshot({ sourceText: "   " })} />,
    );

    await waitFor(() => {
      expect(getByText("No slides found")).toBeTruthy();
    });
  });

  test("renders error state when .pptx archive is invalid", async () => {
    const { getByRole, getByText } = render(
      <SlidesRenderer
        snapshot={makeSnapshot({
          title: "broken.pptx",
          sourceText:
            "data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,bm90LWEtemlw",
        })}
      />,
    );

    await waitFor(() => {
      expect(getByRole("alert")).toBeTruthy();
    });
    expect(getByText("Unable to display presentation")).toBeTruthy();
  });
});
