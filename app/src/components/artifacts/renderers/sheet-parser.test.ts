import { describe, expect, test } from "bun:test";
import type { ArtifactSnapshot } from "@/lib/artifacts";
import { parseSpreadsheet, sheetToCsv } from "./sheet-parser";

function makeSnapshot(
  overrides: Partial<ArtifactSnapshot> = {},
): ArtifactSnapshot {
  return {
    id: "art_1",
    organizationId: "org_1",
    ownerUserId: "usr_1",
    originChannelId: null,
    originBotId: null,
    kind: "sheet",
    title: "Sales Data.csv",
    icon: null,
    visibility: "workspace",
    latestVersion: 1,
    version: 1,
    stateRevision: 1,
    errorCount: 0,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sourceText: "",
    state: {},
    errors: [],
    collections: [],
    ...overrides,
  };
}

/**
 * Builds a minimal stored (compression method 0) ZIP archive in pure JS
 * so we can test end-to-end XLSX multi-sheet parsing without external fixtures.
 */
function buildStoredZip(files: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const dataBytes = encoder.encode(content);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed
    lv.setUint16(6, 0, true); // Flags
    lv.setUint16(8, 0, true); // Compression method 0 (stored)
    lv.setUint32(14, 0, true); // CRC-32 (0 for test)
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
    cv.setUint16(10, 0, true); // Compression method 0
    cv.setUint32(16, 0, true); // CRC-32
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

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // EOCD signature
  ev.setUint16(8, centralParts.length, true);
  ev.setUint16(10, centralParts.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const totalSize = offset + centralSize + eocd.length;
  const output = new Uint8Array(totalSize);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    output.set(part, pos);
    pos += part.length;
  }
  return output;
}

describe("parseSpreadsheet", () => {
  test("parses RFC-4180 CSV with quoted fields, embedded commas, doubled quotes, and CRLF/LF newlines inside quotes", async () => {
    const csv = [
      'Name,Notes,"Quoted, Header"',
      '"Smith, Jane","She said ""hello""\r\nand waved","Line 1\nLine 2"',
      "Bob,,Simple",
      '"Alice ""Ace""","Trailing, comma,",42',
    ].join("\r\n");

    const wb = await parseSpreadsheet(
      makeSnapshot({ sourceText: `${csv}\r\n` }),
    );
    expect(wb.sourceFormat).toBe("csv");
    expect(wb.sheets).toHaveLength(1);
    expect(wb.sheets[0].name).toBe("Sales Data");
    expect(wb.sheets[0].headers).toEqual(["Name", "Notes", "Quoted, Header"]);
    expect(wb.sheets[0].rows).toEqual([
      ["Smith, Jane", 'She said "hello"\r\nand waved', "Line 1\nLine 2"],
      ["Bob", "", "Simple"],
      ['Alice "Ace"', "Trailing, comma,", "42"],
    ]);
  });

  test("strips UTF-8 BOM and pads ragged CSV rows", async () => {
    const csv = "\uFEFFColA,ColB\n1,2,3\n4\n";
    const wb = await parseSpreadsheet(makeSnapshot({ sourceText: csv }));
    expect(wb.sourceFormat).toBe("csv");
    expect(wb.sheets[0].headers).toEqual(["ColA", "ColB", ""]);
    expect(wb.sheets[0].rows).toEqual([
      ["1", "2", "3"],
      ["4", "", ""],
    ]);
  });

  test("auto-detects TSV delimiter when tabs are present", async () => {
    const tsv =
      'Ticker\tPrice\tNote\nAAPL\t189.50\t"Up\t1%"\nMSFT\t420.10\tSteady';
    const wb = await parseSpreadsheet(
      makeSnapshot({ title: "Portfolio", sourceText: tsv }),
    );
    expect(wb.sourceFormat).toBe("tsv");
    expect(wb.sheets[0].headers).toEqual(["Ticker", "Price", "Note"]);
    expect(wb.sheets[0].rows).toEqual([
      ["AAPL", "189.50", "Up\t1%"],
      ["MSFT", "420.10", "Steady"],
    ]);
  });

  test("parses JSON array of objects with union of keys", async () => {
    const json = JSON.stringify([
      { id: 1, name: "Alpha", active: true },
      { id: 2, name: "Beta", score: 99.5, active: null },
    ]);
    const wb = await parseSpreadsheet(
      makeSnapshot({ title: "Metrics.json", sourceText: json }),
    );
    expect(wb.sourceFormat).toBe("json");
    expect(wb.sheets[0].headers).toEqual(["id", "name", "active", "score"]);
    expect(wb.sheets[0].rows).toEqual([
      ["1", "Alpha", "true", ""],
      ["2", "Beta", "", "99.5"],
    ]);
  });

  test("parses 2D JSON array", async () => {
    const json = JSON.stringify([
      ["Quarter", "Revenue", "Growth"],
      ["Q1", 120000, "12%"],
      ["Q2", 145000, "20.8%"],
    ]);
    const wb = await parseSpreadsheet(
      makeSnapshot({ title: "Revenue", sourceText: json }),
    );
    expect(wb.sourceFormat).toBe("json");
    expect(wb.sheets[0].headers).toEqual(["Quarter", "Revenue", "Growth"]);
    expect(wb.sheets[0].rows).toEqual([
      ["Q1", "120000", "12%"],
      ["Q2", "145000", "20.8%"],
    ]);
  });

  test("parses snapshot.state.rows when sourceText is empty", async () => {
    const wb = await parseSpreadsheet(
      makeSnapshot({
        title: "State Table",
        sourceText: "",
        state: {
          rows: [
            { region: "US", total: 500 },
            { region: "EU", total: 320 },
          ],
        },
      }),
    );
    expect(wb.sourceFormat).toBe("json");
    expect(wb.sheets[0].headers).toEqual(["region", "total"]);
    expect(wb.sheets[0].rows).toEqual([
      ["US", "500"],
      ["EU", "320"],
    ]);
  });

  test("parses multi-sheet XLSX workbook with sharedStrings and inlineStr", async () => {
    const zipBytes = buildStoredZip({
      "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <sheets>
            <sheet name="Summary" sheetId="1" r:id="rId1"/>
            <sheet name="Details" sheetId="2" r:id="rId2"/>
          </sheets>
        </workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
          <Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/>
        </Relationships>`,
      "xl/sharedStrings.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <sst>
          <si><t>Item</t></si>
          <si><t>Qty</t></si>
          <si><r><t>A &amp; </t></r><r><t>B</t></r></si>
        </sst>`,
      "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <worksheet><sheetData>
          <row r="1">
            <c r="A1" t="s"><v>0</v></c>
            <c r="B1" t="s"><v>1</v></c>
          </row>
          <row r="2">
            <c r="A2" t="s"><v>2</v></c>
            <c r="B2"><v>42</v></c>
          </row>
        </sheetData></worksheet>`,
      "xl/worksheets/sheet2.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <worksheet><sheetData>
          <row r="1">
            <c r="A1" t="inlineStr"><is><t>Flag</t></is></c>
            <c r="C1" t="inlineStr"><is><t>Status</t></is></c>
          </row>
          <row r="2">
            <c r="A2" t="b"><v>1</v></c>
            <c r="C2" t="str"><v>OK</v></c>
          </row>
        </sheetData></worksheet>`,
    });

    const base64 = Buffer.from(zipBytes).toString("base64");
    const dataUrl = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${base64}`;

    const wb = await parseSpreadsheet(
      makeSnapshot({
        title: "Report.xlsx",
        sourceText: "",
        state: { dataUrl },
      }),
    );

    expect(wb.sourceFormat).toBe("xlsx");
    expect(wb.sheets).toHaveLength(2);
    expect(wb.sheets[0]).toEqual({
      name: "Summary",
      headers: ["Item", "Qty"],
      rows: [["A & B", "42"]],
    });
    expect(wb.sheets[1]).toEqual({
      name: "Details",
      headers: ["Flag", "", "Status"],
      rows: [["TRUE", "", "OK"]],
    });
  });

  test("returns empty sheet gracefully on empty sourceText", async () => {
    const wb = await parseSpreadsheet(makeSnapshot({ sourceText: "" }));
    expect(wb.sourceFormat).toBe("csv");
    expect(wb.sheets).toEqual([{ name: "Sales Data", headers: [], rows: [] }]);
  });
});

describe("sheetToCsv", () => {
  test("escapes commas, quotes, and newlines per RFC-4180 and round-trips", async () => {
    const sheet = {
      name: "Export",
      headers: ["Name", "Bio", "Count"],
      rows: [
        ['Doe, "Jane"', "Line 1\nLine 2", "10"],
        ["Plain", "Simple", "0"],
      ],
    };
    const csv = sheetToCsv(sheet);
    expect(csv).toBe(
      'Name,Bio,Count\n"Doe, ""Jane""","Line 1\nLine 2",10\nPlain,Simple,0',
    );

    const reparsed = await parseSpreadsheet(
      makeSnapshot({ title: "Export.csv", sourceText: csv }),
    );
    expect(reparsed.sheets[0]).toEqual(sheet);
  });

  test("returns empty string for empty sheet", () => {
    expect(sheetToCsv({ name: "Empty", headers: [], rows: [] })).toBe("");
  });
});
