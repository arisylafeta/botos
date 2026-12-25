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
import userEvent from "@testing-library/user-event";
import type { ArtifactSnapshot } from "@/lib/artifacts";
import {
  SHEET_MAX_VISIBLE_COLS,
  SHEET_PAGE_SIZE,
  SheetRenderer,
} from "./sheet-renderer";

function makeSheetSnapshot(
  overrides: Partial<ArtifactSnapshot> = {},
): ArtifactSnapshot {
  return {
    id: "art_sheet_1",
    organizationId: "default",
    ownerUserId: "user_1",
    originChannelId: "chan_1",
    originBotId: null,
    kind: "sheet",
    title: "quarterly-sales.csv",
    icon: "table",
    visibility: "private",
    latestVersion: 1,
    version: 1,
    stateRevision: 0,
    errorCount: 0,
    archivedAt: null,
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
    sourceText: "",
    state: {},
    errors: [],
    collections: [],
    ...overrides,
  };
}

/**
 * Builds a minimal stored (method 0) ZIP buffer containing the given entries.
 * Used to construct a valid multi-sheet `.xlsx` workbook for tab-switching tests.
 */
function buildStoredZip(
  entries: Array<{ name: string; content: string }>,
): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const dataBytes = encoder.encode(entry.content);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed
    lv.setUint16(6, 0, true); // Flags
    lv.setUint16(8, 0, true); // Compression method: stored
    lv.setUint32(14, 0, true); // CRC32 (not verified by reader)
    lv.setUint32(18, dataBytes.length, true); // Compressed size
    lv.setUint32(22, dataBytes.length, true); // Uncompressed size
    lv.setUint16(26, nameBytes.length, true); // Filename length
    lv.setUint16(28, 0, true); // Extra length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0, true); // Flags
    cv.setUint16(10, 0, true); // Compression method: stored
    cv.setUint32(16, 0, true); // CRC32
    cv.setUint32(20, dataBytes.length, true); // Compressed size
    cv.setUint32(24, dataBytes.length, true); // Uncompressed size
    cv.setUint16(28, nameBytes.length, true); // Filename length
    cv.setUint16(30, 0, true); // Extra length
    cv.setUint16(32, 0, true); // Comment length
    cv.setUint32(42, offset, true); // Relative offset of local header
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((acc, part) => acc + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // End of central directory signature
  ev.setUint16(8, entries.length, true); // Entries on this disk
  ev.setUint16(10, entries.length, true); // Total entries
  ev.setUint32(12, centralSize, true); // Central directory size
  ev.setUint32(16, offset, true); // Central directory offset

  const totalLength = offset + centralSize + eocd.length;
  const output = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    output.set(part, cursor);
    cursor += part.length;
  }
  return output;
}

function buildMultiSheetXlsxDataUrl(): string {
  const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheets>
    <sheet name="Revenue" sheetId="1" r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" />
    <sheet name="Expenses" sheetId="2" r:id="rId2" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" />
  </sheets>
</workbook>`;

  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Region</t></si>
  <si><t>Amount</t></si>
  <si><t>North</t></si>
  <si><t>Category</t></si>
  <si><t>Cost</t></si>
  <si><t>Hosting</t></si>
</sst>`;

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>2</v></c>
      <c r="B2"><v>4200</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>3</v></c>
      <c r="B1" t="s"><v>4</v></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>5</v></c>
      <c r="B2"><v>950</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const zipBytes = buildStoredZip([
    { name: "xl/workbook.xml", content: workbookXml },
    { name: "xl/sharedStrings.xml", content: sharedStringsXml },
    { name: "xl/worksheets/sheet1.xml", content: sheet1Xml },
    { name: "xl/worksheets/sheet2.xml", content: sheet2Xml },
  ]);

  let binary = "";
  for (const byte of zipBytes) {
    binary += String.fromCharCode(byte);
  }
  return `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${btoa(binary)}`;
}

let registeredDom = false;

beforeAll(() => {
  if (typeof window === "undefined") {
    GlobalRegistrator.register();
    registeredDom = true;
  }
});

afterEach(() => {
  cleanup();
});

afterAll(() => {
  cleanup();
  if (registeredDom) {
    GlobalRegistrator.unregister();
  }
});

describe("SheetRenderer", () => {
  test("renders CSV headers, rows, row number gutter, and summary pill", async () => {
    const csv = [
      "Product,Units,Revenue",
      "Widget A,10,$120.50",
      "Widget B,2,$45.00",
      'Widget C,100,"$1,200.00"',
    ].join("\n");

    const snapshot = makeSheetSnapshot({ sourceText: csv });
    const { getByText, container } = render(
      <SheetRenderer snapshot={snapshot} />,
    );

    await waitFor(() => {
      expect(getByText("Widget A")).toBeTruthy();
    });

    expect(getByText("Product")).toBeTruthy();
    expect(getByText("Units")).toBeTruthy();
    expect(getByText("Revenue")).toBeTruthy();
    expect(getByText("3 rows · 3 cols")).toBeTruthy();

    const rowHeaders = Array.from(container.querySelectorAll("tbody th")).map(
      (el) => el.textContent?.trim(),
    );
    expect(rowHeaders).toEqual(["1", "2", "3"]);
  });

  test("sorts columns with numeric-aware asc, desc, and none cycle", async () => {
    const csv = ["Item,Count", "Beta,10", "Alpha,2", "Gamma,100"].join("\n");

    const snapshot = makeSheetSnapshot({ sourceText: csv });
    const { getByRole, container } = render(
      <SheetRenderer snapshot={snapshot} />,
    );

    const getFirstColumnValues = () =>
      Array.from(container.querySelectorAll("tbody tr")).map(
        (tr) => tr.querySelector("td")?.textContent?.trim() ?? "",
      );

    await waitFor(() => {
      expect(getFirstColumnValues()).toEqual(["Beta", "Alpha", "Gamma"]);
    });

    const countSortBtn = getByRole("button", { name: "Count" });

    // Click 1: ascending numeric sort (2, 10, 100 -> Alpha, Beta, Gamma)
    fireEvent.click(countSortBtn);
    expect(getFirstColumnValues()).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(countSortBtn.closest("th")?.getAttribute("aria-sort")).toBe(
      "ascending",
    );

    // Click 2: descending numeric sort (100, 10, 2 -> Gamma, Beta, Alpha)
    fireEvent.click(countSortBtn);
    expect(getFirstColumnValues()).toEqual(["Gamma", "Beta", "Alpha"]);
    expect(countSortBtn.closest("th")?.getAttribute("aria-sort")).toBe(
      "descending",
    );

    // Click 3: none -> restores original order (Beta, Alpha, Gamma)
    fireEvent.click(countSortBtn);
    expect(getFirstColumnValues()).toEqual(["Beta", "Alpha", "Gamma"]);
    expect(countSortBtn.closest("th")?.getAttribute("aria-sort")).toBe("none");
  });

  test("filters rows live with search input and updates summary pill", async () => {
    const user = userEvent.setup({ document: globalThis.document });
    const csv = [
      "Name,Department",
      "Alice,Engineering",
      "Bob,Design",
      "Charlie,Engineering",
    ].join("\n");

    const snapshot = makeSheetSnapshot({ sourceText: csv });
    const { getByPlaceholderText, getByText, queryByText } = render(
      <SheetRenderer snapshot={snapshot} />,
    );

    await waitFor(() => {
      expect(getByText("Alice")).toBeTruthy();
    });

    const searchInput = getByPlaceholderText("Search rows…");
    await user.type(searchInput, "design");

    await waitFor(() => {
      expect(queryByText("Alice")).toBeNull();
    });
    expect(getByText("Bob")).toBeTruthy();
    expect(queryByText("Charlie")).toBeNull();
    expect(getByText("1 / 3 rows · 2 cols")).toBeTruthy();

    // Non-matching search shows empty search state with clear button
    await user.clear(searchInput);
    await user.type(searchInput, "nonexistent");
    await waitFor(() => {
      expect(getByText(/No rows match/i)).toBeTruthy();
    });
  });

  test("switches sheets using multi-sheet tab bar for XLSX workbooks", async () => {
    const xlsxDataUrl = buildMultiSheetXlsxDataUrl();
    const snapshot = makeSheetSnapshot({
      title: "financials.xlsx",
      sourceText: xlsxDataUrl,
    });

    const { getByRole, getByText, queryByText } = render(
      <SheetRenderer snapshot={snapshot} />,
    );

    await waitFor(() => {
      expect(getByText("North")).toBeTruthy();
    });

    const revenueTab = getByRole("tab", { name: "Revenue" });
    const expensesTab = getByRole("tab", { name: "Expenses" });
    expect(revenueTab.getAttribute("aria-selected")).toBe("true");
    expect(expensesTab.getAttribute("aria-selected")).toBe("false");
    expect(getByText("4200")).toBeTruthy();

    fireEvent.click(expensesTab);

    expect(expensesTab.getAttribute("aria-selected")).toBe("true");
    expect(revenueTab.getAttribute("aria-selected")).toBe("false");
    expect(getByText("Hosting")).toBeTruthy();
    expect(getByText("950")).toBeTruthy();
    expect(queryByText("North")).toBeNull();
  });

  test("renders clean empty state when source text is blank", async () => {
    const snapshot = makeSheetSnapshot({ sourceText: "   " });
    const { getByText } = render(<SheetRenderer snapshot={snapshot} />);

    await waitFor(() => {
      expect(getByText("This spreadsheet is empty")).toBeTruthy();
    });
  });

  test("paginates sheets exceeding SHEET_PAGE_SIZE with Prev/Next controls", async () => {
    const totalRows = SHEET_PAGE_SIZE + 5;
    const lines = ["Name,Index"];
    for (let i = 1; i <= totalRows; i++) {
      lines.push(`Row ${i},${i}`);
    }

    const snapshot = makeSheetSnapshot({ sourceText: lines.join("\n") });
    const { getByRole, getByText, queryByText, container } = render(
      <SheetRenderer snapshot={snapshot} />,
    );

    await waitFor(() => {
      expect(getByText("Row 1")).toBeTruthy();
    });

    // Page 1 shows first SHEET_PAGE_SIZE rows only
    expect(container.querySelectorAll("tbody tr").length).toBe(SHEET_PAGE_SIZE);
    expect(queryByText(`Row ${SHEET_PAGE_SIZE + 1}`)).toBeNull();
    expect(getByText("Page 1 of 2")).toBeTruthy();

    const prevBtn = getByRole("button", { name: "Previous page" });
    const nextBtn = getByRole("button", { name: "Next page" });
    expect((prevBtn as HTMLButtonElement).disabled).toBe(true);
    expect((nextBtn as HTMLButtonElement).disabled).toBe(false);

    // Navigate to page 2
    fireEvent.click(nextBtn);
    expect(container.querySelectorAll("tbody tr").length).toBe(5);
    expect(getByText(`Row ${SHEET_PAGE_SIZE + 1}`)).toBeTruthy();
    expect(queryByText("Row 1")).toBeNull();
    expect(getByText("Page 2 of 2")).toBeTruthy();
    expect(container.querySelector("tbody th")?.textContent?.trim()).toBe(
      String(SHEET_PAGE_SIZE + 1),
    );
    expect((nextBtn as HTMLButtonElement).disabled).toBe(true);
    expect((prevBtn as HTMLButtonElement).disabled).toBe(false);

    // Navigate back to page 1
    fireEvent.click(prevBtn);
    expect(getByText("Row 1")).toBeTruthy();
    expect(getByText("Page 1 of 2")).toBeTruthy();
  });

  test("caps rendered columns at SHEET_MAX_VISIBLE_COLS and displays notice pill", async () => {
    const totalCols = SHEET_MAX_VISIBLE_COLS + 10;
    const headers = Array.from({ length: totalCols }, (_, i) => `C${i + 1}`);
    const row = Array.from({ length: totalCols }, (_, i) => `V${i + 1}`);
    const csv = [headers.join(","), row.join(",")].join("\n");

    const snapshot = makeSheetSnapshot({ sourceText: csv });
    const { getByText, queryByText, container } = render(
      <SheetRenderer snapshot={snapshot} />,
    );

    await waitFor(() => {
      expect(getByText("V1")).toBeTruthy();
    });

    // Header row has 1 gutter th + SHEET_MAX_VISIBLE_COLS column ths
    expect(container.querySelectorAll("thead th").length).toBe(
      SHEET_MAX_VISIBLE_COLS + 1,
    );
    expect(container.querySelectorAll("tbody td").length).toBe(
      SHEET_MAX_VISIBLE_COLS,
    );
    expect(queryByText(`C${SHEET_MAX_VISIBLE_COLS + 1}`)).toBeNull();
    expect(
      getByText(`Showing ${SHEET_MAX_VISIBLE_COLS} of ${totalCols} columns`),
    ).toBeTruthy();
    expect(getByText(`1 row · ${totalCols} cols`)).toBeTruthy();
  });
});
