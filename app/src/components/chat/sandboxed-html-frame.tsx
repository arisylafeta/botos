import { useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";

const MIN_HEIGHT = 80;
const MAX_HEIGHT = 2400;
const HEIGHT_MESSAGE_TYPE = "botos:sandboxed-frame-height";

function escapeInlineScript(value: string): string {
  return value.replaceAll("</", "<\\/");
}

function escapeInlineStyle(value: string): string {
  return value.replace(/<\/style/gi, "<\\/style");
}

const SANDBOX_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

function buildSrcDoc(options: {
  frameId: string;
  html: string;
  css: string;
  jsFunctions: string;
  args: Record<string, unknown>;
}): string {
  const serializedArgs = escapeInlineScript(JSON.stringify(options.args));
  const safeJs = escapeInlineScript(options.jsFunctions);
  const safeCss = escapeInlineStyle(options.css);
  const safeFrameId = escapeInlineScript(JSON.stringify(options.frameId));
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}" />`,
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    "<style>",
    "*, *::before, *::after { box-sizing: border-box; }",
    "html, body { margin: 0; padding: 0; background: transparent; color: #111827; font-family: system-ui, -apple-system, sans-serif; }",
    safeCss,
    "</style>",
    "</head>",
    "<body>",
    options.html,
    "<script>",
    `window.__args = ${serializedArgs};`,
    safeJs,
    "(function () {",
    `  var id = ${safeFrameId};`,
    "  function report() {",
    "    var h = Math.max(document.documentElement.scrollHeight || 0, document.body.scrollHeight || 0);",
    `    try { parent.postMessage({ type: "${HEIGHT_MESSAGE_TYPE}", frameId: id, height: h }, "*"); } catch (_) {}`,
    "  }",
    "  report();",
    "  window.addEventListener('load', report);",
    "  if (typeof ResizeObserver !== 'undefined') {",
    "    try { new ResizeObserver(report).observe(document.documentElement); } catch (_) {}",
    "  }",
    "})();",
    "</script>",
    "</body>",
    "</html>",
  ].join("\n");
}

export type SandboxedHtmlFrameProps = {
  html: string;
  css?: string;
  jsFunctions?: string;
  args?: Record<string, unknown>;
  title?: string;
  className?: string;
};

/**
 * Isolated `<iframe sandbox="allow-scripts" srcDoc={...} />` renderer for
 * `generateSandboxedUi` and Playground components. Replaces CopilotKit's
 * `OpenGenerativeUIActivityRenderer` with safe `window.__args` injection and
 * origin/source-verified `postMessage` auto-height resizing.
 */
export function SandboxedHtmlFrame({
  html,
  css = "",
  jsFunctions = "",
  args = {},
  title = "Sandboxed component",
  className,
}: SandboxedHtmlFrameProps) {
  const frameId = useId();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState(140);

  const srcDoc = useMemo(
    () => buildSrcDoc({ frameId, html, css, jsFunctions, args }),
    [frameId, html, css, jsFunctions, args],
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as {
        type?: unknown;
        frameId?: unknown;
        height?: unknown;
      } | null;
      if (
        !data ||
        data.type !== HEIGHT_MESSAGE_TYPE ||
        data.frameId !== frameId ||
        typeof data.height !== "number" ||
        !Number.isFinite(data.height)
      ) {
        return;
      }
      const clamped = Math.min(
        MAX_HEIGHT,
        Math.max(MIN_HEIGHT, Math.ceil(data.height)),
      );
      setHeight(clamped);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frameId]);

  return (
    <iframe
      className={cn("block w-full border-0 bg-white", className)}
      ref={iframeRef}
      referrerPolicy="no-referrer"
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      style={{ height: `${height}px` }}
      title={title}
    />
  );
}
