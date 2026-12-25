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
import { SheetRenderer } from "./sheet-renderer";
import { SlidesRenderer } from "./slides-renderer";
import type {
  ArtifactFormat,
  ArtifactRendererProps,
  ArtifactViewMode,
} from "./types";

const SAFE_BASE64_DATA_URL_RE =
  /^data:((?:application|text|image)\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i;

const FORMAT_DOWNLOAD_META: Record<
  ArtifactFormat,
  { ext: string; mime: string }
> = {
  markdown: { ext: ".md", mime: "text/markdown;charset=utf-8" },
  html: { ext: ".html", mime: "text/html;charset=utf-8" },
  sheet: { ext: ".csv", mime: "text/csv;charset=utf-8" },
  slides: { ext: ".md", mime: "text/markdown;charset=utf-8" },
  docx: {
    ext: ".docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  pdf: { ext: ".pdf", mime: "application/pdf" },
  source: { ext: ".txt", mime: "text/plain;charset=utf-8" },
};

function buildDownloadFilename(title: string, format: ArtifactFormat): string {
  const cleaned = title
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = cleaned || "artifact";
  const { ext } = FORMAT_DOWNLOAD_META[format];
  if (/\.[a-z0-9]{1,8}$/i.test(base)) {
    return base;
  }
  return `${base}${ext}`;
}

function buildDownloadBlob(
  snapshot: ArtifactSnapshot,
  format: ArtifactFormat,
): Blob {
  const stateDataUrl =
    typeof snapshot.state?.dataUrl === "string"
      ? snapshot.state.dataUrl.trim()
      : "";
  const candidate = stateDataUrl || snapshot.sourceText.trim();
  const dataUrlMatch = SAFE_BASE64_DATA_URL_RE.exec(candidate);
  if (dataUrlMatch) {
    const mime = dataUrlMatch[1] ?? FORMAT_DOWNLOAD_META[format].mime;
    const base64 = (dataUrlMatch[2] ?? "").replace(/\s+/g, "");
    try {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new Blob([bytes], { type: mime });
    } catch {
      // Fall through to plain text blob if base64 decoding fails.
    }
  }
  return new Blob([snapshot.sourceText], {
    type: FORMAT_DOWNLOAD_META[format].mime,
  });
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
      await navigator.clipboard?.writeText(snapshot.sourceText);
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
  }, [snapshot.sourceText]);

  const handleDownload = useCallback(() => {
    if (
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      return;
    }
    const blob = buildDownloadBlob(snapshot, format);
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = buildDownloadFilename(snapshot.title, format);
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 1000);
  }, [format, snapshot]);

  const renderPreview = () => {
    switch (format) {
      case "markdown":
        return <MarkdownRenderer snapshot={snapshot} />;
      case "html":
        return (
          <HtmlSandboxRenderer reloadKey={reloadKey} snapshot={snapshot} />
        );
      case "sheet":
        return <SheetRenderer snapshot={snapshot} />;
      case "slides":
        return <SlidesRenderer snapshot={snapshot} />;
      case "docx":
      case "pdf":
        return <DocPdfRenderer reloadKey={reloadKey} snapshot={snapshot} />;
      case "source":
        return <ArtifactSourcePreview sourceText={snapshot.sourceText} />;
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
          <ArtifactSourcePreview sourceText={snapshot.sourceText} />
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
