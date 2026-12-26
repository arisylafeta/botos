import { type GrantedTool, parametersFor } from "@openbot/toolkit/granted-tool";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { brandOrgScope } from "@openbot/toolkit/tool";
import webFetchManifest from "../tools/web/web_fetch.tool";
import webSearchManifest from "../tools/web/web_search.tool";
import {
  MAX_FETCH_URLS,
  TINYFISH_FETCH_URL,
  TINYFISH_SEARCH_URL,
  VALID_DOMAIN_TYPES,
  WEB_FETCH_MAX_BYTES,
  WEB_FETCH_TIMEOUT_MS,
  WEB_SEARCH_MAX_BYTES,
  WEB_SEARCH_TIMEOUT_MS,
} from "./tinyfish-http";

export {
  MAX_FETCH_URLS,
  TINYFISH_FETCH_URL,
  TINYFISH_SEARCH_URL,
  WEB_FETCH_MAX_BYTES,
  WEB_FETCH_TIMEOUT_MS,
  WEB_SEARCH_MAX_BYTES,
  WEB_SEARCH_TIMEOUT_MS,
};

const SYSTEM_SCOPE = brandOrgScope({
  orgId: "default",
  actorId: "system",
  role: "user",
});

export const createTinyFishTools = (
  apiKey: string,
  fetchImpl?: typeof fetch,
): HeadlessTool[] => {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new Error("TinyFish API key must be a non-empty string.");
  }
  const safeFetch = fetchImpl ?? fetch;
  const deps = { apiKey: trimmedKey, fetchImpl: safeFetch };

  const webSearchTool: HeadlessTool = {
    concurrent: true,
    definition: {
      name: "web_search",
      description: webSearchManifest.description,
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", description: "The search query string." },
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
      const result = await webSearchManifest.execute(
        {
          query,
          ...(typeof raw.purpose === "string" ? { purpose: raw.purpose } : {}),
          ...(typeof raw.domain_type === "string" &&
          VALID_DOMAIN_TYPES.has(raw.domain_type)
            ? { domain_type: raw.domain_type as "news" | "research_paper" }
            : {}),
          ...(typeof raw.recency_minutes === "number"
            ? { recency_minutes: raw.recency_minutes }
            : {}),
          ...(typeof raw.language === "string"
            ? { language: raw.language }
            : {}),
          ...(typeof raw.location === "string"
            ? { location: raw.location }
            : {}),
        },
        { scope: SYSTEM_SCOPE, signal: context.signal, deps, safeFetch },
      );
      return result.content;
    },
  };

  const webFetchTool: HeadlessTool = {
    concurrent: true,
    definition: {
      name: "web_fetch",
      description: webFetchManifest.description,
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
      const urls = raw.urls.filter(
        (item): item is string => typeof item === "string",
      );
      const result = await webFetchManifest.execute(
        { urls },
        { scope: SYSTEM_SCOPE, signal: context.signal, deps, safeFetch },
      );
      return result.content;
    },
  };

  return [webSearchTool, webFetchTool];
};

export const createTinyFishGrantedTools = (
  apiKey: string,
  fetchImpl?: typeof fetch,
): GrantedTool[] =>
  createTinyFishTools(apiKey, fetchImpl).map((tool) => ({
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
