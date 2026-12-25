import { describe, expect, test } from "bun:test";
import type { ArtifactSnapshot } from "@/lib/artifacts";
import {
  isFormattedNumericCell,
  parseSpreadsheet,
  sheetToCsv,
} from "./sheet-parser";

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

  test("rejects malicious XLSX column refs exceeding 16,384 columns (B3)", async () => {
    const zipBytes = buildStoredZip({
      "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <worksheet><sheetData>
          <row r="1">
            <c r="ZZZZZ1"><v>1</v></c>
          </row>
        </sheetData></worksheet>`,
    });
    const base64 = Buffer.from(zipBytes).toString("base64");
    await expect(
      parseSpreadsheet(
        makeSnapshot({
          title: "Evil.xlsx",
          sourceText: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${base64}`,
        }),
      ),
    ).rejects.toThrow(/exceeds maximum allowed limit/i);
  });

  test("enforces total cell budget (250,000 cells) on wide XLSX sheets (B3)", async () => {
    const rowsXml = Array.from(
      { length: 20 },
      (_, idx) => `<row r="${idx + 1}"><c r="XFD${idx + 1}"><v>1</v></c></row>`,
    ).join("");
    const zipBytes = buildStoredZip({
      "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <worksheet><sheetData>${rowsXml}</sheetData></worksheet>`,
    });
    const base64 = Buffer.from(zipBytes).toString("base64");
    await expect(
      parseSpreadsheet(
        makeSnapshot({
          title: "Huge.xlsx",
          sourceText: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${base64}`,
        }),
      ),
    ).rejects.toThrow(/maximum cell budget/i);
  });

  test("decodes data:text/csv and data:text/tab-separated-values data URLs (M3)", async () => {
    const csvBase64 = Buffer.from(
      "Name,Score\nAda,100\nGrace,98",
      "utf-8",
    ).toString("base64");
    const csvWb = await parseSpreadsheet(
      makeSnapshot({
        title: "Scores",
        sourceText: "",
        state: { dataUrl: `data:text/csv;charset=utf-8;base64,${csvBase64}` },
      }),
    );
    expect(csvWb.sourceFormat).toBe("csv");
    expect(csvWb.sheets[0].headers).toEqual(["Name", "Score"]);
    expect(csvWb.sheets[0].rows).toEqual([
      ["Ada", "100"],
      ["Grace", "98"],
    ]);

    const tsvEncoded = encodeURIComponent("Key\tVal\nA\t1\nB\t2");
    const tsvWb = await parseSpreadsheet(
      makeSnapshot({
        title: "Pairs",
        sourceText: `data:text/tab-separated-values,${tsvEncoded}`,
      }),
    );
    expect(tsvWb.sourceFormat).toBe("tsv");
    expect(tsvWb.sheets[0].headers).toEqual(["Key", "Val"]);
    expect(tsvWb.sheets[0].rows).toEqual([
      ["A", "1"],
      ["B", "2"],
    ]);
  });

  test("returns descriptive error for legacy .xls and URL-only CSV (M3)", async () => {
    await expect(
      parseSpreadsheet(
        makeSnapshot({
          title: "Legacy.xls",
          sourceText: "",
        }),
      ),
    ).rejects.toThrow(/Legacy \.xls/i);

    await expect(
      parseSpreadsheet(
        makeSnapshot({
          title: "Remote.csv",
          sourceText: "",
          state: { url: "https://example.com/data.csv" },
        }),
      ),
    ).rejects.toThrow(/Remote spreadsheet URLs/i);
  });

  test("formats XLSX date serials using xl/styles.xml (built-in, custom, and date1904) (M6)", async () => {
    const zip1900 = buildStoredZip({
      "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <workbook><sheets><sheet name="Dates" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <styleSheet>
          <numFmts count="1">
            <numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
          </numFmts>
          <cellXfs count="3">
            <xf numFmtId="0"/>
            <xf numFmtId="14"/>
            <xf numFmtId="164"/>
          </cellXfs>
        </styleSheet>`,
      "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <worksheet><sheetData>
          <row r="1">
            <c r="A1" t="inlineStr"><is><t>BuiltIn</t></is></c>
            <c r="B1" t="inlineStr"><is><t>Custom</t></is></c>
            <c r="C1" t="inlineStr"><is><t>Number</t></is></c>
          </row>
          <row r="2">
            <c r="A2" s="1"><v>44927</v></c>
            <c r="B2" s="2"><v>45658.5</v></c>
            <c r="C2" s="0"><v>44927</v></c>
          </row>
        </sheetData></worksheet>`,
    });

    const wb1900 = await parseSpreadsheet(
      makeSnapshot({
        title: "Dates1900.xlsx",
        state: {
          dataUrl: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${Buffer.from(zip1900).toString("base64")}`,
        },
      }),
    );
    expect(wb1900.sheets[0].rows).toEqual([
      ["2023-01-01", "2025-01-01", "44927"],
    ]);

    const zip1904 = buildStoredZip({
      "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <workbook><workbookPr date1904="1"/><sheets><sheet name="MacDates" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <worksheet><sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>Date</t></is></c></row>
          <row r="2"><c r="A2" s="1"><v>43465</v></c></row>
        </sheetData></worksheet>`,
    });

    const wb1904 = await parseSpreadsheet(
      makeSnapshot({
        title: "Dates1904.xlsx",
        state: {
          dataUrl: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${Buffer.from(zip1904).toString("base64")}`,
        },
      }),
    );
    expect(wb1904.sheets[0].rows).toEqual([["2023-01-01"]]);
  });

  test("formats XLSX time, datetime, and duration numFmts without collapsing them into dates (#3)", async () => {
    const zip = buildStoredZip({
      "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <workbook><sheets><sheet name="Times" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <styleSheet>
          <numFmts count="2">
            <numFmt numFmtId="165" formatCode="h:mm"/>
            <numFmt numFmtId="166" formatCode="[h]:mm:ss"/>
          </numFmts>
          <cellXfs count="6">
            <xf numFmtId="0"/>
            <xf numFmtId="20"/>
            <xf numFmtId="21"/>
            <xf numFmtId="22"/>
            <xf numFmtId="46"/>
            <xf numFmtId="165"/>
          </cellXfs>
        </styleSheet>`,
      "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?>
        <worksheet><sheetData>
          <row r="1">
            <c r="A1" t="inlineStr"><is><t>TimeHM</t></is></c>
            <c r="B1" t="inlineStr"><is><t>TimeHMS</t></is></c>
            <c r="C1" t="inlineStr"><is><t>DateTime</t></is></c>
            <c r="D1" t="inlineStr"><is><t>Duration</t></is></c>
            <c r="E1" t="inlineStr"><is><t>CustomHM</t></is></c>
          </row>
          <row r="2">
            <c r="A2" s="1"><v>0.375</v></c>
            <c r="B2" s="2"><v>0.5420138888888889</v></c>
            <c r="C2" s="3"><v>44927.625</v></c>
            <c r="D2" s="4"><v>1.5</v></c>
            <c r="E2" s="5"><v>0.75</v></c>
          </row>
        </sheetData></worksheet>`,
    });

    const wb = await parseSpreadsheet(
      makeSnapshot({
        title: "Times.xlsx",
        state: {
          dataUrl: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${Buffer.from(zip).toString("base64")}`,
        },
      }),
    );
    expect(wb.sheets[0].rows).toEqual([
      ["09:00", "13:00:30", "2023-01-01 15:00", "36:00:00", "18:00"],
    ]);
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

  test("neutralizes CSV formula injection while preserving signed and formatted numeric values (M1, #5)", () => {
    expect(isFormattedNumericCell("-1,234.50")).toBe(true);
    expect(isFormattedNumericCell("-12%")).toBe(true);
    expect(isFormattedNumericCell("-$5.00")).toBe(true);
    expect(isFormattedNumericCell("+$1,200.00")).toBe(true);
    expect(isFormattedNumericCell("-2+3")).toBe(false);
    expect(isFormattedNumericCell("=SUM(A1:A2)")).toBe(false);

    const csv = sheetToCsv({
      name: "Formulas",
      headers: ["Formula", "Number", "Formatted", "LeadingSpace"],
      rows: [
        ["=SUM(A1:A2)", "-42.5", "-1,234.50", " +cmd|' /C calc'!A0"],
        ["@SUM(1,2)", "+100", "-$5.00", "\t-2+3"],
        ["Plain", "-12%", "+€99.95", "-1+1"],
      ],
    });
    expect(csv).toBe(
      [
        "Formula,Number,Formatted,LeadingSpace",
        `'=SUM(A1:A2),-42.5,"-1,234.50",' +cmd|' /C calc'!A0`,
        `"'@SUM(1,2)",+100,-$5.00,'\t-2+3`,
        "Plain,-12%,+€99.95,'-1+1",
      ].join("\n"),
    );
  });

  test("returns empty string for empty sheet", () => {
    expect(sheetToCsv({ name: "Empty", headers: [], rows: [] })).toBe("");
  });
});
