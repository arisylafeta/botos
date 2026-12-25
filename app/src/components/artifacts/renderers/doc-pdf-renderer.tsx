import {
  IconAlertTriangle,
  IconDownload,
  IconExternalLink,
  IconFileText,
} from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
} from "@/lib/markdown";
import { detectArtifactFormat } from "./detect-format";
import { decodeXmlText, extractBase64Bytes, readZipEntries } from "./ooxml-zip";
import type { ArtifactRendererProps } from "./types";

const PDF_MIME = "application/pdf";
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const PDF_DATA_URL_PREFIX = /^data:application\/pdf(?:;[^,]*)?;base64,/i;
const DOCX_DATA_URL_PREFIX =
  /^data:(?:application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|application\/octet-stream)(?:;[^,]*)?;base64,/i;
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/**
 * Normalize and validate a same-origin `/api/` relative URL, rejecting path
 * traversal (`..`), backslashes (`\`), and protocol-relative (`//`) bypasses.
 */
export function normalizeSafeRelativeApiUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/api/") || trimmed.startsWith("//")) return null;
  if (trimmed.includes("\\")) return null;
  const rawPath = trimmed.split(/[?#]/, 1)[0] ?? "";
  if (rawPath.split("/").some((segment) => segment === "..")) return null;
  try {
    const baseOrigin =
      typeof window !== "undefined" &&
      window.location?.origin &&
      window.location.origin !== "null"
        ? window.location.origin
        : "https://localhost";
    const parsed = new URL(trimmed, baseOrigin);
    if (parsed.origin !== baseOrigin) return null;
    if (!parsed.pathname.startsWith("/api/")) return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

/**
 * Only allow `https:` URLs or validated same-origin `/api/` paths (never protocol-relative `//`,
 * path traversal `..`, backslashes `\`, `javascript:`, `vbscript:`, `data:text/html`, `file:`,
 * `blob:`, or plain `http:`).
 */
export function isSafeDocumentUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/api/")) {
    return normalizeSafeRelativeApiUrl(trimmed) !== null;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sanitizeFilename(title: string, ext: "pdf" | "docx"): string {
  const base = title
    .trim()
    .replace(/[^a-zA-Z0-9._ -]+/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  const fallback = `document.${ext}`;
  if (!base) return fallback;
  return base.toLowerCase().endsWith(`.${ext}`) ? base : `${base}.${ext}`;
}

export function resolveDocumentKind(
  snapshot: ArtifactRendererProps["snapshot"],
): "pdf" | "docx" {
  const detected = detectArtifactFormat(snapshot);
  if (detected === "pdf" || detected === "docx") return detected;

  const stateFormat = asNonEmptyString(snapshot.state?.format)?.toLowerCase();
  if (stateFormat === "pdf") return "pdf";
  if (stateFormat === "docx" || stateFormat === "word") return "docx";

  const mime = asNonEmptyString(snapshot.state?.mimeType)?.toLowerCase() ?? "";
  if (mime.includes("pdf")) return "pdf";
  if (mime.includes("wordprocessingml") || mime.includes("msword")) {
    return "docx";
  }

  const title = snapshot.title.toLowerCase();
  if (title.endsWith(".pdf")) return "pdf";
  if (title.endsWith(".docx")) return "docx";

  const candidate =
    asNonEmptyString(snapshot.state?.dataUrl) ??
    asNonEmptyString(snapshot.state?.url) ??
    snapshot.sourceText.trim();
  if (
    PDF_DATA_URL_PREFIX.test(candidate) ||
    candidate.toLowerCase().endsWith(".pdf") ||
    candidate.startsWith("%PDF-")
  ) {
    return "pdf";
  }
  if (
    DOCX_DATA_URL_PREFIX.test(candidate) ||
    candidate.toLowerCase().endsWith(".docx")
  ) {
    return "docx";
  }
  return "pdf";
}

// ---------------------------------------------------------------------------
// Minimal zero-dependency OOXML XML parser for word/document.xml -> Markdown
// ---------------------------------------------------------------------------

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
}

function decodeXmlEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (match, entity: string) => {
      switch (entity) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default: {
          const code = entity.startsWith("#x")
            ? Number.parseInt(entity.slice(2), 16)
            : Number.parseInt(entity.slice(1), 10);
          if (Number.isNaN(code) || code < 0 || code > 0x10ffff) return match;
          try {
            return String.fromCodePoint(code);
          } catch {
            return match;
          }
        }
      }
    },
  );
}

function parseXmlAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of attrSource.matchAll(attrRe)) {
    const key = match[1];
    const value = match[2] ?? match[3] ?? "";
    if (key) attrs[key] = decodeXmlEntities(value);
  }
  return attrs;
}

function parseXmlTree(xml: string): XmlNode {
  const cleaned = xml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[\s\S]*?>/gi, "");

  const root: XmlNode = { tag: "#root", attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  const tokenRe = /<(\/?)([\w:.-]+)([^>]*?)(\/?)>|([^<]+)/g;

  for (const match of cleaned.matchAll(tokenRe)) {
    const [, closingSlash, tagName, rawAttrs, selfClosingSlash, textChunk] =
      match;
    const current = stack[stack.length - 1];
    if (!current) continue;

    if (textChunk !== undefined) {
      if (textChunk.length > 0) {
        current.children.push(decodeXmlEntities(textChunk));
      }
      continue;
    }

    if (!tagName) continue;

    if (closingSlash === "/") {
      // Pop back to matching tag if present on stack
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]?.tag === tagName) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const node: XmlNode = {
      tag: tagName,
      attrs: rawAttrs ? parseXmlAttributes(rawAttrs) : {},
      children: [],
    };
    current.children.push(node);

    if (selfClosingSlash !== "/") {
      stack.push(node);
    }
  }

  return root;
}

function localTag(tag: string): string {
  const idx = tag.indexOf(":");
  return idx >= 0 ? tag.slice(idx + 1) : tag;
}

function firstChild(node: XmlNode, name: string): XmlNode | undefined {
  for (const child of node.children) {
    if (typeof child !== "string" && localTag(child.tag) === name) {
      return child;
    }
  }
  return undefined;
}

function getAttr(node: XmlNode, localName: string): string | undefined {
  for (const [key, val] of Object.entries(node.attrs)) {
    if (key === localName || localTag(key) === localName) {
      return val;
    }
  }
  return undefined;
}

function isToggleEnabled(node: XmlNode | undefined): boolean {
  if (!node) return false;
  const val = getAttr(node, "val")?.toLowerCase();
  if (val === undefined) return true;
  return val !== "0" && val !== "false" && val !== "none";
}

function collectText(node: XmlNode): string {
  let out = "";
  for (const child of node.children) {
    if (typeof child === "string") {
      out += child;
    } else {
      out += collectText(child);
    }
  }
  return out;
}

function escapeMarkdownPlainSegment(segment: string): string {
  return segment
    .replace(/\\/g, "\\\\")
    .replace(/([<>`*_~&])/g, "\\$1")
    .replace(/\[/g, "&#91;")
    .replace(/\]/g, "&#93;");
}

function escapeMarkdownText(text: string): string {
  const parts = text.split(/(https?:\/\/\S+)/g);
  return parts
    .map((part, idx) =>
      idx % 2 === 1 ? part : escapeMarkdownPlainSegment(part),
    )
    .join("");
}

function formatRunMarkdown(run: XmlNode, inTableCell: boolean): string {
  const rPr = firstChild(run, "rPr");
  const isBold = isToggleEnabled(rPr ? firstChild(rPr, "b") : undefined);
  const isItalic = isToggleEnabled(rPr ? firstChild(rPr, "i") : undefined);

  let raw = "";
  for (const child of run.children) {
    if (typeof child === "string") continue;
    const name = localTag(child.tag);
    if (name === "t") {
      raw += escapeMarkdownText(collectText(child));
    } else if (name === "tab") {
      raw += inTableCell ? " " : "    ";
    } else if (name === "br" || name === "cr") {
      raw += inTableCell ? " " : "  \n";
    }
  }

  if (!raw) return "";
  if (!isBold && !isItalic) return raw;

  const leading = raw.match(/^\s*/)?.[0] ?? "";
  const trailing = raw.match(/\s*$/)?.[0] ?? "";
  const core = raw.slice(leading.length, raw.length - trailing.length);
  if (!core) return raw;

  const marker = isBold && isItalic ? "***" : isBold ? "**" : "*";
  return `${leading}${marker}${core}${marker}${trailing}`;
}

function extractInlineMarkdown(
  container: XmlNode,
  inTableCell: boolean,
): string {
  let out = "";
  for (const child of container.children) {
    if (typeof child === "string") continue;
    const name = localTag(child.tag);
    if (name === "r") {
      out += formatRunMarkdown(child, inTableCell);
    } else if (
      name === "hyperlink" ||
      name === "ins" ||
      name === "smartTag" ||
      name === "sdt" ||
      name === "sdtContent"
    ) {
      out += extractInlineMarkdown(child, inTableCell);
    }
  }
  return out;
}

function headingLevelForStyle(styleVal: string | undefined): number | null {
  if (!styleVal) return null;
  const normalized = styleVal.trim().toLowerCase().replace(/\s+/g, "");
  if (normalized === "title" || normalized === "heading1") return 1;
  if (normalized === "subtitle" || normalized === "heading2") return 2;
  if (normalized === "heading3") return 3;
  if (normalized === "heading4") return 4;
  return null;
}

interface RenderedBlock {
  kind: "list" | "block";
  markdown: string;
}

function renderParagraph(p: XmlNode): RenderedBlock | null {
  const text = extractInlineMarkdown(p, false).trim();
  if (!text) return null;

  const pPr = firstChild(p, "pPr");
  const pStyle = pPr ? firstChild(pPr, "pStyle") : undefined;
  const styleVal = pStyle ? getAttr(pStyle, "val") : undefined;

  const headingLevel = headingLevelForStyle(styleVal);
  if (headingLevel) {
    const cleanHeading = text.replace(/\n+/g, " ");
    return {
      kind: "block",
      markdown: `${"#".repeat(headingLevel)} ${cleanHeading}`,
    };
  }

  const numPr = pPr ? firstChild(pPr, "numPr") : undefined;
  const styleLower = styleVal?.toLowerCase() ?? "";
  const isListStyle =
    styleLower.includes("list") || styleLower.includes("bullet");

  if (numPr || isListStyle) {
    const ilvlNode = numPr ? firstChild(numPr, "ilvl") : undefined;
    const rawLevel = Number.parseInt(getAttr(ilvlNode ?? p, "val") ?? "0", 10);
    const indentLevel = Number.isNaN(rawLevel)
      ? 0
      : Math.max(0, Math.min(rawLevel, 6));
    const indent = "  ".repeat(indentLevel);
    return {
      kind: "list",
      markdown: `${indent}- ${text.replace(/\n+/g, " ")}`,
    };
  }

  return { kind: "block", markdown: text };
}

function collectTableElements(
  node: XmlNode,
  target: "tr" | "tc",
  out: XmlNode[],
): void {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    const name = localTag(child.tag);
    if (name === target) {
      out.push(child);
    } else if (name === "sdt" || name === "sdtContent") {
      collectTableElements(child, target, out);
    }
  }
}

function collectCellParagraphs(node: XmlNode, parts: string[]): void {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    const name = localTag(child.tag);
    if (name === "p") {
      const cellText = extractInlineMarkdown(child, true).trim();
      if (cellText) parts.push(cellText);
    } else if (name === "sdt" || name === "sdtContent") {
      collectCellParagraphs(child, parts);
    }
  }
}

function renderTable(tbl: XmlNode): RenderedBlock | null {
  const rows: string[][] = [];
  const trNodes: XmlNode[] = [];
  collectTableElements(tbl, "tr", trNodes);

  for (const tr of trNodes) {
    const cells: string[] = [];
    const tcNodes: XmlNode[] = [];
    collectTableElements(tr, "tc", tcNodes);

    for (const tc of tcNodes) {
      const parts: string[] = [];
      collectCellParagraphs(tc, parts);
      const joined = parts
        .join(" ")
        .replace(/\|/g, "\\|")
        .replace(/\r?\n/g, " ")
        .trim();
      cells.push(joined);
    }
    if (cells.length > 0) rows.push(cells);
  }

  if (rows.length === 0) return null;

  const colCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (colCount === 0) return null;

  const normalizeRow = (row: string[]) => {
    const padded = [...row];
    while (padded.length < colCount) padded.push("");
    return `| ${padded.join(" | ")} |`;
  };

  const headerRow = rows[0] ?? [];
  const separator = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const bodyRows = rows.slice(1).map(normalizeRow);

  return {
    kind: "block",
    markdown: [normalizeRow(headerRow), separator, ...bodyRows].join("\n"),
  };
}

function findBody(root: XmlNode): XmlNode | null {
  const queue: XmlNode[] = [root];
  while (queue.length > 0) {
    const node = queue.shift();
    if (!node) continue;
    if (localTag(node.tag) === "body") return node;
    for (const child of node.children) {
      if (typeof child !== "string") queue.push(child);
    }
  }
  return null;
}

function collectBodyBlocks(container: XmlNode, blocks: RenderedBlock[]): void {
  for (const child of container.children) {
    if (typeof child === "string") continue;
    const name = localTag(child.tag);
    if (name === "p") {
      const rendered = renderParagraph(child);
      if (rendered) blocks.push(rendered);
    } else if (name === "tbl") {
      const rendered = renderTable(child);
      if (rendered) blocks.push(rendered);
    } else if (name === "sdt" || name === "sdtContent") {
      collectBodyBlocks(child, blocks);
    }
  }
}

export function docxXmlToMarkdown(xml: string): string {
  const tree = parseXmlTree(xml);
  const body = findBody(tree);
  if (!body) {
    throw new Error("Invalid Word document: missing document body.");
  }

  const blocks: RenderedBlock[] = [];
  collectBodyBlocks(body, blocks);

  const parts: string[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const current = blocks[i];
    const prev = i > 0 ? blocks[i - 1] : undefined;
    if (!current) continue;
    if (i === 0) {
      parts.push(current.markdown);
    } else if (current.kind === "list" && prev?.kind === "list") {
      parts.push(`\n${current.markdown}`);
    } else {
      parts.push(`\n\n${current.markdown}`);
    }
  }

  return parts.join("").trim();
}

// ---------------------------------------------------------------------------
// State resolution for PDF & DOCX
// ---------------------------------------------------------------------------

type PdfState =
  | { status: "loading" }
  | { status: "empty" }
  | { status: "error"; message: string }
  | { status: "ready"; url: string; mode: "iframe"; isBlob: boolean }
  | { status: "ready"; url: string; mode: "external" };

type DocxState =
  | { status: "loading" }
  | { status: "empty" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      markdown: string;
      bytes: Uint8Array | null;
      externalUrl: string | null;
    };

function PdfDocumentView({ snapshot }: ArtifactRendererProps) {
  const [state, setState] = useState<PdfState>({ status: "loading" });

  const filename = useMemo(
    () => sanitizeFilename(snapshot.title, "pdf"),
    [snapshot.title],
  );

  useEffect(() => {
    let createdBlobUrl: string | null = null;

    const stateUrl = asNonEmptyString(snapshot.state?.url);
    const stateDataUrl = asNonEmptyString(snapshot.state?.dataUrl);
    const sourceText = snapshot.sourceText.trim();

    const finishWithBytes = (raw: string) => {
      const bytes = extractBase64Bytes(raw);
      if (!bytes || bytes.byteLength === 0) {
        setState({
          status: "error",
          message: "Couldn't decode embedded PDF data.",
        });
        return;
      }
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: PDF_MIME });
      createdBlobUrl = URL.createObjectURL(blob);
      setState({
        status: "ready",
        url: createdBlobUrl,
        mode: "iframe",
        isBlob: true,
      });
    };

    const finishWithUrl = (rawUrl: string) => {
      const normalizedApi = normalizeSafeRelativeApiUrl(rawUrl);
      if (normalizedApi) {
        setState({
          status: "ready",
          url: normalizedApi,
          mode: "iframe",
          isBlob: false,
        });
        return;
      }
      if (isSafeDocumentUrl(rawUrl)) {
        setState({ status: "ready", url: rawUrl.trim(), mode: "external" });
        return;
      }
      setState({
        status: "error",
        message:
          "Blocked unsafe PDF URL. Only HTTPS, relative /api/ paths, or embedded PDF data are allowed.",
      });
    };

    if (stateUrl) {
      if (PDF_DATA_URL_PREFIX.test(stateUrl)) {
        finishWithBytes(stateUrl);
      } else {
        finishWithUrl(stateUrl);
      }
    } else if (stateDataUrl) {
      if (
        PDF_DATA_URL_PREFIX.test(stateDataUrl) ||
        !SCHEME_RE.test(stateDataUrl)
      ) {
        finishWithBytes(stateDataUrl);
      } else {
        setState({
          status: "error",
          message: "Blocked unsafe PDF data URL.",
        });
      }
    } else if (sourceText) {
      if (PDF_DATA_URL_PREFIX.test(sourceText)) {
        finishWithBytes(sourceText);
      } else if (
        SCHEME_RE.test(sourceText) ||
        sourceText.startsWith("//") ||
        sourceText.startsWith("/api/")
      ) {
        finishWithUrl(sourceText);
      } else {
        finishWithBytes(sourceText);
      }
    } else {
      setState({ status: "empty" });
    }

    return () => {
      if (createdBlobUrl) {
        URL.revokeObjectURL(createdBlobUrl);
      }
    };
  }, [snapshot.sourceText, snapshot.state?.dataUrl, snapshot.state?.url]);

  if (state.status === "loading") {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-2 bg-background p-6 text-center"
        data-slot="doc-pdf-loading"
      >
        <IconFileText className="size-6 animate-pulse text-muted-foreground motion-reduce:animate-none" />
        <p className="text-muted-foreground text-sm">Preparing PDF preview…</p>
      </div>
    );
  }

  if (state.status === "empty") {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-2 bg-background p-6 text-center"
        data-slot="doc-pdf-empty"
      >
        <IconFileText className="size-7 text-muted-foreground/70" />
        <p className="font-medium text-foreground text-sm">
          No PDF content to preview
        </p>
        <p className="max-w-sm text-muted-foreground text-xs">
          This artifact does not contain embedded PDF data or a document URL.
        </p>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-3 bg-background p-6 text-center"
        data-slot="doc-pdf-error"
        role="alert"
      >
        <div className="flex size-10 items-center justify-center rounded-full border border-destructive/20 bg-destructive/10 text-destructive">
          <IconAlertTriangle className="size-5" />
        </div>
        <div className="space-y-1">
          <p className="font-medium text-foreground text-sm">
            Unable to preview PDF
          </p>
          <p className="max-w-md text-muted-foreground text-xs">
            {state.message}
          </p>
        </div>
      </div>
    );
  }

  if (state.mode === "external") {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-4 bg-background p-6 text-center"
        data-slot="doc-pdf-external-card"
      >
        <div className="flex size-12 items-center justify-center rounded-2xl border border-border bg-card text-foreground">
          <IconFileText className="size-6" />
        </div>
        <div className="space-y-1">
          <p className="font-medium text-foreground text-sm">{filename}</p>
          <p className="max-w-sm text-muted-foreground text-xs">
            External PDFs open in a new tab instead of an embedded frame.
          </p>
        </div>
        <Button
          className="min-h-11 md:min-h-9"
          render={
            <a href={state.url} rel="noopener noreferrer" target="_blank" />
          }
          variant="secondary"
        >
          <IconExternalLink className="size-4" />
          Open PDF in new tab
        </Button>
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background"
      data-slot="doc-pdf-viewer"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-border border-b bg-card px-3 py-1.5">
        <span className="truncate text-muted-foreground text-xs">
          {filename}
        </span>
        <Button
          className="min-h-11 md:min-h-8"
          render={
            <a
              download={filename}
              href={state.url}
              rel="noopener noreferrer"
              target="_blank"
            />
          }
          size="sm"
          variant="secondary"
        >
          {state.isBlob ? (
            <IconDownload className="size-3.5" />
          ) : (
            <IconExternalLink className="size-3.5" />
          )}
          Open / Download PDF
        </Button>
      </div>
      <div className="min-h-0 flex-1 bg-muted/20">
        <iframe
          className="h-full w-full border-0"
          referrerPolicy="no-referrer"
          src={state.url}
          title={snapshot.title}
        />
      </div>
    </div>
  );
}

function DocxDocumentView({ snapshot }: ArtifactRendererProps) {
  const [state, setState] = useState<DocxState>({ status: "loading" });

  const filename = useMemo(
    () => sanitizeFilename(snapshot.title, "docx"),
    [snapshot.title],
  );

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });

    const run = async () => {
      const stateDataUrl = asNonEmptyString(snapshot.state?.dataUrl);
      const stateUrl = asNonEmptyString(snapshot.state?.url);
      const sourceText = snapshot.sourceText.trim();

      const rawBase64 = stateDataUrl ?? (sourceText || null);

      if (!rawBase64 && stateUrl) {
        if (isSafeDocumentUrl(stateUrl)) {
          if (!cancelled) {
            setState({
              status: "ready",
              markdown: "",
              bytes: null,
              externalUrl: stateUrl,
            });
          }
          return;
        }
        if (!cancelled) {
          setState({
            status: "error",
            message:
              "Blocked unsafe Word document URL. Only HTTPS, relative /api/ paths, or embedded DOCX data are allowed.",
          });
        }
        return;
      }

      if (!rawBase64) {
        if (!cancelled) setState({ status: "empty" });
        return;
      }

      if (
        !DOCX_DATA_URL_PREFIX.test(rawBase64) &&
        (SCHEME_RE.test(rawBase64) || rawBase64.startsWith("//"))
      ) {
        if (isSafeDocumentUrl(rawBase64)) {
          if (!cancelled) {
            setState({
              status: "ready",
              markdown: "",
              bytes: null,
              externalUrl: rawBase64,
            });
          }
          return;
        }
        if (!cancelled) {
          setState({
            status: "error",
            message:
              "Blocked unsafe Word document URL. Only HTTPS, relative /api/ paths, or embedded DOCX data are allowed.",
          });
        }
        return;
      }

      const bytes = extractBase64Bytes(rawBase64);
      if (!bytes || bytes.byteLength === 0) {
        if (!cancelled) {
          setState({
            status: "error",
            message: "Couldn't decode Word document (.docx) base64 data.",
          });
        }
        return;
      }

      try {
        const entries = await readZipEntries(bytes);
        let xmlBytes = entries.get("word/document.xml");
        if (!xmlBytes) {
          for (const [name, entry] of entries.entries()) {
            if (name.toLowerCase() === "word/document.xml") {
              xmlBytes = entry;
              break;
            }
          }
        }
        if (!xmlBytes) {
          throw new Error("This .docx archive is missing word/document.xml.");
        }
        const xml = decodeXmlText(xmlBytes);
        const markdown = docxXmlToMarkdown(xml);
        if (!cancelled) {
          setState({
            status: "ready",
            markdown,
            bytes,
            externalUrl: null,
          });
        }
      } catch (error) {
        if (!cancelled) {
          setState({
            status: "error",
            message:
              error instanceof Error
                ? error.message
                : "Couldn't read this Word document (.docx).",
          });
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [snapshot.sourceText, snapshot.state?.dataUrl, snapshot.state?.url]);

  const handleDownloadDocx = useCallback(() => {
    if (state.status !== "ready" || !state.bytes) return;
    const copy = new Uint8Array(state.bytes.byteLength);
    copy.set(state.bytes);
    const blob = new Blob([copy], { type: DOCX_MIME });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noreferrer noopener";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [filename, state]);

  if (state.status === "loading") {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-2 bg-background p-6 text-center"
        data-slot="doc-docx-loading"
      >
        <IconFileText className="size-6 animate-pulse text-muted-foreground motion-reduce:animate-none" />
        <p className="text-muted-foreground text-sm">Reading Word document…</p>
      </div>
    );
  }

  if (state.status === "empty") {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-2 bg-background p-6 text-center"
        data-slot="doc-docx-empty"
      >
        <IconFileText className="size-7 text-muted-foreground/70" />
        <p className="font-medium text-foreground text-sm">
          No Word document content
        </p>
        <p className="max-w-sm text-muted-foreground text-xs">
          This artifact does not contain embedded .docx data or a document URL.
        </p>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-3 bg-background p-6 text-center"
        data-slot="doc-docx-error"
        role="alert"
      >
        <div className="flex size-10 items-center justify-center rounded-full border border-destructive/20 bg-destructive/10 text-destructive">
          <IconAlertTriangle className="size-5" />
        </div>
        <div className="space-y-1">
          <p className="font-medium text-foreground text-sm">
            Unable to read Word document
          </p>
          <p className="max-w-md text-muted-foreground text-xs">
            {state.message}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background"
      data-slot="doc-docx-viewer"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-border border-b bg-card px-3 py-1.5">
        <span className="truncate text-muted-foreground text-xs">
          {filename}
        </span>
        {state.bytes ? (
          <Button
            className="min-h-11 md:min-h-8"
            onClick={handleDownloadDocx}
            size="sm"
            variant="secondary"
          >
            <IconDownload className="size-3.5" />
            Download .docx
          </Button>
        ) : state.externalUrl ? (
          <Button
            className="min-h-11 md:min-h-8"
            render={
              <a
                download={filename}
                href={state.externalUrl}
                rel="noreferrer noopener"
                target="_blank"
              />
            }
            size="sm"
            variant="secondary"
          >
            <IconExternalLink className="size-3.5" />
            Download .docx
          </Button>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-5 py-6 sm:px-8">
        {state.markdown ? (
          <div className="mx-auto max-w-3xl break-words text-foreground text-sm leading-relaxed">
            <BotMarkdown
              components={markdownComponents}
              plugins={markdownPlugins}
            >
              {state.markdown}
            </BotMarkdown>
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 py-12 text-center">
            <IconFileText className="size-7 text-muted-foreground/70" />
            <p className="font-medium text-foreground text-sm">
              {state.externalUrl
                ? "Download to view this Word document"
                : "This Word document has no readable text"}
            </p>
            <p className="max-w-sm text-muted-foreground text-xs">
              {state.externalUrl
                ? "External .docx files can be downloaded directly using the button above."
                : "Use Download .docx above to open the original file."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Renders Word (`.docx`) documents as structured Markdown via OOXML parsing and
 * PDF (`.pdf`) documents inside an object-URL or safe-URL iframe with download fallbacks.
 */
export function DocPdfRenderer({ snapshot, reloadKey }: ArtifactRendererProps) {
  const kind = resolveDocumentKind(snapshot);
  if (kind === "docx") {
    return (
      <DocxDocumentView
        key={`docx-${snapshot.id}-${reloadKey ?? 0}`}
        snapshot={snapshot}
      />
    );
  }
  return (
    <PdfDocumentView
      key={`pdf-${snapshot.id}-${reloadKey ?? 0}`}
      snapshot={snapshot}
    />
  );
}
