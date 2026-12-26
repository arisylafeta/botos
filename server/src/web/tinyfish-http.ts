export const TINYFISH_SEARCH_URL = "https://api.search.tinyfish.ai";
export const TINYFISH_FETCH_URL = "https://api.fetch.tinyfish.ai";

export const WEB_SEARCH_TIMEOUT_MS = 15_000;
export const WEB_FETCH_TIMEOUT_MS = 20_000;

export const WEB_SEARCH_MAX_BYTES = 16 * 1024;
export const WEB_FETCH_MAX_BYTES = 24 * 1024;

export const MAX_FETCH_URLS = 5;

export const VALID_DOMAIN_TYPES = new Set(["news", "research_paper"]);
const TRUNCATION_SUFFIX = "\n…[truncated]";

export function sanitizeTinyFishError(error: unknown, apiKey: string): string {
  let raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Unexpected error";

  if (apiKey.length > 0) {
    raw = raw.split(apiKey).join("[REDACTED]");
  }

  raw = raw
    .replace(/X-API-Key\s*[:=]\s*\S+/gi, "X-API-Key: [REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\s+/g, " ")
    .trim();

  if (!raw) return "Unexpected error";
  return raw.length > 300 ? `${raw.slice(0, 299)}…` : raw;
}

export function boundUtf8Output(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return text;

  const suffixBytes = Buffer.byteLength(TRUNCATION_SUFFIX, "utf8");
  const budget = Math.max(0, maxBytes - suffixBytes);
  let sliced = buf.subarray(0, budget).toString("utf8");
  while (sliced.endsWith("\uFFFD")) {
    sliced = sliced.slice(0, -1);
  }
  return `${sliced}${TRUNCATION_SUFFIX}`;
}

export function createTimeoutSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new Error("Aborted"));
  };

  if (parentSignal?.aborted) {
    onParentAbort();
  } else if (parentSignal) {
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }

  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  timer.unref?.();

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}

export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}
