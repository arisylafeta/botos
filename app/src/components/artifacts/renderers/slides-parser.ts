import type { ArtifactSnapshot } from "@/lib/artifacts";
import { decodeXmlText, extractBase64Bytes, readZipEntries } from "./ooxml-zip";

export interface ParsedSlide {
  index: number;
  title?: string;
  markdown: string;
  notes?: string;
}

const PPTX_MIME =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

const XML_ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXmlEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g,
    (match, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const code = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      if (entity.startsWith("#")) {
        const code = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      return XML_ENTITY_MAP[entity] ?? match;
    },
  );
}

function extractFirstHeading(markdown: string): string | undefined {
  const lines = markdown.split("\n");
  let fenceChar: string | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    const fenceMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fenceChar) {
        fenceChar = marker[0];
        fenceLen = marker.length;
        continue;
      }
      if (
        marker[0] === fenceChar &&
        marker.length >= fenceLen &&
        /^[ \t]{0,3}(?:`{3,}|~{3,})[ \t]*$/.test(line)
      ) {
        fenceChar = null;
        fenceLen = 0;
        continue;
      }
    }
    if (fenceChar) continue;

    const headingMatch = line.match(
      /^[ \t]{0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/,
    );
    if (headingMatch) {
      const title = headingMatch[1].trim();
      if (title) return title;
    }
  }
  return undefined;
}

function stripYamlFrontmatter(source: string): string {
  const lines = source.split("\n");
  if (lines.length < 3 || !/^---[ \t]*$/.test(lines[0])) {
    return source;
  }

  let closingIndex = -1;
  let hasYamlKey = false;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) {
      closingIndex = i;
      break;
    }
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^[A-Za-z0-9_.-]+[ \t]*:/.test(trimmed)) {
      hasYamlKey = true;
    } else if (!/^[ \t]+/.test(line) && !trimmed.startsWith("-")) {
      // Non-YAML prose before any closing fence -> treat as normal slide content.
      return source;
    }
  }

  if (closingIndex === -1 || !hasYamlKey) {
    return source;
  }

  return lines.slice(closingIndex + 1).join("\n");
}

function parseMarkdownSlides(rawSource: string): ParsedSlide[] {
  const normalized = rawSource.replace(/\r\n?/g, "\n");
  const withoutFrontmatter = stripYamlFrontmatter(normalized);
  const lines = withoutFrontmatter.split("\n");

  const chunks: string[] = [];
  let current: string[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    const fenceMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fenceChar) {
        fenceChar = marker[0];
        fenceLen = marker.length;
        current.push(line);
        continue;
      }
      if (
        marker[0] === fenceChar &&
        marker.length >= fenceLen &&
        /^[ \t]{0,3}(?:`{3,}|~{3,})[ \t]*$/.test(line)
      ) {
        fenceChar = null;
        fenceLen = 0;
        current.push(line);
        continue;
      }
    }

    if (!fenceChar && /^[ \t]*---[ \t]*$/.test(line)) {
      chunks.push(current.join("\n"));
      current = [];
      continue;
    }

    current.push(line);
  }
  chunks.push(current.join("\n"));

  const slides: ParsedSlide[] = [];
  for (const chunk of chunks) {
    const markdown = chunk.trim();
    if (!markdown) continue;
    slides.push({
      index: slides.length,
      title: extractFirstHeading(markdown),
      markdown,
    });
  }

  return slides;
}

function mapJsonSlideItem(item: unknown, index: number): ParsedSlide | null {
  if (typeof item === "string") {
    const markdown = item.trim();
    if (!markdown) return null;
    return {
      index,
      title: extractFirstHeading(markdown),
      markdown,
    };
  }

  if (!item || typeof item !== "object") return null;
  const record = item as Record<string, unknown>;

  const rawTitle =
    typeof record.title === "string" ? record.title.trim() : undefined;
  const rawNotes =
    typeof record.notes === "string"
      ? record.notes.trim()
      : typeof record.speakerNotes === "string"
        ? record.speakerNotes.trim()
        : undefined;

  let body = "";
  if (typeof record.markdown === "string") {
    body = record.markdown.trim();
  } else if (typeof record.content === "string") {
    body = record.content.trim();
  } else if (typeof record.body === "string") {
    body = record.body.trim();
  } else if (Array.isArray(record.bullets)) {
    body = record.bullets
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => `- ${entry.trim()}`)
      .filter((entry) => entry.length > 2)
      .join("\n");
  } else if (Array.isArray(record.points)) {
    body = record.points
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => `- ${entry.trim()}`)
      .filter((entry) => entry.length > 2)
      .join("\n");
  }

  let markdown = body;
  if (rawTitle) {
    const existingHeading = extractFirstHeading(body);
    if (!existingHeading) {
      markdown = body ? `# ${rawTitle}\n\n${body}` : `# ${rawTitle}`;
    }
  }

  if (!markdown) return null;

  return {
    index,
    title: rawTitle || extractFirstHeading(markdown),
    markdown,
    notes: rawNotes || undefined,
  };
}

function parseJsonSlidesArray(items: unknown[]): ParsedSlide[] {
  const slides: ParsedSlide[] = [];
  for (const item of items) {
    const mapped = mapJsonSlideItem(item, slides.length);
    if (mapped) {
      slides.push(mapped);
    }
  }
  return slides;
}

function tryParseJsonSourceSlides(sourceText: string): ParsedSlide[] | null {
  const trimmed = sourceText.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      Array.isArray((parsed as { slides?: unknown }).slides)
    ) {
      return parseJsonSlidesArray((parsed as { slides: unknown[] }).slides);
    }
  } catch {
    return null;
  }
  return null;
}

interface ExtractedParagraph {
  text: string;
  level: number;
  role: "title" | "subtitle" | "body";
}

function extractParagraphsFromXml(
  xml: string,
  role: ExtractedParagraph["role"],
): ExtractedParagraph[] {
  const paragraphs: ExtractedParagraph[] = [];
  const pRegex = /<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g;

  for (const pMatch of xml.matchAll(pRegex)) {
    const pBody = pMatch[1];
    const lvlMatch = pBody.match(/<a:pPr\b[^>]*\blvl="(\d+)"/);
    const level = lvlMatch ? Number.parseInt(lvlMatch[1], 10) : 0;

    const runs: string[] = [];
    const tokenRegex = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>/g;
    for (const tokenMatch of pBody.matchAll(tokenRegex)) {
      if (tokenMatch[1] !== undefined) {
        runs.push(decodeXmlEntities(tokenMatch[1]));
      } else {
        runs.push(" ");
      }
    }

    const text = runs
      .join("")
      .replace(/[ \t]+/g, " ")
      .trim();
    if (!text) continue;

    paragraphs.push({
      text,
      level: Number.isFinite(level) ? level : 0,
      role,
    });
  }

  return paragraphs;
}

function parsePptxSlideXml(xml: string): {
  title?: string;
  markdown: string;
} {
  const paragraphs: ExtractedParagraph[] = [];
  const spRegex = /<p:sp(?:\s[^>]*)?>([\s\S]*?)<\/p:sp>/g;

  for (const spMatch of xml.matchAll(spRegex)) {
    const spBody = spMatch[1];
    const phMatch = spBody.match(/<p:ph\b[^>]*\btype="([^"]+)"/);
    const phType = phMatch?.[1]?.toLowerCase();

    // Skip non-content slide chrome (slide numbers, footers, dates).
    if (phType === "sldnum" || phType === "ftr" || phType === "dt") {
      continue;
    }

    let role: ExtractedParagraph["role"] = "body";
    if (phType === "title" || phType === "ctrtitle") {
      role = "title";
    } else if (phType === "subtitle") {
      role = "subtitle";
    }

    paragraphs.push(...extractParagraphsFromXml(spBody, role));
  }

  if (paragraphs.length === 0) {
    paragraphs.push(...extractParagraphsFromXml(xml, "body"));
  }

  if (paragraphs.length === 0) {
    return { markdown: "" };
  }

  const hasExplicitTitle = paragraphs.some((p) => p.role === "title");
  let title: string | undefined;
  const lines: string[] = [];

  for (let i = 0; i < paragraphs.length; i += 1) {
    const para = paragraphs[i];
    if (para.role === "title" || (!hasExplicitTitle && i === 0)) {
      if (!title) title = para.text;
      lines.push(`# ${para.text}`);
    } else if (para.role === "subtitle") {
      lines.push(`## ${para.text}`);
    } else {
      const indent = "  ".repeat(Math.max(0, Math.min(para.level, 4)));
      lines.push(`${indent}- ${para.text}`);
    }
  }

  return {
    title,
    markdown: lines.join("\n\n").replace(/\n\n(- )/g, "\n$1"),
  };
}

function parsePptxNotesXml(xml: string): string | undefined {
  const paragraphs: string[] = [];
  const spRegex = /<p:sp(?:\s[^>]*)?>([\s\S]*?)<\/p:sp>/g;

  for (const spMatch of xml.matchAll(spRegex)) {
    const spBody = spMatch[1];
    const phMatch = spBody.match(/<p:ph\b[^>]*\btype="([^"]+)"/);
    const phType = phMatch?.[1]?.toLowerCase();
    if (phType === "sldnum" || phType === "ftr" || phType === "dt") {
      continue;
    }
    for (const para of extractParagraphsFromXml(spBody, "body")) {
      paragraphs.push(para.text);
    }
  }

  if (paragraphs.length === 0) {
    for (const para of extractParagraphsFromXml(xml, "body")) {
      paragraphs.push(para.text);
    }
  }

  const joined = paragraphs.join("\n").trim();
  return joined || undefined;
}

function getPptxCandidate(snapshot: ArtifactSnapshot): string | null {
  const state = snapshot.state ?? {};
  const formatHint =
    typeof state.format === "string" ? state.format.toLowerCase() : "";
  const mimeHint =
    typeof state.mimeType === "string" ? state.mimeType.toLowerCase() : "";
  const titleLower = snapshot.title.trim().toLowerCase();

  const dataUrl = typeof state.dataUrl === "string" ? state.dataUrl.trim() : "";
  const stateBase64 =
    typeof state.base64 === "string" ? state.base64.trim() : "";
  const sourceTrimmed = snapshot.sourceText.trim();

  const isPptxHint =
    titleLower.endsWith(".pptx") ||
    formatHint === "pptx" ||
    mimeHint.includes("presentationml") ||
    mimeHint === PPTX_MIME;

  if (
    dataUrl.toLowerCase().startsWith(`data:${PPTX_MIME}`) ||
    (isPptxHint && dataUrl.toLowerCase().startsWith("data:"))
  ) {
    return dataUrl;
  }

  if (isPptxHint && stateBase64) {
    return stateBase64;
  }

  if (
    sourceTrimmed.toLowerCase().startsWith(`data:${PPTX_MIME}`) ||
    (isPptxHint && sourceTrimmed.toLowerCase().startsWith("data:"))
  ) {
    return sourceTrimmed;
  }

  if (isPptxHint && sourceTrimmed.startsWith("UEsDB")) {
    return sourceTrimmed;
  }

  return null;
}

function isZipHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function normalizeZipPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

function resolveOoxmlTarget(baseDir: string, target: string): string {
  const cleaned = target.replace(/\\/g, "/");
  if (cleaned.startsWith("/")) {
    return normalizeZipPath(cleaned);
  }
  const parts = [...baseDir.split("/").filter(Boolean), ...cleaned.split("/")];
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join("/");
}

function getZipEntry(
  entries: Map<string, Uint8Array>,
  targetPath: string,
): Uint8Array | undefined {
  const normalized = normalizeZipPath(targetPath);
  const exact = entries.get(normalized);
  if (exact) return exact;
  const lower = normalized.toLowerCase();
  for (const [key, value] of entries.entries()) {
    if (normalizeZipPath(key).toLowerCase() === lower) {
      return value;
    }
  }
  return undefined;
}

interface OoxmlRelationship {
  id: string;
  type: string;
  target: string;
}

function parseOoxmlRelationships(xml: string): OoxmlRelationship[] {
  const rels: OoxmlRelationship[] = [];
  const relTagRegex = /<Relationship\b([^>]*?)\/?>/gi;
  for (const match of xml.matchAll(relTagRegex)) {
    const attrs = match[1];
    const idMatch = attrs.match(/\bId="([^"]+)"/i);
    const targetMatch = attrs.match(/\bTarget="([^"]+)"/i);
    const typeMatch = attrs.match(/\bType="([^"]+)"/i);
    if (!idMatch || !targetMatch) continue;
    rels.push({
      id: decodeXmlEntities(idMatch[1]),
      type: typeMatch ? decodeXmlEntities(typeMatch[1]) : "",
      target: decodeXmlEntities(targetMatch[1]),
    });
  }
  return rels;
}

function getOrderedPptxSlides(
  entries: Map<string, Uint8Array>,
): Array<{ path: string; fallbackNum: number; bytes: Uint8Array }> {
  const ordered: Array<{
    path: string;
    fallbackNum: number;
    bytes: Uint8Array;
  }> = [];
  const seen = new Set<string>();

  const presentationBytes = getZipEntry(entries, "ppt/presentation.xml");
  const presentationRelsBytes = getZipEntry(
    entries,
    "ppt/_rels/presentation.xml.rels",
  );

  if (presentationBytes && presentationRelsBytes) {
    const presentationXml = decodeXmlText(presentationBytes);
    const rels = parseOoxmlRelationships(decodeXmlText(presentationRelsBytes));
    const relTargetById = new Map<string, string>();
    for (const rel of rels) {
      relTargetById.set(rel.id, resolveOoxmlTarget("ppt", rel.target));
    }

    const sldIdLstMatch = presentationXml.match(
      /<(?:p:)?sldIdLst\b[^>]*>([\s\S]*?)<\/(?:p:)?sldIdLst>/i,
    );
    const sldIdSource = sldIdLstMatch ? sldIdLstMatch[1] : presentationXml;
    const sldIdRegex = /<(?:p:)?sldId\b([^>]*?)\/?>/gi;

    for (const match of sldIdSource.matchAll(sldIdRegex)) {
      const attrs = match[1];
      const ridMatch = attrs.match(/\br:id="([^"]+)"/i);
      if (!ridMatch) continue;
      const targetPath = relTargetById.get(decodeXmlEntities(ridMatch[1]));
      if (!targetPath) continue;
      const key = targetPath.toLowerCase();
      if (seen.has(key)) continue;
      const bytes = getZipEntry(entries, targetPath);
      if (!bytes) continue;
      seen.add(key);
      const numMatch = targetPath.match(/slide(\d+)\.xml$/i);
      ordered.push({
        path: targetPath,
        fallbackNum: numMatch
          ? Number.parseInt(numMatch[1], 10)
          : ordered.length + 1,
        bytes,
      });
    }
  }

  if (ordered.length > 0) {
    return ordered;
  }

  // Fallback: numeric filename order for minimal .pptx archives without presentation.xml/.rels.
  const fallback: Array<{
    path: string;
    fallbackNum: number;
    bytes: Uint8Array;
  }> = [];
  for (const [name, content] of entries.entries()) {
    const normalized = normalizeZipPath(name);
    const match = normalized.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
    if (!match) continue;
    fallback.push({
      path: normalized,
      fallbackNum: Number.parseInt(match[1], 10),
      bytes: content,
    });
  }
  fallback.sort((a, b) => a.fallbackNum - b.fallbackNum);
  return fallback;
}

function getNotesBytesForSlide(
  entries: Map<string, Uint8Array>,
  slidePath: string,
  fallbackNum: number,
): Uint8Array | undefined {
  const normalized = normalizeZipPath(slidePath);
  const slashIdx = normalized.lastIndexOf("/");
  const dir = slashIdx >= 0 ? normalized.slice(0, slashIdx) : "";
  const filename = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
  const relsPath = dir
    ? `${dir}/_rels/${filename}.rels`
    : `_rels/${filename}.rels`;

  const slideRelsBytes = getZipEntry(entries, relsPath);
  if (slideRelsBytes) {
    const rels = parseOoxmlRelationships(decodeXmlText(slideRelsBytes));
    const notesRel = rels.find(
      (rel) =>
        rel.type.toLowerCase().includes("notesslide") ||
        /notesSlide\d*\.xml$/i.test(rel.target),
    );
    if (notesRel) {
      const notesPath = resolveOoxmlTarget(dir, notesRel.target);
      const bytes = getZipEntry(entries, notesPath);
      if (bytes) return bytes;
    }
  }

  return getZipEntry(entries, `ppt/notesSlides/notesSlide${fallbackNum}.xml`);
}

async function parsePptxSlides(candidate: string): Promise<ParsedSlide[]> {
  const bytes = extractBase64Bytes(candidate);
  if (!bytes || !isZipHeader(bytes)) {
    throw new Error("Invalid PowerPoint (.pptx) archive data.");
  }

  const entries = await readZipEntries(bytes);
  const slideEntries = getOrderedPptxSlides(entries);

  const slides: ParsedSlide[] = [];
  for (const entry of slideEntries) {
    const xml = decodeXmlText(entry.bytes);
    const { title, markdown } = parsePptxSlideXml(xml);

    const notesBytes = getNotesBytesForSlide(
      entries,
      entry.path,
      entry.fallbackNum,
    );
    const notes = notesBytes
      ? parsePptxNotesXml(decodeXmlText(notesBytes))
      : undefined;

    slides.push({
      index: slides.length,
      title,
      markdown: markdown || `*Slide ${slides.length + 1}*`,
      notes,
    });
  }

  return slides;
}

export async function parseSlides(
  snapshot: ArtifactSnapshot,
): Promise<ParsedSlide[]> {
  const pptxCandidate = getPptxCandidate(snapshot);
  if (pptxCandidate) {
    return parsePptxSlides(pptxCandidate);
  }

  if (Array.isArray(snapshot.state?.slides)) {
    const stateSlides = parseJsonSlidesArray(snapshot.state.slides);
    if (stateSlides.length > 0 || !snapshot.sourceText.trim()) {
      return stateSlides;
    }
  }

  const jsonSlides = tryParseJsonSourceSlides(snapshot.sourceText);
  if (jsonSlides !== null) {
    return jsonSlides;
  }

  if (!snapshot.sourceText.trim()) {
    return [];
  }

  return parseMarkdownSlides(snapshot.sourceText);
}
