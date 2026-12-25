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
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    const code = letters.charCodeAt(i) - 64; // 'A' = 65 -> 1
    if (code < 1 || code > 26) return -1;
    index = index * 26 + code;
  }
  return index - 1;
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
  return raw;
}

function normalizeGrid(grid: string[][]): {
  headers: string[];
  rows: string[][];
} {
  if (grid.length === 0) {
    return { headers: [], rows: [] };
  }
  let maxCols = 0;
  for (const row of grid) {
    if (row.length > maxCols) maxCols = row.length;
  }
  const padRow = (row: string[]): string[] => {
    if (row.length === maxCols) return row;
    const padded = row.slice();
    while (padded.length < maxCols) padded.push("");
    return padded;
  };
  const headers = padRow(grid[0]);
  const rows = grid.slice(1).map(padRow);
  return { headers, rows };
}

function parseWorksheetXml(
  xml: string,
  name: string,
  sharedStrings: string[],
): ParsedSheet {
  const rawRows: string[][] = [];
  const rowPattern = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  const cellPattern = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;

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
          if (parsedCol >= 0) {
            colIdx = parsedCol;
          }
        }
      }
      while (rowCells.length < colIdx) {
        rowCells.push("");
      }
      const cellType = getXmlAttr(attrs, "t");
      rowCells[colIdx] = extractCellValue(cellType, body, sharedStrings);
      nextCol = colIdx + 1;

      cellMatch = cellPattern.exec(rowBody);
    }

    if (rowCells.some((cell) => cell.length > 0)) {
      rawRows.push(rowCells);
    }
    rowMatch = rowPattern.exec(xml);
  }

  const { headers, rows } = normalizeGrid(rawRows);
  return { name, headers, rows };
}

async function parseXlsxBytes(bytes: Uint8Array): Promise<ParsedWorkbook> {
  const entries = await readZipEntries(bytes);

  const sharedStringsBytes = entries.get("xl/sharedStrings.xml");
  const sharedStrings = sharedStringsBytes
    ? parseSharedStringsXml(decodeXmlText(sharedStringsBytes))
    : [];

  const relsBytes = entries.get("xl/_rels/workbook.xml.rels");
  const rels = relsBytes
    ? parseWorkbookRels(decodeXmlText(relsBytes))
    : new Map<string, string>();

  const workbookBytes = entries.get("xl/workbook.xml");
  let sheetSpecs = workbookBytes
    ? parseWorkbookSheets(decodeXmlText(workbookBytes), rels)
    : [];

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

  const sheets: ParsedSheet[] = sheetSpecs.map((spec) => {
    const sheetBytes = entries.get(spec.path);
    if (!sheetBytes) {
      return { name: spec.name, headers: [], rows: [] };
    }
    return parseWorksheetXml(
      decodeXmlText(sheetBytes),
      spec.name,
      sharedStrings,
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

  // 1. XLSX (base64 data URL, raw base64 ZIP, or PK\x03\x04 bytes)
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

  // 2. JSON (sourceText JSON or snapshot.state.rows)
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

  // 3. CSV / TSV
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
  if (
    value.includes(",") ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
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
