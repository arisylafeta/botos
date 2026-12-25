import type { ArtifactSnapshot } from "@/lib/artifacts";
import { decodeXmlText, extractBase64Bytes, readZipEntries } from "./ooxml-zip";

export interface ParsedSheet {
  name: string;
  headers: string[];
  rows: string[][];
}

export interface ParsedWorkbook {
  sheets: ParsedSheet[];
  sourceFormat: "csv" | "tsv" | "json" | "xlsx";
}

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const XLS_MIME = "application/vnd.ms-excel";

export const MAX_XLSX_COL_INDEX = 16_383; // Excel max column XFD (16,384 cols)
export const MAX_TOTAL_CELLS = 250_000;

type XlsxTemporalKind = "date" | "time" | "datetime" | "duration";

interface XlsxTemporalStyle {
  kind: XlsxTemporalKind;
  includeSeconds?: boolean;
}

const BUILTIN_TEMPORAL_NUM_FMTS = new Map<number, XlsxTemporalStyle>([
  [14, { kind: "date" }],
  [15, { kind: "date" }],
  [16, { kind: "date" }],
  [17, { kind: "date" }],
  [18, { kind: "time", includeSeconds: false }],
  [19, { kind: "time", includeSeconds: true }],
  [20, { kind: "time", includeSeconds: false }],
  [21, { kind: "time", includeSeconds: true }],
  [22, { kind: "datetime" }],
  [45, { kind: "duration", includeSeconds: true }],
  [46, { kind: "duration", includeSeconds: true }],
  [47, { kind: "duration", includeSeconds: true }],
]);

const CSV_FORMULA_PREFIX_RE = /^[\t\r ]*[=+\-@]/;
const FORMATTED_NUMERIC_CELL_RE =
  /^(?:[+-]\s*[$€£¥₹]?\s*|[$€£¥₹]\s*[+-]?\s*)?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?\s*%?$/;
const DELIMITED_DATA_URL_RE =
  /^data:(text\/csv|text\/tab-separated-values)(;[^,]*)?,([\s\S]*)$/i;

export function isFormattedNumericCell(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  return FORMATTED_NUMERIC_CELL_RE.test(trimmed);
}

function getDefaultSheetName(snapshot: ArtifactSnapshot): string {
  const title = snapshot.title.trim();
  if (!title) return "Sheet 1";
  const stripped = title.replace(/\.(csv|tsv|json|xlsx)$/i, "").trim();
  return stripped || "Sheet 1";
}

function getStringProp(
  obj: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const val = obj?.[key];
  return typeof val === "string" ? val : undefined;
}

function hasZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

function hasOle2Magic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  );
}

function isLegacyXls(
  snapshot: ArtifactSnapshot,
  dataUrl: string | undefined,
  rawSource: string,
): boolean {
  const format = getStringProp(snapshot.state, "format")?.toLowerCase();
  if (format === "xls") return true;
  const mimeType = getStringProp(snapshot.state, "mimeType")?.toLowerCase();
  if (mimeType === XLS_MIME) return true;
  if (/\.xls$/i.test(snapshot.title.trim())) return true;
  if (dataUrl?.toLowerCase().startsWith(`data:${XLS_MIME}`)) return true;
  if (rawSource.trimStart().toLowerCase().startsWith(`data:${XLS_MIME}`)) {
    return true;
  }
  const candidate = dataUrl ?? rawSource;
  if (candidate) {
    const decoded = extractBase64Bytes(candidate);
    if (decoded && hasOle2Magic(decoded)) return true;
  }
  return false;
}

function tryDecodeDelimitedDataUrl(
  raw: string,
): { text: string; format: "csv" | "tsv" } | null {
  const trimmed = raw.trim();
  const match = trimmed.match(DELIMITED_DATA_URL_RE);
  if (!match) return null;

  const mime = match[1].toLowerCase();
  const params = (match[2] ?? "").toLowerCase();
  const payload = match[3] ?? "";
  const format: "csv" | "tsv" =
    mime === "text/tab-separated-values" ? "tsv" : "csv";

  if (params.includes(";base64")) {
    const bytes = extractBase64Bytes(trimmed);
    if (!bytes) {
      throw new Error(`Invalid base64 ${format.toUpperCase()} data URL`);
    }
    return { text: decodeXmlText(bytes), format };
  }

  try {
    return { text: decodeURIComponent(payload), format };
  } catch {
    return { text: payload, format };
  }
}

function isExplicitXlsx(snapshot: ArtifactSnapshot): boolean {
  const format = getStringProp(snapshot.state, "format")?.toLowerCase();
  if (format === "xlsx") return true;
  const mimeType = getStringProp(snapshot.state, "mimeType")?.toLowerCase();
  if (mimeType?.includes("spreadsheetml")) return true;
  if (/\.xlsx$/i.test(snapshot.title.trim())) return true;
  const dataUrl = getStringProp(snapshot.state, "dataUrl");
  if (dataUrl?.toLowerCase().startsWith(`data:${XLSX_MIME}`)) return true;
  if (
    snapshot.sourceText
      .trimStart()
      .toLowerCase()
      .startsWith(`data:${XLSX_MIME}`)
  ) {
    return true;
  }
  return false;
}

function tryExtractXlsxBytes(raw: string): Uint8Array | null {
  if (!raw) return null;
  if (raw.startsWith("PK\x03\x04") || raw.startsWith("PK\x05\x06")) {
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) {
      bytes[i] = raw.charCodeAt(i) & 0xff;
    }
    return bytes;
  }
  const decoded = extractBase64Bytes(raw);
  if (decoded && hasZipMagic(decoded)) {
    return decoded;
  }
  return null;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : "";
    })
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : "";
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function getXmlAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
  );
  const match = attrs.match(pattern);
  if (!match) return undefined;
  return decodeXmlEntities(match[1] ?? match[2] ?? "");
}

function columnLettersToIndex(letters: string): number {
  if (letters.length === 0 || letters.length > 4) return -1;
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    const code = letters.charCodeAt(i) - 64; // 'A' = 65 -> 1
    if (code < 1 || code > 26) return -1;
    index = index * 26 + code;
  }
  const zeroBased = index - 1;
  if (zeroBased > MAX_XLSX_COL_INDEX) return -1;
  return zeroBased;
}

function classifyTemporalFormatCode(
  formatCode: string,
): XlsxTemporalStyle | null {
  // Strip quoted string literals and escaped characters first
  const noQuotes = formatCode.replace(/"[^"]*"/g, "").replace(/\\./g, "");

  // Bracketed elapsed tokens like [h]:mm:ss or [m]:ss represent durations
  if (/\[(?:h+|m+|s+)\]/i.test(noQuotes)) {
    return { kind: "duration", includeSeconds: true };
  }

  // Strip remaining bracketed locale/color tokens (e.g. [Red], [$-409])
  const stripped = noQuotes.replace(/\[[^\]]*\]/g, "");
  const hasYearOrDay = /[yd]/i.test(stripped);
  const hasHourOrSec = /[hs]/i.test(stripped);
  const hasMonth = /m/i.test(stripped);

  if (hasYearOrDay && hasHourOrSec) {
    return { kind: "datetime" };
  }
  if (hasHourOrSec) {
    return { kind: "time", includeSeconds: /s/i.test(stripped) };
  }
  if (hasYearOrDay || hasMonth) {
    return { kind: "date" };
  }
  return null;
}

function parseStylesTemporalMap(
  stylesXml: string,
): Map<number, XlsxTemporalStyle> {
  const customTemporalFmts = new Map<number, XlsxTemporalStyle>();
  const numFmtPattern = /<numFmt\b([^>]*)\/?>/g;
  let fmtMatch = numFmtPattern.exec(stylesXml);
  while (fmtMatch !== null) {
    const attrs = fmtMatch[1];
    const idRaw = getXmlAttr(attrs, "numFmtId");
    const code = getXmlAttr(attrs, "formatCode");
    if (idRaw && code) {
      const id = Number.parseInt(idRaw, 10);
      if (Number.isFinite(id)) {
        const classified = classifyTemporalFormatCode(code);
        if (classified) {
          customTemporalFmts.set(id, classified);
        }
      }
    }
    fmtMatch = numFmtPattern.exec(stylesXml);
  }

  const styleMap = new Map<number, XlsxTemporalStyle>();
  const cellXfsMatch = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
  if (!cellXfsMatch) return styleMap;

  const xfPattern = /<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g;
  let xfIndex = 0;
  let xfMatch = xfPattern.exec(cellXfsMatch[1]);
  while (xfMatch !== null) {
    const numFmtIdRaw = getXmlAttr(xfMatch[1], "numFmtId");
    if (numFmtIdRaw) {
      const numFmtId = Number.parseInt(numFmtIdRaw, 10);
      if (Number.isFinite(numFmtId)) {
        const temporal =
          customTemporalFmts.get(numFmtId) ??
          BUILTIN_TEMPORAL_NUM_FMTS.get(numFmtId);
        if (temporal) {
          styleMap.set(xfIndex, temporal);
        }
      }
    }
    xfIndex += 1;
    xfMatch = xfPattern.exec(cellXfsMatch[1]);
  }
  return styleMap;
}

function parseWorkbookDate1904(workbookXml: string): boolean {
  const prMatch = workbookXml.match(/<workbookPr\b([^>]*)\/?>/);
  if (!prMatch) return false;
  const val = getXmlAttr(prMatch[1], "date1904")?.toLowerCase();
  return val === "1" || val === "true";
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatXlsxDateSerial(serial: number, date1904: boolean): string {
  const wholeDays = Math.floor(serial);
  // 1900 system has the Lotus 1-2-3 leap-year bug (serial 60 = 1900-02-29)
  const utcDays = date1904
    ? wholeDays - 24_107
    : wholeDays >= 60
      ? wholeDays - 25_569
      : wholeDays - 25_568;
  const date = new Date(utcDays * 86_400_000);
  if (Number.isNaN(date.getTime())) return String(serial);
  const year = date.getUTCFullYear();
  const month = pad2(date.getUTCMonth() + 1);
  const day = pad2(date.getUTCDate());
  return `${String(year).padStart(4, "0")}-${month}-${day}`;
}

function formatXlsxTemporalSerial(
  serial: number,
  style: XlsxTemporalStyle,
  date1904: boolean,
): string {
  if (style.kind === "date") {
    return formatXlsxDateSerial(serial, date1904);
  }
  if (style.kind === "time") {
    const frac = ((serial % 1) + 1) % 1;
    const totalSeconds = Math.round(frac * 86_400) % 86_400;
    const hh = Math.floor(totalSeconds / 3600);
    const mm = Math.floor((totalSeconds % 3600) / 60);
    const ss = totalSeconds % 60;
    return style.includeSeconds || ss > 0
      ? `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`
      : `${pad2(hh)}:${pad2(mm)}`;
  }
  if (style.kind === "datetime") {
    const totalMinutes = Math.round(serial * 1440);
    const wholeDays = Math.floor(totalMinutes / 1440);
    const remMinutes = totalMinutes - wholeDays * 1440;
    const hh = Math.floor(remMinutes / 60);
    const mm = remMinutes % 60;
    return `${formatXlsxDateSerial(wholeDays, date1904)} ${pad2(hh)}:${pad2(mm)}`;
  }
  // duration ([h]:mm:ss)
  const sign = serial < 0 ? "-" : "";
  const totalSeconds = Math.round(Math.abs(serial) * 86_400);
  const hh = Math.floor(totalSeconds / 3600);
  const mm = Math.floor((totalSeconds % 3600) / 60);
  const ss = totalSeconds % 60;
  return `${sign}${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const siPattern = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  const tPattern = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let siMatch = siPattern.exec(xml);
  while (siMatch !== null) {
    // Strip phonetic ruby runs so they don't pollute cell text
    const siBody = siMatch[1].replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, "");
    let value = "";
    tPattern.lastIndex = 0;
    let tMatch = tPattern.exec(siBody);
    while (tMatch !== null) {
      value += decodeXmlEntities(tMatch[1]);
      tMatch = tPattern.exec(siBody);
    }
    strings.push(value);
    siMatch = siPattern.exec(xml);
  }
  return strings;
}

function normalizeZipPath(target: string): string {
  const cleaned = target.replace(/^\/+/, "");
  if (cleaned.startsWith("xl/")) return cleaned;
  return `xl/${cleaned.replace(/^\.\//, "")}`;
}

function parseWorkbookRels(xml: string): Map<string, string> {
  const rels = new Map<string, string>();
  const relPattern = /<Relationship\b([^>]*)\/?>/g;
  let match = relPattern.exec(xml);
  while (match !== null) {
    const attrs = match[1];
    const id = getXmlAttr(attrs, "Id");
    const target = getXmlAttr(attrs, "Target");
    if (id && target) {
      rels.set(id, normalizeZipPath(target));
    }
    match = relPattern.exec(xml);
  }
  return rels;
}

function parseWorkbookSheets(
  workbookXml: string,
  rels: Map<string, string>,
): Array<{ name: string; path: string }> {
  const result: Array<{ name: string; path: string }> = [];
  const sheetPattern = /<sheet\b([^>]*)\/?>/g;
  let index = 0;
  let match = sheetPattern.exec(workbookXml);
  while (match !== null) {
    index += 1;
    const attrs = match[1];
    const name = getXmlAttr(attrs, "name") || `Sheet ${index}`;
    const rId = getXmlAttr(attrs, "r:id") ?? getXmlAttr(attrs, "id");
    const path =
      (rId ? rels.get(rId) : undefined) ?? `xl/worksheets/sheet${index}.xml`;
    result.push({ name, path });
    match = sheetPattern.exec(workbookXml);
  }
  return result;
}

function extractInlineString(cellBody: string): string {
  const tPattern = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let value = "";
  let match = tPattern.exec(cellBody);
  while (match !== null) {
    value += decodeXmlEntities(match[1]);
    match = tPattern.exec(cellBody);
  }
  return value;
}

function extractCellValue(
  cellType: string | undefined,
  cellBody: string,
  sharedStrings: string[],
  temporalStyle: XlsxTemporalStyle | undefined,
  date1904: boolean,
): string {
  if (cellType === "inlineStr") {
    return extractInlineString(cellBody);
  }
  const vMatch = cellBody.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
  const raw = vMatch ? decodeXmlEntities(vMatch[1]) : "";
  if (cellType === "s") {
    const idx = Number.parseInt(raw, 10);
    return Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length
      ? sharedStrings[idx]
      : "";
  }
  if (cellType === "b") {
    return raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : raw;
  }
  if (
    temporalStyle &&
    (!cellType || cellType === "n") &&
    raw.trim().length > 0
  ) {
    const serial = Number(raw);
    if (
      Number.isFinite(serial) &&
      (temporalStyle.kind === "duration"
        ? Math.abs(serial) < 2_958_466
        : serial >= 0 && serial < 2_958_466)
    ) {
      return formatXlsxTemporalSerial(serial, temporalStyle, date1904);
    }
  }
  return raw;
}

function normalizeGrid(
  grid: string[][],
  cellBudgetRemaining = MAX_TOTAL_CELLS,
): {
  headers: string[];
  rows: string[][];
  cellCount: number;
} {
  if (grid.length === 0) {
    return { headers: [], rows: [], cellCount: 0 };
  }
  let maxCols = 0;
  for (const row of grid) {
    if (row.length > maxCols) maxCols = row.length;
  }
  const cellCount = grid.length * maxCols;
  if (cellCount > cellBudgetRemaining) {
    throw new Error(
      `Spreadsheet exceeds maximum cell budget (${MAX_TOTAL_CELLS.toLocaleString("en-US")} cells)`,
    );
  }
  const padRow = (row: string[]): string[] => {
    if (row.length === maxCols) return row;
    const padded = row.slice();
    while (padded.length < maxCols) padded.push("");
    return padded;
  };
  const headers = padRow(grid[0]);
  const rows = grid.slice(1).map(padRow);
  return { headers, rows, cellCount };
}

function parseWorksheetXml(
  xml: string,
  name: string,
  sharedStrings: string[],
  temporalStyles: Map<number, XlsxTemporalStyle>,
  date1904: boolean,
  budget: { remaining: number },
): ParsedSheet {
  const rawRows: string[][] = [];
  const rowPattern = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  const cellPattern = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let maxColSeen = 0;

  let rowMatch = rowPattern.exec(xml);
  while (rowMatch !== null) {
    const rowBody = rowMatch[1];
    const rowCells: string[] = [];
    let nextCol = 0;

    cellPattern.lastIndex = 0;
    let cellMatch = cellPattern.exec(rowBody);
    while (cellMatch !== null) {
      const attrs = cellMatch[1];
      const body = cellMatch[2] ?? "";
      const ref = getXmlAttr(attrs, "r");
      let colIdx = nextCol;
      if (ref) {
        const colLetters = ref.match(/^([A-Z]+)/i)?.[1];
        if (colLetters) {
          const parsedCol = columnLettersToIndex(colLetters.toUpperCase());
          if (parsedCol < 0) {
            throw new Error(
              `XLSX cell column "${colLetters}" exceeds maximum allowed limit (${MAX_XLSX_COL_INDEX + 1} columns)`,
            );
          }
          colIdx = parsedCol;
        }
      }
      if (colIdx > MAX_XLSX_COL_INDEX) {
        throw new Error(
          `XLSX column index exceeds maximum allowed limit (${MAX_XLSX_COL_INDEX + 1} columns)`,
        );
      }

      const prospectiveCols = Math.max(maxColSeen, colIdx + 1);
      if ((rawRows.length + 1) * prospectiveCols > budget.remaining) {
        throw new Error(
          `Spreadsheet exceeds maximum cell budget (${MAX_TOTAL_CELLS.toLocaleString("en-US")} cells)`,
        );
      }

      while (rowCells.length < colIdx) {
        rowCells.push("");
      }
      const cellType = getXmlAttr(attrs, "t");
      const styleRaw = getXmlAttr(attrs, "s");
      const styleIdx = styleRaw ? Number.parseInt(styleRaw, 10) : -1;
      const temporalStyle = Number.isFinite(styleIdx)
        ? temporalStyles.get(styleIdx)
        : undefined;

      rowCells[colIdx] = extractCellValue(
        cellType,
        body,
        sharedStrings,
        temporalStyle,
        date1904,
      );
      nextCol = colIdx + 1;

      cellMatch = cellPattern.exec(rowBody);
    }

    if (rowCells.some((cell) => cell.length > 0)) {
      if (rowCells.length > maxColSeen) {
        maxColSeen = rowCells.length;
      }
      rawRows.push(rowCells);
    }
    rowMatch = rowPattern.exec(xml);
  }

  const { headers, rows, cellCount } = normalizeGrid(rawRows, budget.remaining);
  budget.remaining -= cellCount;
  return { name, headers, rows };
}

async function parseXlsxBytes(bytes: Uint8Array): Promise<ParsedWorkbook> {
  const entries = await readZipEntries(bytes);

  const sharedStringsBytes = entries.get("xl/sharedStrings.xml");
  const sharedStrings = sharedStringsBytes
    ? parseSharedStringsXml(decodeXmlText(sharedStringsBytes))
    : [];

  const stylesBytes = entries.get("xl/styles.xml");
  const temporalStyles = stylesBytes
    ? parseStylesTemporalMap(decodeXmlText(stylesBytes))
    : new Map<number, XlsxTemporalStyle>();

  const relsBytes = entries.get("xl/_rels/workbook.xml.rels");
  const rels = relsBytes
    ? parseWorkbookRels(decodeXmlText(relsBytes))
    : new Map<string, string>();

  const workbookBytes = entries.get("xl/workbook.xml");
  const workbookXml = workbookBytes ? decodeXmlText(workbookBytes) : "";
  const date1904 = workbookXml ? parseWorkbookDate1904(workbookXml) : false;
  let sheetSpecs = workbookXml ? parseWorkbookSheets(workbookXml, rels) : [];

  // Filter to sheets that actually exist in the archive
  sheetSpecs = sheetSpecs.filter((spec) => entries.has(spec.path));

  if (sheetSpecs.length === 0) {
    const fallbackPaths = [...entries.keys()]
      .filter((key) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(key))
      .sort((a, b) => {
        const numA = Number.parseInt(
          a.match(/sheet(\d+)\.xml$/i)?.[1] ?? "0",
          10,
        );
        const numB = Number.parseInt(
          b.match(/sheet(\d+)\.xml$/i)?.[1] ?? "0",
          10,
        );
        return numA - numB;
      });
    sheetSpecs = fallbackPaths.map((path, idx) => ({
      name: `Sheet ${idx + 1}`,
      path,
    }));
  }

  if (sheetSpecs.length === 0) {
    throw new Error("XLSX archive contains no worksheets");
  }

  const budget = { remaining: MAX_TOTAL_CELLS };
  const sheets: ParsedSheet[] = sheetSpecs.map((spec) => {
    const sheetBytes = entries.get(spec.path);
    if (!sheetBytes) {
      return { name: spec.name, headers: [], rows: [] };
    }
    return parseWorksheetXml(
      decodeXmlText(sheetBytes),
      spec.name,
      sharedStrings,
      temporalStyles,
      date1904,
      budget,
    );
  });

  return {
    sheets,
    sourceFormat: "xlsx",
  };
}

function stringifyCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonArrayToSheet(
  data: unknown[],
  sheetName: string,
  explicitHeaders?: string[],
): ParsedSheet {
  if (data.length === 0) {
    return {
      name: sheetName,
      headers: explicitHeaders ? explicitHeaders.map(stringifyCell) : [],
      rows: [],
    };
  }

  // 2D array: [["a", "b"], [1, 2]]
  if (data.every((item) => Array.isArray(item))) {
    const grid = (data as unknown[][]).map((row) => row.map(stringifyCell));
    if (explicitHeaders && explicitHeaders.length > 0) {
      const normalized = normalizeGrid([
        explicitHeaders.map(stringifyCell),
        ...grid,
      ]);
      return { name: sheetName, ...normalized };
    }
    const normalized = normalizeGrid(grid);
    return { name: sheetName, ...normalized };
  }

  // Array of objects: [{ a: 1, b: 2 }]
  if (data.some((item) => isPlainRecord(item))) {
    const headers: string[] = [];
    const seen = new Set<string>();
    if (explicitHeaders) {
      for (const h of explicitHeaders) {
        const key = stringifyCell(h);
        if (!seen.has(key)) {
          seen.add(key);
          headers.push(key);
        }
      }
    }
    for (const item of data) {
      if (isPlainRecord(item)) {
        for (const key of Object.keys(item)) {
          if (!seen.has(key)) {
            seen.add(key);
            headers.push(key);
          }
        }
      }
    }
    const rows = data.map((item) => {
      if (isPlainRecord(item)) {
        return headers.map((key) => stringifyCell(item[key]));
      }
      if (Array.isArray(item)) {
        return headers.map((_key, idx) => stringifyCell(item[idx]));
      }
      return headers.map((_key, idx) => (idx === 0 ? stringifyCell(item) : ""));
    });
    return { name: sheetName, headers, rows };
  }

  // Array of primitives
  return {
    name: sheetName,
    headers: explicitHeaders?.length
      ? [stringifyCell(explicitHeaders[0])]
      : ["Value"],
    rows: data.map((item) => [stringifyCell(item)]),
  };
}

function tryParseJsonWorkbook(
  parsed: unknown,
  defaultSheetName: string,
): ParsedWorkbook | null {
  if (Array.isArray(parsed)) {
    return {
      sheets: [parseJsonArrayToSheet(parsed, defaultSheetName)],
      sourceFormat: "json",
    };
  }

  if (isPlainRecord(parsed)) {
    // Multi-sheet JSON: { sheets: [{ name, headers?, rows }] }
    if (Array.isArray(parsed.sheets)) {
      const sheets: ParsedSheet[] = [];
      for (let i = 0; i < parsed.sheets.length; i += 1) {
        const entry = parsed.sheets[i];
        if (!isPlainRecord(entry)) continue;
        const name =
          typeof entry.name === "string" && entry.name.trim()
            ? entry.name.trim()
            : `Sheet ${i + 1}`;
        const explicitHeaders = Array.isArray(entry.headers)
          ? entry.headers.map(stringifyCell)
          : Array.isArray(entry.columns)
            ? entry.columns.map(stringifyCell)
            : undefined;
        const rawRows = Array.isArray(entry.rows) ? entry.rows : [];
        sheets.push(parseJsonArrayToSheet(rawRows, name, explicitHeaders));
      }
      if (sheets.length > 0) {
        return { sheets, sourceFormat: "json" };
      }
    }

    // Object with rows: { headers?: string[], columns?: string[], rows: [...] }
    if (Array.isArray(parsed.rows)) {
      const explicitHeaders = Array.isArray(parsed.headers)
        ? parsed.headers.map(stringifyCell)
        : Array.isArray(parsed.columns)
          ? parsed.columns.map(stringifyCell)
          : undefined;
      return {
        sheets: [
          parseJsonArrayToSheet(parsed.rows, defaultSheetName, explicitHeaders),
        ],
        sourceFormat: "json",
      };
    }

    // Single record object: { a: 1, b: 2 }
    const keys = Object.keys(parsed);
    if (keys.length > 0) {
      return {
        sheets: [
          {
            name: defaultSheetName,
            headers: keys,
            rows: [keys.map((key) => stringifyCell(parsed[key]))],
          },
        ],
        sourceFormat: "json",
      };
    }
    return {
      sheets: [{ name: defaultSheetName, headers: [], rows: [] }],
      sourceFormat: "json",
    };
  }

  return null;
}

function detectDelimiter(text: string, snapshot: ArtifactSnapshot): "," | "\t" {
  const format = getStringProp(snapshot.state, "format")?.toLowerCase();
  if (format === "tsv") return "\t";
  if (format === "csv") return ",";

  const mimeType = getStringProp(snapshot.state, "mimeType")?.toLowerCase();
  if (mimeType?.includes("tab-separated-values")) return "\t";
  if (mimeType?.includes("text/csv")) return ",";

  const title = snapshot.title.trim();
  if (/\.tsv$/i.test(title)) return "\t";
  if (/\.csv$/i.test(title)) return ",";

  // Auto-detect by counting unquoted delimiters across the first few lines
  let tabs = 0;
  let commas = 0;
  let inQuotes = false;
  let linesSeen = 0;

  for (let i = 0; i < text.length && linesSeen < 5; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          i += 1;
        } else {
          inQuotes = false;
        }
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === "\t") {
      tabs += 1;
    } else if (ch === ",") {
      commas += 1;
    } else if (ch === "\n") {
      linesSeen += 1;
    }
  }

  return tabs > 0 && tabs >= commas ? "\t" : ",";
}

/**
 * Full RFC-4180 delimited parser supporting quoted fields, embedded delimiters,
 * doubled "" quotes, and \r\n / \n / \r newlines inside quoted fields.
 */
export function parseDelimitedText(
  input: string,
  delimiter: "," | "\t",
): string[][] {
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
  if (text.length === 0) return [];

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }

    if (ch === delimiter) {
      currentRow.push(field);
      field = "";
      fieldStarted = false;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i += 1;
      }
      currentRow.push(field);
      rows.push(currentRow);
      currentRow = [];
      field = "";
      fieldStarted = false;
      continue;
    }

    field += ch;
    fieldStarted = true;
  }

  // Push final row unless the input ended cleanly on a line break
  if (fieldStarted || currentRow.length > 0) {
    currentRow.push(field);
    rows.push(currentRow);
  }

  return rows;
}

export async function parseSpreadsheet(
  snapshot: ArtifactSnapshot,
): Promise<ParsedWorkbook> {
  const defaultSheetName = getDefaultSheetName(snapshot);
  const dataUrl = getStringProp(snapshot.state, "dataUrl");
  const rawSource = snapshot.sourceText ?? "";

  // 0. Reject legacy .xls (BIFF/OLE2) cleanly with a descriptive message
  if (isLegacyXls(snapshot, dataUrl, rawSource)) {
    throw new Error(
      "Legacy .xls (BIFF) spreadsheets are not supported. Please convert the file to .xlsx or .csv.",
    );
  }

  // 1. Decoded CSV / TSV data URLs (e.g. data:text/csv;base64,... or percent-encoded)
  const decodedDelimited =
    (dataUrl ? tryDecodeDelimitedDataUrl(dataUrl) : null) ??
    tryDecodeDelimitedDataUrl(rawSource);
  if (decodedDelimited) {
    const delimiter = decodedDelimited.format === "tsv" ? "\t" : ",";
    if (decodedDelimited.text.trim().length === 0) {
      return {
        sheets: [{ name: defaultSheetName, headers: [], rows: [] }],
        sourceFormat: decodedDelimited.format,
      };
    }
    const grid = parseDelimitedText(decodedDelimited.text, delimiter);
    const { headers, rows } = normalizeGrid(grid);
    return {
      sheets: [{ name: defaultSheetName, headers, rows }],
      sourceFormat: decodedDelimited.format,
    };
  }

  // 2. XLSX (base64 data URL, raw base64 ZIP, or PK\x03\x04 bytes)
  const explicitXlsx = isExplicitXlsx(snapshot);
  const xlsxBytes =
    (dataUrl ? tryExtractXlsxBytes(dataUrl) : null) ??
    tryExtractXlsxBytes(rawSource);

  if (xlsxBytes) {
    return parseXlsxBytes(xlsxBytes);
  }
  if (explicitXlsx && (dataUrl || rawSource.trim())) {
    throw new Error("Invalid XLSX file: unable to decode ZIP archive");
  }

  // 3. JSON (sourceText JSON or snapshot.state.rows)
  const trimmedSource = rawSource.trim();
  if (trimmedSource.startsWith("[") || trimmedSource.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmedSource);
      const workbook = tryParseJsonWorkbook(parsed, defaultSheetName);
      if (workbook) return workbook;
    } catch {
      // Fall through to CSV/TSV if not valid JSON
    }
  }

  if (trimmedSource.length === 0 && Array.isArray(snapshot.state?.rows)) {
    const explicitHeaders = Array.isArray(snapshot.state.headers)
      ? snapshot.state.headers.map(stringifyCell)
      : Array.isArray(snapshot.state.columns)
        ? snapshot.state.columns.map(stringifyCell)
        : undefined;
    return {
      sheets: [
        parseJsonArrayToSheet(
          snapshot.state.rows,
          defaultSheetName,
          explicitHeaders,
        ),
      ],
      sourceFormat: "json",
    };
  }

  // 4. URL-only spreadsheet (no embedded sourceText, dataUrl, or state.rows)
  const remoteUrl = getStringProp(snapshot.state, "url")?.trim();
  if (trimmedSource.length === 0 && !dataUrl && remoteUrl) {
    throw new Error(
      "Remote spreadsheet URLs cannot be fetched directly in preview. Embed or download the spreadsheet content to view it.",
    );
  }

  // 5. CSV / TSV
  const delimiter = detectDelimiter(rawSource, snapshot);
  const sourceFormat = delimiter === "\t" ? "tsv" : "csv";

  if (trimmedSource.length === 0) {
    return {
      sheets: [{ name: defaultSheetName, headers: [], rows: [] }],
      sourceFormat,
    };
  }

  const grid = parseDelimitedText(rawSource, delimiter);
  const { headers, rows } = normalizeGrid(grid);

  return {
    sheets: [{ name: defaultSheetName, headers, rows }],
    sourceFormat,
  };
}

function escapeCsvField(value: string): string {
  // Neutralize CSV formula injection (DDE / spreadsheet formulas) on non-numeric cells
  const safeValue =
    CSV_FORMULA_PREFIX_RE.test(value) && !isFormattedNumericCell(value)
      ? `'${value}`
      : value;

  if (
    safeValue.includes(",") ||
    safeValue.includes('"') ||
    safeValue.includes("\n") ||
    safeValue.includes("\r")
  ) {
    return `"${safeValue.replaceAll('"', '""')}"`;
  }
  return safeValue;
}

export function sheetToCsv(sheet: ParsedSheet): string {
  if (sheet.headers.length === 0 && sheet.rows.length === 0) {
    return "";
  }
  const lines: string[] = [];
  if (sheet.headers.length > 0) {
    lines.push(sheet.headers.map(escapeCsvField).join(","));
  }
  for (const row of sheet.rows) {
    lines.push(row.map(escapeCsvField).join(","));
  }
  return lines.join("\n");
}
