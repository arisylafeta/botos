import { cutAtCodeUnits } from "../../../server/src/channels/text";
import { appsPage } from "../../../server/src/edition";
import type {
  ListedTool,
  McpCallResult,
} from "../../../server/src/plugins/connector-types";
import { MAX_RESULT_CHARS } from "../../../server/src/plugins/mcp";
import { fitJsonResult } from "../../../server/src/plugins/result-fit";
import {
  type ArcadeFailure,
  ArcadeFailureError,
  type AuthorizationRequirement,
  authorizationRequirementOf,
  classify,
  isAuthorizationRequired,
  record,
  requiredScopesOf,
  type ScopesRequirement,
  shapeOf,
  type VendorStatus,
  vendorStatusOf,
} from "./classify";

export {
  type ArcadeFailure,
  ArcadeFailureError,
  type AuthorizationRequirement,
  authorizationRequirementOf,
  classify,
  isAuthorizationRequired,
  requiredScopesOf,
  type ScopesRequirement,
  shapeOf,
  type VendorStatus,
  vendorStatusOf,
};

export const listNeedsCredential = false;

const TOOLKIT_NAME = /^[A-Za-z0-9_-]+$/;
const PAGE_SIZE = 100;
const MAX_PAGES = 1000;

export function toolkitOf(url: string): string | null {
  const prefix = "arcade://";
  if (!url.startsWith(prefix)) return null;
  const name = url.slice(prefix.length).trim().replace(/\/+$/, "");
  return TOOLKIT_NAME.test(name) ? name : null;
}

export type ArcadeActions = {
  listTools(q: {
    toolkit: string;
    limit: number;
    offset: number;
  }): Promise<{ items: unknown[]; total_count?: number }>;
  execute(r: {
    tool_name: string;
    input: Record<string, unknown>;
    user_id: string;
  }): Promise<{
    success?: boolean;
    output?: {
      value?: unknown;
      error?: { message?: string };
      authorization?: unknown;
    };
  }>;
};

let installed: ArcadeActions | null = null;

export function useArcadeClient(client: ArcadeActions | null): void {
  installed = client;
}

export type ArcadeListedTool = ListedTool & { scopes: string[] };

function scopesFieldOf(
  field: Extract<ScopesRequirement, { kind: "unreadable" }>["field"],
): string {
  return field === "requirements"
    ? "requirements"
    : field === "authorization"
      ? "authorization requirement"
      : `authorization ${field}`;
}

function scopesOf(tool: Record<string, unknown>, toolkit: string): string[] {
  const read = requiredScopesOf(tool);
  if (read.kind === "read") return read.scopes;
  throw new Error(
    `Arcade listed one of ${toolkit}'s actions with ${read.shape} where its ${scopesFieldOf(read.field)} belongs, and that is what says which permissions it needs. A shape this deployment cannot read is not "no permissions", so nothing was refreshed and the actions already recorded for this app are kept.`,
  );
}

function inputSchemaOf(input: unknown): Record<string, unknown> {
  const parameters = record(input)?.parameters;
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const raw of Array.isArray(parameters) ? parameters : []) {
    const parameter = record(raw);
    if (!parameter || typeof parameter.name !== "string") continue;
    const valType = record(parameter.value_schema)?.val_type;
    properties[parameter.name] = {
      type: valType === "json" ? "object" : (valType ?? "string"),
      description:
        typeof parameter.description === "string" ? parameter.description : "",
    };
    if (parameter.required === true) required.push(parameter.name);
  }
  return { type: "object", properties, required };
}

function offerableName(qualifiedName: string, toolkit: string): string | null {
  const prefix = `${toolkit}.`;
  const bare = qualifiedName.toLowerCase().startsWith(prefix.toLowerCase())
    ? qualifiedName.slice(prefix.length)
    : qualifiedName;
  return bare.trim().length === 0 ? null : bare;
}

export async function listTools(connection: {
  url: string;
}): Promise<ArcadeListedTool[]> {
  const toolkit = toolkitOf(connection.url);
  if (!toolkit) {
    throw new Error(
      `${connection.url} does not name an Arcade toolkit, so nothing was asked what it offers. The url has to be arcade:// followed by a toolkit name; correct it on the ${appsPage()} page.`,
    );
  }
  if (!installed) {
    throw new Error(
      `Arcade is not configured for this deployment, so nothing could be asked what ${toolkit} offers. The actions already recorded for this app are kept rather than cleared.`,
    );
  }
  const raw: unknown[] = [];
  let total: number | undefined;
  let exhausted = true;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    let answer: { items: unknown[]; total_count?: number };
    try {
      answer = await installed.listTools({
        toolkit,
        limit: PAGE_SIZE,
        offset: raw.length,
      });
    } catch (error) {
      throw new Error(
        `Arcade's action list for ${toolkit} could not be read, so nothing was refreshed and the actions already recorded for this app are kept.`,
        { cause: error },
      );
    }
    const items = (answer as { items?: unknown } | null)?.items;
    if (!Array.isArray(items)) {
      throw new Error(
        `Arcade did not answer with an action list for ${toolkit}. Nothing was refreshed and the actions already recorded for this app are kept.`,
      );
    }
    raw.push(...items);
    if (typeof answer.total_count === "number") {
      total =
        total === undefined
          ? answer.total_count
          : Math.max(total, answer.total_count);
    }
    if (items.length < PAGE_SIZE) {
      exhausted = false;
      break;
    }
  }
  if (exhausted) {
    throw new Error(
      `Arcade's listing for ${toolkit} never ended after ${MAX_PAGES} pages, so it is not trusted to be a list of this app's actions. Nothing was refreshed and the actions already recorded for this app are kept.`,
    );
  }
  if (total !== undefined && raw.length < total) {
    throw new Error(
      `Arcade listed ${raw.length} of ${total} actions for ${toolkit}, so the listing is incomplete. Nothing was refreshed and the actions already recorded for this app are kept.`,
    );
  }
  return raw.flatMap((item) => {
    const tool = record(item);
    if (!tool || typeof tool.qualified_name !== "string") return [];
    const offerable = offerableName(tool.qualified_name, toolkit);
    if (offerable === null) return [];
    return [
      {
        name: offerable,
        vendorName: tool.qualified_name,
        description:
          typeof tool.description === "string" ? tool.description : "",
        inputSchema: inputSchemaOf(tool.input),
        ...classify(tool.metadata),
        scopes: scopesOf(tool, toolkit),
      },
    ];
  });
}

function arcadeFailure(thrown: unknown): ArcadeFailure | null {
  if (thrown instanceof ArcadeFailureError) return thrown.failure;
  const raw = record(thrown);
  if (!raw || typeof raw.name !== "string") return null;
  return {
    status: typeof raw.status === "number" ? raw.status : undefined,
    name: raw.name,
    message: typeof raw.message === "string" ? raw.message : undefined,
  };
}

function cap(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_RESULT_CHARS) return { text, truncated: false };
  return {
    text: `${cutAtCodeUnits(text, MAX_RESULT_CHARS)}\n\n[truncated]`,
    truncated: true,
  };
}

const failureResult = (text: string): McpCallResult => ({
  ...cap(text),
  isError: true,
});

const notAllowedResult = (toolName: string): McpCallResult => ({
  ...failureResult(`Arcade does not allow ${toolName} on this account.`),
  actionNotAllowed: true,
});

export async function callTool(
  connection: { url: string; actorId?: string },
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  if (!installed) {
    return failureResult(
      `Arcade is not configured for this deployment, so ${toolName} was not run.`,
    );
  }
  if (!connection.actorId) {
    return failureResult(
      `${toolName} was not run: no account was named to run it as.`,
    );
  }
  try {
    const answer = await installed.execute({
      tool_name: toolName,
      input: args,
      user_id: connection.actorId,
    });
    if (answer.output?.authorization) return notAllowedResult(toolName);
    if (answer.success === false || answer.output?.error) {
      return failureResult(`Arcade could not run ${toolName}.`);
    }
    const value = JSON.stringify(answer.output?.value ?? null, null, 2);
    if (value === undefined) {
      return failureResult(
        `${toolName} ran, but its answer has no JSON form, so there is nothing to show.`,
      );
    }
    return {
      ...fitJsonResult(answer.output?.value ?? null, value, toolName),
      isError: false,
    };
  } catch (thrown) {
    const failure = arcadeFailure(thrown);
    if (failure && isAuthorizationRequired(failure)) {
      return notAllowedResult(toolName);
    }
    return failureResult(`Arcade could not run ${toolName}.`);
  }
}
