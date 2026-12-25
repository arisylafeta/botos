import {
  IconAlertTriangle,
  IconCheck,
  IconCode,
  IconCopy,
  IconDownload,
  IconEye,
} from "@tabler/icons-react";
import {
  Component,
  type ErrorInfo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ArtifactSnapshot } from "@/lib/artifacts";
import { cn } from "@/lib/utils";
import { detectArtifactFormat, formatBadgeLabel } from "./detect-format";
import { DocPdfRenderer } from "./doc-pdf-renderer";
import { HtmlSandboxRenderer } from "./html-sandbox-renderer";
import { MarkdownRenderer } from "./markdown-renderer";
import { decodeXmlText, extractBase64Bytes } from "./ooxml-zip";
import { SheetRenderer } from "./sheet-renderer";
import { SlidesRenderer } from "./slides-renderer";
import type {
  ArtifactFormat,
  ArtifactRendererProps,
  ArtifactViewMode,
} from "./types";

const BASE64_DATA_URL_HEADER_RE = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,/i;
const TEXT_DATA_URL_RE =
  /^data:(text\/(?:html|markdown|x-markdown|plain))(?:;charset=[^;,]+)?(?:;(base64))?,([\s\S]*)$/i;

const SAFE_DOWNLOAD_BINARY_MIMES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/csv",
  "text/tab-separated-values",
  "text/markdown",
  "text/x-markdown",
  "text/plain",
  "application/json",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const MIME_TO_SAFE_EXT: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    ".docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    ".pptx",
  "text/csv": ".csv",
  "text/tab-separated-values": ".tsv",
  "text/markdown": ".md",
  "text/x-markdown": ".md",
  "text/plain": ".txt",
  "application/json": ".json",
};

const DANGEROUS_DOWNLOAD_EXTS = new Set([
  ".sh",
  ".exe",
  ".bat",
  ".cmd",
  ".svg",
  ".msi",
  ".ps1",
  ".dmg",
  ".app",
]);

const FORMAT_DOWNLOAD_META: Record<
  ArtifactFormat,
  { ext: string; mime: string; allowedExts: readonly string[] }
> = {
  markdown: {
    ext: ".md",
    mime: "text/markdown;charset=utf-8",
    allowedExts: [".md", ".txt"],
  },
  html: {
    ext: ".html",
    mime: "text/html;charset=utf-8",
    allowedExts: [".html"],
  },
  sheet: {
    ext: ".csv",
    mime: "text/csv;charset=utf-8",
    allowedExts: [".csv", ".tsv", ".xlsx", ".json"],
  },
  slides: {
    ext: ".md",
    mime: "text/markdown;charset=utf-8",
    allowedExts: [".md", ".pptx"],
  },
  docx: {
    ext: ".docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    allowedExts: [".docx"],
  },
  pdf: {
    ext: ".pdf",
    mime: "application/pdf",
    allowedExts: [".pdf"],
  },
  source: {
    ext: ".txt",
    mime: "text/plain;charset=utf-8",
    allowedExts: [
      ".txt",
      ".json",
      ".md",
      ".csv",
      ".tsv",
      ".py",
      ".ts",
      ".tsx",
      ".js",
      ".jsx",
      ".yaml",
      ".yml",
      ".css",
      ".sql",
      ".rs",
      ".go",
      ".java",
      ".rb",
      ".toml",
      ".xml",
    ],
  },
};

export function decodeTextDataUrl(raw: string): string | null {
  const trimmed = raw.trim();
  const match = TEXT_DATA_URL_RE.exec(trimmed);
  if (!match) {
    return null;
  }
  const isBase64 = Boolean(match[2]);
  const payload = match[3] ?? "";
  if (isBase64) {
    const bytes = extractBase64Bytes(trimmed);
    return bytes ? decodeXmlText(bytes) : null;
  }
  try {
    return decodeURIComponent(payload);
  } catch {
    return payload;
  }
}

export function resolveSafePdfDownloadUrl(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\\")) {
    return null;
  }
  if (/^https:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "https:" ? parsed.toString() : null;
    } catch {
      return null;
    }
  }
  if (trimmed.startsWith("/api/") && !trimmed.startsWith("//")) {
    if (trimmed.split("/").some((segment) => segment === "..")) {
      return null;
    }
    try {
      const origin =
        typeof window !== "undefined" &&
        window.location?.origin &&
        window.location.origin !== "null"
          ? window.location.origin
          : "https://localhost";
      const parsed = new URL(trimmed, origin);
      if (
        parsed.origin !== origin ||
        !parsed.pathname.startsWith("/api/") ||
        parsed.pathname.includes("..")
      ) {
        return null;
      }
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return null;
    }
  }
  return null;
}

export function buildDownloadFilename(
  title: string,
  format: ArtifactFormat,
  resolvedMime?: string,
): string {
  const cleaned = title
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = cleaned || "artifact";
  const meta = FORMAT_DOWNLOAD_META[format];
  const normalizedMime = resolvedMime?.split(";")[0]?.trim().toLowerCase();
  const mimeExt = normalizedMime ? MIME_TO_SAFE_EXT[normalizedMime] : undefined;
  const defaultExt = mimeExt ?? meta.ext;
  const extMatch = /(\.[a-z0-9]{1,10})$/i.exec(base);
  if (extMatch?.[1]) {
    const existingExt = extMatch[1].toLowerCase();
    if (meta.allowedExts.includes(existingExt) || existingExt === mimeExt) {
      return base;
    }
    if (DANGEROUS_DOWNLOAD_EXTS.has(existingExt)) {
      const stem = base.slice(0, -extMatch[0].length).replace(/\.+$/, "");
      return `${stem || "artifact"}${defaultExt}`;
    }
  }
  return `${base}${defaultExt}`;
}

export type ResolvedDownloadAction =
  | { kind: "blob"; blob: Blob; filename: string; mime: string }
  | { kind: "url"; url: string }
  | { kind: "none" };

function inferBinaryOoxmlMime(
  snapshot: ArtifactSnapshot,
  format: ArtifactFormat,
): string | null {
  const stateMime =
    typeof snapshot.state?.mimeType === "string"
      ? snapshot.state.mimeType.trim().toLowerCase()
      : "";
  if (
    stateMime ===
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    stateMime ===
      "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  ) {
    return stateMime;
  }
  const lowerTitle = snapshot.title.trim().toLowerCase();
  if (format === "sheet" && lowerTitle.endsWith(".xlsx")) {
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  }
  if (format === "slides" && lowerTitle.endsWith(".pptx")) {
    return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  }
  return null;
}

function bytesToBlob(bytes: Uint8Array, mime: string): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type: mime });
}

export function resolveDownloadAction(
  snapshot: ArtifactSnapshot,
  format: ArtifactFormat,
): ResolvedDownloadAction {
  const stateDataUrl =
    typeof snapshot.state?.dataUrl === "string"
      ? snapshot.state.dataUrl.trim()
      : "";
  const rawSource = snapshot.sourceText.trim();
  const candidate = stateDataUrl || rawSource;
  const safeUrl = resolveSafePdfDownloadUrl(snapshot.state?.url);

  // 1. Safe binary base64 data URL (e.g. PDF, DOCX, XLSX, PPTX, images).
  const headerMatch = BASE64_DATA_URL_HEADER_RE.exec(candidate);
  if (headerMatch) {
    const mime = (headerMatch[1] ?? "").toLowerCase();
    if (SAFE_DOWNLOAD_BINARY_MIMES.has(mime)) {
      const bytes = extractBase64Bytes(candidate);
      if (bytes) {
        return {
          kind: "blob",
          blob: bytesToBlob(bytes, mime),
          filename: buildDownloadFilename(snapshot.title, format, mime),
          mime,
        };
      }
    }
  }

  // 2. Binary document/OOXML formats: decode raw base64 (without data: prefix) or open safe URL;
  //    never fall back to a corrupt plain-text blob.
  const binaryOoxmlMime = inferBinaryOoxmlMime(snapshot, format);
  const isStrictBinary =
    format === "pdf" || format === "docx" || binaryOoxmlMime !== null;
  if (isStrictBinary) {
    const binaryMime = binaryOoxmlMime ?? FORMAT_DOWNLOAD_META[format].mime;
    if (candidate && !/^data:/i.test(candidate)) {
      const bytes = extractBase64Bytes(candidate);
      if (bytes && bytes.byteLength > 0) {
        return {
          kind: "blob",
          blob: bytesToBlob(bytes, binaryMime),
          filename: buildDownloadFilename(snapshot.title, format, binaryMime),
          mime: binaryMime,
        };
      }
    }
    if (safeUrl) {
      return { kind: "url", url: safeUrl };
    }
    return { kind: "none" };
  }

  // 3. Text-based formats (Markdown, HTML, CSV/TSV/JSON sheet, Markdown slides, Source).
  const fallbackMime = FORMAT_DOWNLOAD_META[format].mime;
  return {
    kind: "blob",
    blob: new Blob([snapshot.sourceText], { type: fallbackMime }),
    filename: buildDownloadFilename(snapshot.title, format, fallbackMime),
    mime: fallbackMime,
  };
}

interface ErrorBoundaryProps {
  children: ReactNode;
  onViewSource: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

class ArtifactRendererErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
  };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage:
        error instanceof Error && error.message.trim()
          ? error.message
          : "This artifact could not be rendered in preview mode.",
    };
  }

  override componentDidCatch(_error: unknown, _info: ErrorInfo) {
    // Error state is rendered gracefully in the fallback UI below.
  }

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-background p-6 text-center"
        data-slot="artifact-renderer-error"
        role="alert"
      >
        <div className="flex size-10 items-center justify-center rounded-full border border-border/60 bg-foreground/[0.04] text-muted-foreground">
          <IconAlertTriangle className="size-5" stroke={1.75} />
        </div>
        <div className="max-w-sm space-y-1">
          <p className="font-medium text-foreground text-sm">
            Couldn&apos;t render preview
          </p>
          {this.state.errorMessage ? (
            <p className="break-words text-muted-foreground text-xs leading-relaxed">
              {this.state.errorMessage}
            </p>
          ) : null}
        </div>
        <button
          className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border border-border/70 bg-foreground/[0.05] px-3.5 py-1.5 font-medium text-foreground text-xs outline-none transition-colors hover:bg-foreground/[0.09] focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) max-md:min-h-11 motion-reduce:transition-none"
          onClick={this.props.onViewSource}
          type="button"
        >
          <IconCode className="size-3.5" stroke={1.85} />
          <span>View Source</span>
        </button>
      </div>
    );
  }
}

function ArtifactSourcePreview({ sourceText }: { sourceText: string }) {
  return (
    <div
      className="min-h-0 flex-1 overflow-auto bg-background p-4"
      data-slot="artifact-source-preview"
    >
      <pre className="whitespace-pre-wrap break-words font-mono text-foreground/90 text-xs leading-relaxed">
        {sourceText}
      </pre>
    </div>
  );
}

const TOOLBAR_ACTION_CLASS =
  "inline-flex h-7 cursor-pointer items-center justify-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) max-md:min-h-11 max-md:min-w-11 motion-reduce:transition-none";

const SEGMENT_BUTTON_BASE_CLASS =
  "inline-flex h-6 cursor-pointer items-center justify-center gap-1 rounded-full px-2.5 text-[12px] outline-none transition-colors focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) max-md:min-h-11 motion-reduce:transition-none";

/**
 * Unified multi-format renderer host for non-widget artifacts (`doc`, `sheet`,
 * HTML, Markdown, Spreadsheets, Slides, DOCX, PDF, and raw Source).
 */
export function ArtifactRendererHost({
  snapshot,
  reloadKey = 0,
}: ArtifactRendererProps) {
  const format = useMemo(() => detectArtifactFormat(snapshot), [snapshot]);
  const badgeLabel = formatBadgeLabel(format);

  const effectiveSnapshot = useMemo(() => {
    if (format !== "html" && format !== "markdown" && format !== "source") {
      return snapshot;
    }
    const rawCandidate =
      snapshot.sourceText.trim() ||
      (typeof snapshot.state?.dataUrl === "string"
        ? snapshot.state.dataUrl.trim()
        : "");
    const decoded = rawCandidate ? decodeTextDataUrl(rawCandidate) : null;
    if (decoded === null) {
      return snapshot;
    }
    return {
      ...snapshot,
      sourceText: decoded,
    };
  }, [format, snapshot]);

  const [viewModeState, setViewModeState] = useState<{
    artifactId: string;
    mode: ArtifactViewMode;
  }>(() => ({
    artifactId: snapshot.id,
    mode: "preview",
  }));

  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const rawViewMode: ArtifactViewMode =
    viewModeState.artifactId === snapshot.id ? viewModeState.mode : "preview";
  const viewMode: ArtifactViewMode =
    format === "source" ? "source" : rawViewMode;

  const setViewMode = useCallback(
    (mode: ArtifactViewMode) => {
      setViewModeState({ artifactId: snapshot.id, mode });
    },
    [snapshot.id],
  );

  const handleCopySource = useCallback(async () => {
    try {
      await navigator.clipboard?.writeText(effectiveSnapshot.sourceText);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // Clipboard API unavailable in this context.
    }
  }, [effectiveSnapshot.sourceText]);

  const handleDownload = useCallback(() => {
    const action = resolveDownloadAction(effectiveSnapshot, format);
    if (action.kind === "url") {
      window.open(action.url, "_blank", "noopener,noreferrer");
      return;
    }
    if (action.kind !== "blob") {
      return;
    }
    if (
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      return;
    }
    const objectUrl = URL.createObjectURL(action.blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = action.filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 1000);
  }, [effectiveSnapshot, format]);

  const renderPreview = () => {
    switch (format) {
      case "markdown":
        return <MarkdownRenderer snapshot={effectiveSnapshot} />;
      case "html":
        return (
          <HtmlSandboxRenderer
            reloadKey={reloadKey}
            snapshot={effectiveSnapshot}
          />
        );
      case "sheet":
        return <SheetRenderer snapshot={effectiveSnapshot} />;
      case "slides":
        return <SlidesRenderer snapshot={effectiveSnapshot} />;
      case "docx":
      case "pdf":
        return (
          <DocPdfRenderer reloadKey={reloadKey} snapshot={effectiveSnapshot} />
        );
      case "source":
        return (
          <ArtifactSourcePreview sourceText={effectiveSnapshot.sourceText} />
        );
    }
  };

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background"
      data-format={format}
      data-slot="artifact-renderer-host"
      data-view-mode={viewMode}
    >
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-background/80 px-3 py-1.5 backdrop-blur-md"
        data-slot="artifact-renderer-toolbar"
      >
        <span
          className="inline-flex shrink-0 items-center rounded-full border border-border/60 bg-foreground/[0.04] px-2.5 py-0.5 font-medium text-[11px] text-muted-foreground tracking-wide"
          data-slot="artifact-format-badge"
        >
          {badgeLabel}
        </span>

        <div className="flex min-w-0 items-center gap-1">
          {format !== "source" ? (
            <fieldset
              aria-label="View mode"
              className="m-0 inline-flex items-center rounded-full border border-border/60 bg-foreground/[0.04] p-0.5"
              data-slot="artifact-view-toggle"
            >
              <button
                aria-pressed={viewMode === "preview"}
                className={cn(
                  SEGMENT_BUTTON_BASE_CLASS,
                  viewMode === "preview"
                    ? "bg-foreground/[0.11] font-medium text-foreground"
                    : "font-normal text-muted-foreground hover:text-foreground",
                )}
                onClick={() => setViewMode("preview")}
                type="button"
              >
                <IconEye className="size-3.5 shrink-0" stroke={1.85} />
                <span>Preview</span>
              </button>
              <button
                aria-pressed={viewMode === "source"}
                className={cn(
                  SEGMENT_BUTTON_BASE_CLASS,
                  viewMode === "source"
                    ? "bg-foreground/[0.11] font-medium text-foreground"
                    : "font-normal text-muted-foreground hover:text-foreground",
                )}
                onClick={() => setViewMode("source")}
                type="button"
              >
                <IconCode className="size-3.5 shrink-0" stroke={1.85} />
                <span>Source</span>
              </button>
            </fieldset>
          ) : null}

          <button
            aria-label={copied ? "Copied source" : "Copy source"}
            className={TOOLBAR_ACTION_CLASS}
            onClick={() => void handleCopySource()}
            title={copied ? "Copied" : "Copy source"}
            type="button"
          >
            {copied ? (
              <>
                <IconCheck
                  className="size-3.5 shrink-0 text-foreground"
                  stroke={2}
                />
                <span className="hidden text-foreground sm:inline">Copied</span>
              </>
            ) : (
              <>
                <IconCopy className="size-3.5 shrink-0" stroke={1.85} />
                <span className="hidden sm:inline">Copy</span>
              </>
            )}
          </button>

          <button
            aria-label="Download artifact"
            className={TOOLBAR_ACTION_CLASS}
            onClick={handleDownload}
            title="Download"
            type="button"
          >
            <IconDownload className="size-3.5 shrink-0" stroke={1.85} />
            <span className="hidden sm:inline">Download</span>
          </button>
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {viewMode === "source" ? (
          <ArtifactSourcePreview sourceText={effectiveSnapshot.sourceText} />
        ) : (
          <ArtifactRendererErrorBoundary
            key={`${snapshot.id}:${snapshot.version}:${reloadKey}:${format}`}
            onViewSource={() => setViewMode("source")}
          >
            {renderPreview()}
          </ArtifactRendererErrorBoundary>
        )}
      </div>
    </div>
  );
}
