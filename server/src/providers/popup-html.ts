/**
 * XSS-hardened OAuth popup completion HTML renderer.
 * Notifies opener via same-origin `postMessage`, broadcasts on `BroadcastChannel`,
 * attempts `window.close()` unconditionally before falling back to safe redirect.
 */

export interface PopupCompleteResult {
  readonly ok: boolean;
  readonly label: string;
  readonly origin: string;
  readonly provider?: string;
  readonly messageType?: string;
  readonly broadcastChannel?: string;
  readonly email?: string;
  readonly error?: string;
  readonly fallbackUrl?: string;
}

/** Escapes HTML special characters so untrusted strings cannot inject markup or attributes. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Serializes JSON safely for embedding inside an HTML `<script>` block. */
export function safeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function sanitizePostMessageOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "*") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function sanitizeFallbackUrl(raw: string | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed) return "/settings/models";
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    // Fall through to safe default.
  }
  return "/settings/models";
}

export function renderPopupCompleteHtml(result: PopupCompleteResult): string {
  const safeOrigin = sanitizePostMessageOrigin(result.origin);
  const safeFallback = sanitizeFallbackUrl(result.fallbackUrl);
  const payload = safeInlineJson({
    type: result.messageType ?? "supabots:provider-oauth-complete",
    ...(result.provider ? { provider: result.provider } : {}),
    status: result.ok ? "connected" : "failed",
    label: result.label,
    ...(result.email ? { email: result.email } : {}),
    ...(result.error ? { error: result.error } : {}),
  });
  const channelName = result.broadcastChannel
    ? safeInlineJson(result.broadcastChannel)
    : null;
  const targetOriginExpr = safeOrigin
    ? safeInlineJson(safeOrigin)
    : "window.location.origin";
  const fallbackUrlJson = safeInlineJson(safeFallback);
  const title = result.ok
    ? `Connected — ${escapeHtml(result.label)}`
    : `Connection incomplete — ${escapeHtml(result.label)}`;
  const message = result.ok
    ? result.email
      ? `Connected ${escapeHtml(result.label)} as ${escapeHtml(result.email)}. You can close this window.`
      : `Connected ${escapeHtml(result.label)}. You can close this window.`
    : escapeHtml(
        result.error ??
          "Connection wasn't completed. You can close this window and try again.",
      );
  const broadcastBlock = channelName
    ? `try { if (typeof BroadcastChannel !== "undefined") { var ch = new BroadcastChannel(${channelName}); ch.postMessage(payload); ch.close(); } } catch (_e) {}`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>${title}</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 14px; color: CanvasText; background: Canvas; padding: 24px; text-align: center; }
    p { margin: 0; opacity: 0.85; max-width: 360px; line-height: 1.5; }
  </style>
</head>
<body>
  <p>${message}</p>
  <script>
    (function () {
      var payload = ${payload};
      try { if (window.opener && !window.opener.closed) { window.opener.postMessage(payload, ${targetOriginExpr}); } } catch (_e) {}
      ${broadcastBlock}
      try { window.close(); } catch (_e) {}
      window.setTimeout(function () { if (!window.closed) { window.location.replace(${fallbackUrlJson}); } }, 250);
    })();
  </script>
</body>
</html>`;
}
