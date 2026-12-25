import {
  IconDeviceDesktop,
  IconDeviceMobile,
  IconRefresh,
} from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import type { ArtifactRendererProps } from "./types";

export const HTML_SANDBOX_CSP_CONTENT =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob: https:; font-src data: https:; connect-src 'none'; frame-ancestors 'none';";

export const HTML_SANDBOX_CSP_META = `<meta http-equiv="Content-Security-Policy" content="${HTML_SANDBOX_CSP_CONTENT}" />`;

type ViewportMode = "desktop" | "mobile";

const HEAD_OPEN_RE = /<head\b[^>]*>/i;
const HTML_OPEN_RE = /<html\b[^>]*>/i;
const DOCTYPE_RE = /<!doctype\b[^>]*>/i;

/**
 * Injects the strict sandbox Content-Security-Policy `<meta>` tag at the start of `<head>`
 * (or creates a `<head>` if absent) so interactive HTML/CSS/JS runs safely while blocking
 * network exfiltration and parent-frame access.
 */
export function injectHtmlCsp(sourceHtml: string): string {
  if (HEAD_OPEN_RE.test(sourceHtml)) {
    return sourceHtml.replace(
      HEAD_OPEN_RE,
      (match) => `${match}\n${HTML_SANDBOX_CSP_META}`,
    );
  }
  if (HTML_OPEN_RE.test(sourceHtml)) {
    return sourceHtml.replace(
      HTML_OPEN_RE,
      (match) => `${match}\n<head>${HTML_SANDBOX_CSP_META}</head>`,
    );
  }
  if (DOCTYPE_RE.test(sourceHtml)) {
    return sourceHtml.replace(
      DOCTYPE_RE,
      (match) => `${match}\n<head>${HTML_SANDBOX_CSP_META}</head>`,
    );
  }
  return `<head>${HTML_SANDBOX_CSP_META}</head>\n${sourceHtml}`;
}

const VIEWPORT_SEGMENT_CLASS =
  "inline-flex min-h-11 sm:min-h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 sm:px-2.5 text-xs font-medium outline-none transition-colors motion-reduce:transition-none focus-visible:ring-[2px] focus-visible:ring-(--focus-ring)";

const RELOAD_BUTTON_CLASS =
  "inline-flex min-h-11 sm:min-h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 sm:px-2.5 text-xs font-medium text-muted-foreground outline-none transition-colors motion-reduce:transition-none hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-[2px] focus-visible:ring-(--focus-ring)";

/**
 * Interactive sandboxed HTML / CSS / JS renderer for Artifact Pane previews.
 *
 * Security invariants:
 * - Strictly `sandbox="allow-scripts"` (NEVER `allow-same-origin`, NEVER `allow-top-navigation`).
 * - Always injects a strict CSP `<meta>` tag (`connect-src 'none'`, `frame-ancestors 'none'`).
 * - Always sets `referrerPolicy="no-referrer"`.
 */
export function HtmlSandboxRenderer({
  snapshot,
  reloadKey = 0,
}: ArtifactRendererProps) {
  const [viewportState, setViewportState] = useState<{
    artifactId: string;
    mode: ViewportMode;
  }>({
    artifactId: snapshot.id,
    mode: "desktop",
  });
  const [reloadState, setReloadState] = useState<{
    artifactId: string;
    count: number;
  }>({
    artifactId: snapshot.id,
    count: 0,
  });

  const viewport: ViewportMode =
    viewportState.artifactId === snapshot.id ? viewportState.mode : "desktop";
  const localReloadKey =
    reloadState.artifactId === snapshot.id ? reloadState.count : 0;
  const effectiveReloadKey = reloadKey + localReloadKey;

  const trimmedSource = snapshot.sourceText.trim();
  const srcDoc = useMemo(
    () => (trimmedSource ? injectHtmlCsp(snapshot.sourceText) : ""),
    [snapshot.sourceText, trimmedSource],
  );

  if (!trimmedSource) {
    return (
      <div
        className="flex min-h-[360px] flex-1 flex-col items-center justify-center gap-1.5 bg-background p-6 text-center"
        data-slot="html-sandbox-empty"
      >
        <p className="font-medium text-foreground text-sm">
          No HTML content yet
        </p>
        <p className="max-w-xs text-muted-foreground text-xs">
          This artifact does not have any HTML markup to preview.
        </p>
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background"
      data-slot="html-sandbox-renderer"
      data-viewport={viewport}
    >
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-muted/30 px-3 py-1.5"
        data-slot="html-sandbox-toolbar"
      >
        <fieldset
          aria-label="Preview viewport"
          className="m-0 inline-flex items-center gap-0.5 rounded-full border border-border/60 bg-background/80 p-0.5"
        >
          <button
            aria-pressed={viewport === "desktop"}
            className={cn(
              VIEWPORT_SEGMENT_CLASS,
              viewport === "desktop"
                ? "bg-foreground/[0.11] text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
            data-slot="html-viewport-desktop"
            onClick={() =>
              setViewportState({ artifactId: snapshot.id, mode: "desktop" })
            }
            type="button"
          >
            <IconDeviceDesktop
              aria-hidden="true"
              className="size-3.5"
              stroke={1.75}
            />
            <span>Desktop</span>
          </button>
          <button
            aria-pressed={viewport === "mobile"}
            className={cn(
              VIEWPORT_SEGMENT_CLASS,
              viewport === "mobile"
                ? "bg-foreground/[0.11] text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
            data-slot="html-viewport-mobile"
            onClick={() =>
              setViewportState({ artifactId: snapshot.id, mode: "mobile" })
            }
            type="button"
          >
            <IconDeviceMobile
              aria-hidden="true"
              className="size-3.5"
              stroke={1.75}
            />
            <span>Mobile</span>
          </button>
        </fieldset>

        <button
          aria-label="Reload HTML preview"
          className={RELOAD_BUTTON_CLASS}
          data-slot="html-sandbox-reload"
          onClick={() =>
            setReloadState((prev) => ({
              artifactId: snapshot.id,
              count: prev.artifactId === snapshot.id ? prev.count + 1 : 1,
            }))
          }
          type="button"
        >
          <IconRefresh aria-hidden="true" className="size-3.5" stroke={1.75} />
          <span>Reload</span>
        </button>
      </div>

      <div
        className={cn(
          "flex min-h-0 flex-1 overflow-auto",
          viewport === "mobile"
            ? "justify-center bg-muted/25 p-3"
            : "bg-background",
        )}
        data-slot="html-sandbox-stage"
      >
        <div
          className={cn(
            "flex min-h-[360px] flex-1 flex-col",
            viewport === "mobile"
              ? "w-full max-w-[390px] overflow-hidden rounded-[14px] border border-border/70 bg-background shadow-sm"
              : "w-full",
          )}
          data-slot="html-sandbox-frame-container"
        >
          <iframe
            className="block min-h-[360px] w-full flex-1 border-0 bg-background"
            data-reload-key={effectiveReloadKey}
            data-slot="html-sandbox-iframe"
            key={`${snapshot.id}:${snapshot.version}:${effectiveReloadKey}`}
            referrerPolicy="no-referrer"
            sandbox="allow-scripts"
            srcDoc={srcDoc}
            title={snapshot.title || "HTML preview"}
          />
        </div>
      </div>
    </div>
  );
}
