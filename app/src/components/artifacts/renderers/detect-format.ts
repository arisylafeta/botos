import type { ArtifactSnapshot } from "@/lib/artifacts";
import type { ArtifactFormat } from "./types";

const EXTENSION_MAP: Record<string, ArtifactFormat> = {
  html: "html",
  htm: "html",
  md: "markdown",
  markdown: "markdown",
  csv: "sheet",
  tsv: "sheet",
  xlsx: "sheet",
  pptx: "slides",
  docx: "docx",
  pdf: "pdf",
  py: "source",
  ts: "source",
  tsx: "source",
  js: "source",
  jsx: "source",
  json: "source",
  yaml: "source",
  yml: "source",
  sh: "source",
  sql: "source",
  css: "source",
  rs: "source",
  go: "source",
  java: "source",
  rb: "source",
  toml: "source",
  xml: "source",
};

const FORMAT_ALIASES: Record<string, ArtifactFormat> = {
  markdown: "markdown",
  md: "markdown",
  doc: "markdown",
  html: "html",
  htm: "html",
  sheet: "sheet",
  spreadsheet: "sheet",
  csv: "sheet",
  tsv: "sheet",
  xlsx: "sheet",
  xls: "sheet",
  slides: "slides",
  slide: "slides",
  deck: "slides",
  presentation: "slides",
  pptx: "slides",
  marp: "slides",
  docx: "docx",
  word: "docx",
  pdf: "pdf",
  source: "source",
  text: "source",
  plain: "source",
  code: "source",
};

const MIME_MAP: Record<string, ArtifactFormat> = {
  "text/html": "html",
  "application/xhtml+xml": "html",
  "text/markdown": "markdown",
  "text/x-markdown": "markdown",
  "text/csv": "sheet",
  "text/tab-separated-values": "sheet",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "sheet",
  "application/vnd.ms-excel": "sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "slides",
  "application/vnd.ms-powerpoint": "slides",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/msword": "docx",
  "application/pdf": "pdf",
  "text/plain": "source",
};

const BADGE_LABELS: Record<ArtifactFormat, string> = {
  markdown: "Document",
  html: "HTML",
  sheet: "Spreadsheet",
  slides: "Slides",
  docx: "Word Doc",
  pdf: "PDF",
  source: "Source",
};

function readStringField(
  state: Record<string, unknown> | null | undefined,
  key: string,
): string | null {
  if (!state || typeof state !== "object") {
    return null;
  }
  const value = state[key];
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatFromMime(rawMime: string): ArtifactFormat | null {
  const normalized = rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
  return MIME_MAP[normalized] ?? null;
}

function formatFromDataUrl(value: string): ArtifactFormat | null {
  const lower = value.trim().toLowerCase();
  if (!lower.startsWith("data:")) {
    return null;
  }
  const commaIdx = lower.indexOf(",");
  if (commaIdx === -1) {
    return null;
  }
  const header = lower.slice(5, commaIdx);
  return formatFromMime(header);
}

function formatFromFilenameOrUrl(value: string): ArtifactFormat | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const fromData = formatFromDataUrl(trimmed);
  if (fromData) {
    return fromData;
  }
  // Strip query string and hash fragment if present.
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
  const match = /\.([a-z0-9]+)$/i.exec(withoutQuery);
  if (!match?.[1]) {
    return null;
  }
  return EXTENSION_MAP[match[1].toLowerCase()] ?? null;
}

function hasMarpFrontmatter(sourceText: string): boolean {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(
    sourceText.trimStart(),
  );
  if (!match?.[1]) {
    return false;
  }
  return /(?:^|\r?\n)marp\s*:\s*true(?:\s|$)/i.test(match[1]);
}

function countSlideBreaks(sourceText: string): number {
  const lines = sourceText.split(/\r?\n/);
  let inFence = false;
  let count = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && trimmed === "---") {
      count += 1;
    }
  }
  return count;
}

function looksLikeHtml(sourceText: string): boolean {
  const trimmed = sourceText.trimStart();
  if (!trimmed.startsWith("<")) {
    return false;
  }
  if (/^<!doctype\s+html\b/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return true;
  }
  return (
    /<div[\s>]/i.test(trimmed) &&
    /<style[\s>]/i.test(trimmed) &&
    /<script[\s>]/i.test(trimmed)
  );
}

function countDelimitedColumns(line: string, delimiter: "," | "\t"): number {
  let count = 1;
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delimiter) {
      count += 1;
    }
  }
  return inQuotes ? -1 : count;
}

function looksLikeDelimitedTable(sourceText: string): boolean {
  const trimmed = sourceText.trim();
  if (!trimmed) {
    return false;
  }
  // Avoid misclassifying markdown headings, lists, blockquotes, fences, or HTML.
  if (/^(?:#{1,6}\s|[-*+]\s|>\s|```|~~~|<)/.test(trimmed)) {
    return false;
  }

  const nonEmptyLines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (nonEmptyLines.length < 2) {
    return false;
  }

  const sample = nonEmptyLines.slice(0, 10);
  const header = sample[0] ?? "";

  for (const delimiter of ["\t", ","] as const) {
    const headerCols = countDelimitedColumns(header, delimiter);
    if (headerCols < 2) {
      continue;
    }
    // Require at least 3 rows for 2-column CSV to avoid matching prose with commas.
    if (delimiter === "," && headerCols === 2 && sample.length < 3) {
      continue;
    }
    // Header cells should look like labels rather than prose sentences.
    if (delimiter === "," && /[.!?]\s*$/.test(header)) {
      continue;
    }
    const allMatch = sample.every(
      (line) => countDelimitedColumns(line, delimiter) === headerCols,
    );
    if (allMatch) {
      return true;
    }
  }

  return false;
}

function sniffSourceContent(
  sourceText: string,
  stateFormat: string | null,
): ArtifactFormat | null {
  const trimmed = sourceText.trim();
  if (!trimmed) {
    return null;
  }

  // 1. Data-URL signatures (PDF, OOXML, HTML, CSV)
  const fromDataUrl = formatFromDataUrl(trimmed);
  if (fromDataUrl) {
    return fromDataUrl;
  }

  // 2. HTML document / interactive snippet
  if (looksLikeHtml(trimmed)) {
    return "html";
  }

  // 3. Markdown slide decks (Marp frontmatter or explicit slides state + horizontal rules)
  const marp = hasMarpFrontmatter(trimmed);
  const slideBreaks = countSlideBreaks(trimmed);
  if (marp || (slideBreaks >= 2 && stateFormat?.toLowerCase() === "slides")) {
    return "slides";
  }

  // 4. CSV / TSV tabular data
  if (looksLikeDelimitedTable(trimmed)) {
    return "sheet";
  }

  return null;
}

export function detectArtifactFormat(
  snapshot: ArtifactSnapshot,
): ArtifactFormat {
  const state = snapshot.state;
  const stateFormat = readStringField(state, "format");

  // (a) Explicit state metadata: format, mimeType, dataUrl, url, slides array
  if (stateFormat) {
    const mapped = FORMAT_ALIASES[stateFormat.toLowerCase()];
    if (mapped) {
      return mapped;
    }
  }

  const stateMime = readStringField(state, "mimeType");
  if (stateMime) {
    const mapped = formatFromMime(stateMime);
    if (mapped) {
      return mapped;
    }
  }

  const stateDataUrl = readStringField(state, "dataUrl");
  if (stateDataUrl) {
    const mapped = formatFromDataUrl(stateDataUrl);
    if (mapped) {
      return mapped;
    }
  }

  const stateUrl = readStringField(state, "url");
  if (stateUrl) {
    const mapped = formatFromFilenameOrUrl(stateUrl);
    if (mapped) {
      return mapped;
    }
  }

  if (state && Array.isArray(state.slides)) {
    return "slides";
  }

  // (b) Title file extension (rich document/media formats first)
  const trimmedTitle = (snapshot.title ?? "").trim();
  const fromTitle = formatFromFilenameOrUrl(trimmedTitle);
  if (fromTitle && fromTitle !== "source") {
    if (fromTitle === "markdown" && hasMarpFrontmatter(snapshot.sourceText)) {
      return "slides";
    }
    return fromTitle;
  }

  // (c) Sheet kind takes precedence over code-file extensions (e.g. sheet titled "sales.json")
  if (snapshot.kind === "sheet") {
    return "sheet";
  }

  // Only match code extensions on filename-like titles (no whitespace) so prose
  // titles like "Intro to Node.js" or "Migrating to Next.js" remain Markdown.
  if (fromTitle === "source" && !/\s/.test(trimmedTitle)) {
    return "source";
  }

  // (d) sourceText content sniffing
  const sniffed = sniffSourceContent(snapshot.sourceText ?? "", stateFormat);
  if (sniffed) {
    return sniffed;
  }

  if (snapshot.kind === "doc") {
    return "markdown";
  }

  return "source";
}

export function formatBadgeLabel(format: ArtifactFormat): string {
  return BADGE_LABELS[format];
}
