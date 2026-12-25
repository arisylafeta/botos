import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ArtifactSnapshot } from "@/lib/artifacts";
import {
  DocPdfRenderer,
  docxXmlToMarkdown,
  isSafeDocumentUrl,
} from "./doc-pdf-renderer";

beforeAll(() => {
  GlobalRegistrator.register();
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

afterEach(() => {
  cleanup();
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
});

function makeSnapshot(
  overrides: Partial<ArtifactSnapshot> = {},
): ArtifactSnapshot {
  return {
    id: "art-doc-1",
    organizationId: "org-1",
    ownerUserId: "user-1",
    originChannelId: "chan-1",
    originBotId: null,
    kind: "doc",
    title: "Quarterly Report.pdf",
    icon: null,
    visibility: "private",
    latestVersion: 1,
    version: 1,
    sourceText: "",
    state: {},
    stateRevision: 1,
    errors: [],
    collections: [],
    errorCount: 0,
    archivedAt: null,
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
    ...overrides,
  };
}

/** Build a minimal uncompressed (stored, method 0) ZIP archive for DOCX tests. */
function buildStoredZip(
  files: Array<{ name: string; content: string }>,
): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = encoder.encode(file.content);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed
    lv.setUint16(6, 0, true); // Flags
    lv.setUint16(8, 0, true); // Compression method 0 (stored)
    lv.setUint16(10, 0, true); // Mod time
    lv.setUint16(12, 0, true); // Mod date
    lv.setUint32(14, 0, true); // CRC32 (not checked by reader)
    lv.setUint32(18, dataBytes.length, true); // Compressed size
    lv.setUint32(22, dataBytes.length, true); // Uncompressed size
    lv.setUint16(26, nameBytes.length, true); // File name length
    lv.setUint16(28, 0, true); // Extra length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0, true); // Flags
    cv.setUint16(10, 0, true); // Method 0 (stored)
    cv.setUint16(12, 0, true); // Mod time
    cv.setUint16(14, 0, true); // Mod date
    cv.setUint32(16, 0, true); // CRC32
    cv.setUint32(20, dataBytes.length, true); // Compressed size
    cv.setUint32(24, dataBytes.length, true); // Uncompressed size
    cv.setUint16(28, nameBytes.length, true); // File name length
    cv.setUint16(30, 0, true); // Extra length
    cv.setUint16(32, 0, true); // Comment length
    cv.setUint16(34, 0, true); // Disk number
    cv.setUint16(36, 0, true); // Internal attrs
    cv.setUint32(38, 0, true); // External attrs
    cv.setUint32(42, offset, true); // Local header offset
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((acc, part) => acc + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // EOCD signature
  ev.setUint16(4, 0, true); // Disk number
  ev.setUint16(6, 0, true); // Start disk
  ev.setUint16(8, files.length, true); // Entries on disk
  ev.setUint16(10, files.length, true); // Total entries
  ev.setUint32(12, centralSize, true); // Central dir size
  ev.setUint32(16, offset, true); // Central dir offset
  ev.setUint16(20, 0, true); // Comment length

  const totalLength = offset + centralSize + eocd.length;
  const output = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    output.set(part, cursor);
    cursor += part.length;
  }
  return output;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

describe("isSafeDocumentUrl", () => {
  test("accepts https and relative /api/ URLs and rejects unsafe schemes", () => {
    expect(isSafeDocumentUrl("https://files.example.com/report.pdf")).toBe(
      true,
    );
    expect(isSafeDocumentUrl("/api/artifacts/123/download")).toBe(true);
    expect(isSafeDocumentUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeDocumentUrl("JAVASCRIPT:alert(1)")).toBe(false);
    expect(isSafeDocumentUrl("data:text/html,<script>alert(1)</script>")).toBe(
      false,
    );
    expect(isSafeDocumentUrl("http://insecure.example.com/report.pdf")).toBe(
      false,
    );
    expect(isSafeDocumentUrl("//evil.example.com/report.pdf")).toBe(false);
    expect(isSafeDocumentUrl("/api/../settings")).toBe(false);
    expect(isSafeDocumentUrl("/api/artifacts/../../settings")).toBe(false);
    expect(isSafeDocumentUrl("/api/artifacts\\..\\settings")).toBe(false);
  });
});

describe("docxXmlToMarkdown", () => {
  test("converts headings, bold/italic runs, lists, and tables to Markdown", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p>
            <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
            <w:r><w:t>Project Brief</w:t></w:r>
          </w:p>
          <w:p>
            <w:r><w:t>Summary with </w:t></w:r>
            <w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r>
            <w:r><w:t> and </w:t></w:r>
            <w:r><w:rPr><w:i/></w:rPr><w:t>italic</w:t></w:r>
            <w:r><w:t> text.</w:t></w:r>
          </w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr>
            <w:r><w:t>First item</w:t></w:r>
          </w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="1"/></w:numPr></w:pPr>
            <w:r><w:t>Nested item</w:t></w:r>
          </w:p>
          <w:tbl>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Revenue</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>$4.2M</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:body>
      </w:document>`;

    const md = docxXmlToMarkdown(xml);
    expect(md).toContain("# Project Brief");
    expect(md).toContain("Summary with **bold** and *italic* text.");
    expect(md).toContain("- First item\n  - Nested item");
    expect(md).toContain(
      "| Metric | Value |\n| --- | --- |\n| Revenue | $4.2M |",
    );
  });

  test("recurses into w:sdt / w:sdtContent and escapes HTML/Markdown chars like <Company Name>", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:sdt>
            <w:sdtContent>
              <w:p>
                <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
                <w:r><w:t>Master Services Agreement</w:t></w:r>
              </w:p>
              <w:p>
                <w:r><w:t>Prepared for </w:t></w:r>
                <w:sdt>
                  <w:sdtContent>
                    <w:r><w:t>&lt;Company Name&gt;</w:t></w:r>
                  </w:sdtContent>
                </w:sdt>
                <w:r><w:t> &amp; Partners.</w:t></w:r>
              </w:p>
            </w:sdtContent>
          </w:sdt>
        </w:body>
      </w:document>`;

    const md = docxXmlToMarkdown(xml);
    expect(md).toContain("# Master Services Agreement");
    expect(md).toContain("Prepared for \\<Company Name\\> \\& Partners.");
  });

  test("escapes [Company Name] with HTML entities, preserves bare URLs, and flattens w:sdt rows/cells in tables", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p>
            <w:r><w:t>Client [Company Name] docs at https://example.com/api_v2?a=1&amp;b=2</w:t></w:r>
          </w:p>
          <w:tbl>
            <w:sdt>
              <w:sdtContent>
                <w:tr>
                  <w:sdt><w:sdtContent><w:tc><w:p><w:r><w:t>Field</w:t></w:r></w:p></w:tc></w:sdtContent></w:sdt>
                  <w:tc><w:p><w:r><w:t>Status</w:t></w:r></w:p></w:tc>
                </w:tr>
              </w:sdtContent>
            </w:sdt>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Audit</w:t></w:r></w:p></w:tc>
              <w:sdt><w:sdtContent><w:tc><w:p><w:r><w:t>Passed</w:t></w:r></w:p></w:tc></w:sdtContent></w:sdt>
            </w:tr>
          </w:tbl>
        </w:body>
      </w:document>`;

    const md = docxXmlToMarkdown(xml);
    expect(md).toContain(
      "Client &#91;Company Name&#93; docs at https://example.com/api_v2?a=1&b=2",
    );
    expect(md).not.toContain("\\[");
    expect(md).not.toContain("\\]");
    expect(md).toContain(
      "| Field | Status |\n| --- | --- |\n| Audit | Passed |",
    );
  });
});

describe("<DocPdfRenderer>", () => {
  test("creates a Blob URL for base64 PDF and revokes it cleanly on unmount", async () => {
    const createdBlobs: Blob[] = [];
    const revokedUrls: string[] = [];

    URL.createObjectURL = ((blob: Blob) => {
      createdBlobs.push(blob);
      return "blob:https://localhost/mock-pdf-url-1";
    }) as typeof URL.createObjectURL;

    URL.revokeObjectURL = ((url: string) => {
      revokedUrls.push(url);
    }) as typeof URL.revokeObjectURL;

    const pdfBase64 = btoa("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF");
    const snapshot = makeSnapshot({
      title: "Architecture.pdf",
      sourceText: `data:application/pdf;base64,${pdfBase64}`,
    });

    const view = render(<DocPdfRenderer snapshot={snapshot} />);

    await waitFor(() => {
      const iframe = view.container.querySelector("iframe");
      expect(iframe).not.toBeNull();
      expect(iframe?.getAttribute("src")).toBe(
        "blob:https://localhost/mock-pdf-url-1",
      );
      expect(iframe?.getAttribute("title")).toBe("Architecture.pdf");
      expect(iframe?.getAttribute("referrerpolicy")).toBe("no-referrer");
    });

    expect(createdBlobs.length).toBe(1);
    expect(createdBlobs[0]?.type).toBe("application/pdf");
    expect(view.getByText("Open / Download PDF")).toBeTruthy();

    view.unmount();
    expect(revokedUrls).toEqual(["blob:https://localhost/mock-pdf-url-1"]);
  });

  test("rejects unsafe javascript: URLs and never renders an iframe", async () => {
    const snapshot = makeSnapshot({
      title: "Evil.pdf",
      state: { format: "pdf", url: "javascript:alert(document.cookie)" },
    });

    const view = render(<DocPdfRenderer snapshot={snapshot} />);

    await waitFor(() => {
      expect(view.getByRole("alert")).toBeTruthy();
      expect(view.container.textContent).toContain("Blocked unsafe PDF URL");
    });

    expect(view.container.querySelector("iframe")).toBeNull();
  });

  test("rejects /api/../settings traversal URLs and never renders an iframe", async () => {
    const snapshot = makeSnapshot({
      title: "Traversal.pdf",
      state: { format: "pdf", url: "/api/../settings" },
    });

    const view = render(<DocPdfRenderer snapshot={snapshot} />);

    await waitFor(() => {
      expect(view.getByRole("alert")).toBeTruthy();
      expect(view.container.textContent).toContain("Blocked unsafe PDF URL");
    });

    expect(view.container.querySelector("iframe")).toBeNull();
  });

  test("renders external https: PDF URLs as an Open PDF in new tab card instead of an iframe", async () => {
    const snapshot = makeSnapshot({
      title: "External Spec.pdf",
      state: { format: "pdf", url: "https://files.example.com/spec.pdf" },
    });

    const view = render(<DocPdfRenderer snapshot={snapshot} />);

    await waitFor(() => {
      const link = view.container.querySelector("a");
      expect(link).not.toBeNull();
      expect(link?.getAttribute("href")).toBe(
        "https://files.example.com/spec.pdf",
      );
      expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link?.getAttribute("target")).toBe("_blank");
      expect(view.getByText("Open PDF in new tab")).toBeTruthy();
    });

    expect(view.container.querySelector("iframe")).toBeNull();
  });

  test("renders parsed DOCX Markdown (including w:sdt and <Company Name>) and Download .docx button", async () => {
    const docXml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:sdt>
            <w:sdtContent>
              <w:p>
                <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
                <w:r><w:t>Executive Summary</w:t></w:r>
              </w:p>
              <w:p>
                <w:r><w:t>Prepared for &lt;Company Name&gt;: all milestones completed on schedule.</w:t></w:r>
              </w:p>
            </w:sdtContent>
          </w:sdt>
        </w:body>
      </w:document>`;

    const zipBytes = buildStoredZip([
      { name: "word/document.xml", content: docXml },
    ]);
    const dataUrl = `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${bytesToBase64(zipBytes)}`;

    const snapshot = makeSnapshot({
      title: "Memo.docx",
      sourceText: dataUrl,
    });

    const view = render(<DocPdfRenderer snapshot={snapshot} />);

    await waitFor(() => {
      expect(view.container.textContent).toContain("Executive Summary");
      expect(view.container.textContent).toContain(
        "Prepared for <Company Name>: all milestones completed on schedule.",
      );
    });

    expect(view.getByText("Download .docx")).toBeTruthy();
  });

  test("renders [Company Name] without triggering math and preserves bare URLs in BotMarkdown", async () => {
    const docXml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p>
            <w:r><w:t>Prepared for [Company Name] — see https://example.com/spec_v2?a=1&amp;b=2</w:t></w:r>
          </w:p>
        </w:body>
      </w:document>`;

    const zipBytes = buildStoredZip([
      { name: "word/document.xml", content: docXml },
    ]);
    const dataUrl = `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${bytesToBase64(zipBytes)}`;

    const snapshot = makeSnapshot({
      title: "Brackets.docx",
      sourceText: dataUrl,
    });

    const view = render(<DocPdfRenderer snapshot={snapshot} />);

    await waitFor(() => {
      expect(view.container.textContent).toContain(
        "Prepared for [Company Name]",
      );
      expect(view.container.textContent).not.toContain("$$");
      const link = view.container.querySelector(
        'a[href="https://example.com/spec_v2?a=1&b=2"]',
      );
      expect(link).not.toBeNull();
    });
  });

  test("shows a clean error state for invalid DOCX archives", async () => {
    const snapshot = makeSnapshot({
      title: "Broken.docx",
      sourceText:
        "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,bm90LWEtemlwLWZpbGU=",
    });

    const view = render(<DocPdfRenderer snapshot={snapshot} />);

    await waitFor(() => {
      expect(view.getByRole("alert")).toBeTruthy();
      expect(view.container.textContent).toContain(
        "Unable to read Word document",
      );
    });
  });
});
