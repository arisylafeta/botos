import { type GrantedTool, parametersFor } from "@openbot/toolkit/granted-tool";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";

export const TINYFISH_SEARCH_URL = "https://api.search.tinyfish.ai";
export const TINYFISH_FETCH_URL = "https://api.fetch.tinyfish.ai";

export const WEB_SEARCH_TIMEOUT_MS = 15_000;
export const WEB_FETCH_TIMEOUT_MS = 20_000;

export const WEB_SEARCH_MAX_BYTES = 16 * 1024;
export const WEB_FETCH_MAX_BYTES = 24 * 1024;

export const MAX_FETCH_URLS = 5;

const VALID_DOMAIN_TYPES = new Set(["news", "research_paper"]);
const TRUNCATION_SUFFIX = "\n…[truncated]";

function sanitizeTinyFishError(error: unknown, apiKey: string): string {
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

function boundUtf8Output(text: string, maxBytes: number): string {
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

function createTimeoutSignal(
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

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function createTinyFishTools(
  apiKey: string,
  fetchImpl?: typeof fetch,
): HeadlessTool[] {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new Error("TinyFish API key must be a non-empty string.");
  }

  const fetchFn = fetchImpl ?? fetch;

  const webSearchTool: HeadlessTool = {
    concurrent: true,
    definition: {
      name: "web_search",
      description:
        "Search the live web using TinyFish. Returns relevant web results with titles, URLs, and snippets.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: {
            type: "string",
            description: "The search query string.",
          },
          purpose: {
            type: "string",
            description: "Optional context describing the goal of the search.",
          },
          domain_type: {
            type: "string",
            enum: ["news", "research_paper"],
            description: "Optional domain filter ('news' or 'research_paper').",
          },
          recency_minutes: {
            type: "number",
            description:
              "Optional recency window in minutes (for example 1440 for the last 24 hours).",
          },
          language: {
            type: "string",
            description: "Optional ISO language code (for example 'en').",
          },
          location: {
            type: "string",
            description:
              "Optional geographic location bias (for example 'US').",
          },
        },
      },
    },
    execute: async (args, context) => {
      if (context.signal.aborted) {
        throw new Error("web_search was aborted.");
      }
      if (!args || typeof args !== "object" || Array.isArray(args)) {
        return "Invalid arguments: expected an object with a non-empty 'query' string.";
      }

      const raw = args as Record<string, unknown>;
      const query = typeof raw.query === "string" ? raw.query.trim() : "";
      if (!query) {
        return "Invalid query: 'query' must be a non-empty string.";
      }

      const url = new URL(TINYFISH_SEARCH_URL);
      url.searchParams.set("query", query);

      if (typeof raw.purpose === "string" && raw.purpose.trim().length > 0) {
        url.searchParams.set("purpose", raw.purpose.trim());
      }
      if (
        typeof raw.domain_type === "string" &&
        VALID_DOMAIN_TYPES.has(raw.domain_type)
      ) {
        url.searchParams.set("domain_type", raw.domain_type);
      }
      if (
        typeof raw.recency_minutes === "number" &&
        Number.isFinite(raw.recency_minutes) &&
        raw.recency_minutes > 0
      ) {
        url.searchParams.set(
          "recency_minutes",
          String(Math.floor(raw.recency_minutes)),
        );
      }
      if (typeof raw.language === "string" && raw.language.trim().length > 0) {
        url.searchParams.set("language", raw.language.trim());
      }
      if (typeof raw.location === "string" && raw.location.trim().length > 0) {
        url.searchParams.set("location", raw.location.trim());
      }

      const { signal, cleanup } = createTimeoutSignal(
        context.signal,
        WEB_SEARCH_TIMEOUT_MS,
      );
      try {
        const response = await fetchFn(url.toString(), {
          method: "GET",
          headers: {
            "X-API-Key": trimmedKey,
            Accept: "application/json",
          },
          signal,
        });
        const body = await response.text();
        if (!response.ok) {
          const safeDetail = sanitizeTinyFishError(
            body || response.statusText,
            trimmedKey,
          );
          return `web_search failed (HTTP ${response.status}): ${safeDetail}`;
        }
        return boundUtf8Output(body, WEB_SEARCH_MAX_BYTES);
      } catch (error) {
        if (context.signal.aborted) {
          throw new Error("web_search was aborted.");
        }
        return `web_search error: ${sanitizeTinyFishError(error, trimmedKey)}`;
      } finally {
        cleanup();
      }
    },
  };

  const webFetchTool: HeadlessTool = {
    concurrent: true,
    definition: {
      name: "web_fetch",
      description:
        "Fetch and extract clean markdown content from 1 to 5 web page URLs using TinyFish.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["urls"],
        properties: {
          urls: {
            type: "array",
            minItems: 1,
            maxItems: MAX_FETCH_URLS,
            items: { type: "string" },
            description: `List of 1 to ${MAX_FETCH_URLS} http(s) URLs to fetch.`,
          },
        },
      },
    },
    execute: async (args, context) => {
      if (context.signal.aborted) {
        throw new Error("web_fetch was aborted.");
      }
      if (!args || typeof args !== "object" || Array.isArray(args)) {
        return "Invalid arguments: expected an object with a 'urls' array of 1 to 5 http(s) URLs.";
      }

      const raw = args as Record<string, unknown>;
      if (!Array.isArray(raw.urls)) {
        return "Invalid urls: expected an array of 1 to 5 http(s) URL strings.";
      }

      const urls = raw.urls
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);

      if (urls.length === 0 || urls.length > MAX_FETCH_URLS) {
        return `Invalid urls: provide between 1 and ${MAX_FETCH_URLS} URLs.`;
      }

      const invalidUrl = urls.find((item) => !isHttpUrl(item));
      if (invalidUrl) {
        return `Invalid URL: only http(s) URLs are supported (${sanitizeTinyFishError(invalidUrl, trimmedKey)}).`;
      }

      const { signal, cleanup } = createTimeoutSignal(
        context.signal,
        WEB_FETCH_TIMEOUT_MS,
      );
      try {
        const response = await fetchFn(TINYFISH_FETCH_URL, {
          method: "POST",
          headers: {
            "X-API-Key": trimmedKey,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            urls,
            format: "markdown",
            ttl: 0,
          }),
          signal,
        });
        const body = await response.text();
        if (!response.ok) {
          const safeDetail = sanitizeTinyFishError(
            body || response.statusText,
            trimmedKey,
          );
          return `web_fetch failed (HTTP ${response.status}): ${safeDetail}`;
        }
        return boundUtf8Output(body, WEB_FETCH_MAX_BYTES);
      } catch (error) {
        if (context.signal.aborted) {
          throw new Error("web_fetch was aborted.");
        }
        return `web_fetch error: ${sanitizeTinyFishError(error, trimmedKey)}`;
      } finally {
        cleanup();
      }
    },
  };

  return [webSearchTool, webFetchTool];
}

/**
 * Adapts TinyFish `HeadlessTool`s to `GrantedTool`s so every resolved Bot
 * (built-in Pi/AI-SDK chat, remote AG-UI/Mastra, routines, subagents, and voice)
 * receives `web_search` and `web_fetch` without duplicate tool names.
 */
export function createTinyFishGrantedTools(
  apiKey: string,
  fetchImpl?: typeof fetch,
): GrantedTool[] {
  return createTinyFishTools(apiKey, fetchImpl).map((tool) => ({
    name: tool.definition.name,
    description: tool.definition.description,
    parameters: parametersFor(
      (tool.definition.parameters ?? {}) as Record<string, unknown>,
    ),
    concurrent: true,
    reads: true,
    ref: `tinyfish/${tool.definition.name}`,
    execute: async (args, execution) => {
      const result = await tool.execute(args, {
        toolCallId: execution?.toolCallId ?? crypto.randomUUID(),
        signal: execution?.signal ?? new AbortController().signal,
      });
      return typeof result === "string" ? result : JSON.stringify(result);
    },
  }));
}
