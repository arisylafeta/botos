import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { cutAtCodeUnits } from "../channels/text";
import type { ListedTool, McpCallResult, McpTool } from "./connector-types";
import {
  assertNoToolDrift,
  MAX_DISCOVERY_CONCURRENCY,
  McpToolDriftError,
  mapWithConcurrency,
} from "./mcp-integrity";
import { transientFailure } from "./transient";

export type { ListedTool, McpCallResult, McpTool };

const LIST_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 60_000;
const LINK_FIELD_CHARS = 400;

/** Maximum character budget returned to a model from one tool invocation. */
export const MAX_RESULT_CHARS = 20_000;

/** Remote MCP servers require a credential to discover tools. */
export const listNeedsCredential = true;

export class McpServerError extends Error {
  constructor(
    message: string,
    readonly transient = false,
  ) {
    super(message);
    this.name = "McpServerError";
  }
}

type Connection = {
  url: string;
  token?: string;
  tokenHeader?: string;
  expectedFingerprint?: string;
};

function resourceLinkText(item: {
  uri?: unknown;
  name?: unknown;
  title?: unknown;
  description?: unknown;
}): string | null {
  const field = (value: unknown) =>
    typeof value === "string" && value.trim() !== "" ? value : null;
  const bounded = (value: string) =>
    value.length > LINK_FIELD_CHARS
      ? `${cutAtCodeUnits(value, LINK_FIELD_CHARS)}…`
      : value;
  const lines: string[] = [];
  const uri = field(item.uri);
  if (uri !== null) lines.push(`uri: ${uri}`);
  const title = field(item.title);
  const name = field(item.name);
  if (title !== null) lines.push(`title: ${bounded(title)}`);
  else if (name !== null) lines.push(`name: ${bounded(name)}`);
  const description = field(item.description);
  if (description !== null) lines.push(`description: ${bounded(description)}`);
  return lines.length > 0 ? lines.join("\n") : null;
}

export function resultText(
  content: unknown,
  structuredContent?: unknown,
): { text: string; truncated: boolean } {
  const parts = Array.isArray(content) ? content : [];
  let joined = parts
    .map((part) => {
      if (!part || typeof part !== "object") return "[unknown]";
      const item = part as {
        type?: string;
        text?: string;
        uri?: unknown;
        name?: unknown;
        title?: unknown;
        description?: unknown;
        resource?: { text?: unknown } | null;
      };
      if (item.type === "text" && typeof item.text === "string") {
        return item.text;
      }
      if (item.type === "resource" && typeof item.resource?.text === "string") {
        return item.resource.text;
      }
      if (item.type === "resource_link") {
        const shown = resourceLinkText(item);
        if (shown !== null) return shown;
      }
      return `[${item.type ?? "unknown"}]`;
    })
    .join("\n");

  if (joined.trim() === "") {
    const structured =
      structuredContent !== null &&
      structuredContent !== undefined &&
      typeof structuredContent === "object"
        ? JSON.stringify(structuredContent)
        : "";
    if (structured === "") {
      return {
        text: "The tool returned no content. Nothing was found, so there is nothing here to answer from.",
        truncated: false,
      };
    }
    joined = structured;
  }

  if (joined.length <= MAX_RESULT_CHARS) {
    return { text: joined, truncated: false };
  }
  return {
    text: `${cutAtCodeUnits(joined, MAX_RESULT_CHARS)}\n\n[truncated: the tool returned ${joined.length} characters]`,
    truncated: true,
  };
}

const trimmed = (value: string) =>
  value.length > 400 ? `${cutAtCodeUnits(value, 400)}…` : value;

function reasonFrom(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  const body = message.slice(message.indexOf("{"));
  if (!body.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const asRecord = (value: unknown) =>
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const restMessage = asRecord(asRecord(parsed).error).message;
  if (typeof restMessage === "string" && restMessage) {
    return trimmed(restMessage);
  }
  const result = asRecord(asRecord(parsed).result);
  if (result.isError === true && Array.isArray(result.content)) {
    const text = result.content
      .map((part) => asRecord(part).text)
      .find((value): value is string => typeof value === "string" && !!value);
    if (text) return trimmed(text);
  }
  return null;
}

function vendorFailure(error: unknown): string {
  const status =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  if (status === 401) {
    return "The app turned down this account (401). Reconnect the account and try again. If it keeps happening, the account may not have access to this app.";
  }
  if (status === 403) {
    const detail = reasonFrom(error);
    return detail
      ? `The app refused the request (403). It said: ${detail}`
      : "The app refused the request (403). The account may not have access, or the API may not be turned on for this project.";
  }
  if (typeof status === "number") return `The vendor answered ${status}.`;
  return error instanceof Error ? error.message : String(error);
}

export function authorizationHeader(token: string): string {
  const value = token.trim();
  return /^(basic|bearer)\s+\S/i.test(value) ? value : `Bearer ${value}`;
}

/**
 * Ephemeral per-call MCP client: never pooled across Bots or requests, always closed in `finally`.
 */
async function withClient<T>(
  connection: Connection,
  use: (client: Client) => Promise<T>,
): Promise<T> {
  const transport = new StreamableHTTPClientTransport(new URL(connection.url), {
    requestInit: connection.token
      ? {
          headers: connection.tokenHeader
            ? { [connection.tokenHeader]: connection.token.trim() }
            : { Authorization: authorizationHeader(connection.token) },
        }
      : undefined,
  });
  const client = new Client({ name: "openbot", version: "1.0.0" });
  try {
    await client.connect(transport);
    return await use(client);
  } catch (error) {
    if (error instanceof McpToolDriftError) throw error;
    throw new McpServerError(vendorFailure(error), transientFailure(error));
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * Narrow-only remote annotations: `destructiveHint: true` narrows a tool to
 * destructive write, while remote `readOnlyHint: true` NEVER widens an untrusted
 * server's tool to read-only (neither `effect` nor `declaredRead` is widened).
 */
function declaredEffect(annotations: ToolAnnotations | undefined) {
  if (annotations?.destructiveHint !== true) return {};
  return { effect: "write", destructive: true } as const;
}

function mapListedTools(
  rawTools: readonly {
    name: string;
    description?: string;
    inputSchema?: unknown;
    annotations?: ToolAnnotations;
  }[],
): ListedTool[] {
  return rawTools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? "",
    inputSchema: (tool.inputSchema ?? {}) as Record<string, unknown>,
    ...declaredEffect(tool.annotations),
  }));
}

export async function listTools(connection: Connection): Promise<ListedTool[]> {
  return withClient(connection, async (client) => {
    const result = await client.listTools(undefined, {
      timeout: LIST_TIMEOUT_MS,
    });
    return mapListedTools(result.tools);
  });
}

/** Bounded parallel discovery across multiple remote MCP servers (`<= MAX_DISCOVERY_CONCURRENCY`). */
export async function discoverServerTools(
  connections: readonly Connection[],
  concurrency = MAX_DISCOVERY_CONCURRENCY,
): Promise<ListedTool[][]> {
  return mapWithConcurrency(connections, concurrency, (conn) =>
    listTools(conn),
  );
}

export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  return withClient(connection, async (client) => {
    if (connection.expectedFingerprint) {
      const liveListing = await client.listTools(undefined, {
        timeout: LIST_TIMEOUT_MS,
      });
      assertNoToolDrift(
        connection.url,
        new Map([[toolName, connection.expectedFingerprint]]),
        mapListedTools(liveListing.tools),
      );
    }
    const result = await client.callTool(
      { name: toolName, arguments: args },
      undefined,
      { timeout: CALL_TIMEOUT_MS },
    );
    const { text, truncated } = resultText(
      result.content,
      "structuredContent" in result ? result.structuredContent : undefined,
    );
    return { text, isError: result.isError === true, truncated };
  });
}
