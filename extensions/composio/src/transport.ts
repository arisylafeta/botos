import { cutAtCodeUnits } from "../../../server/src/channels/text";
import { appsPage, itsAppPage } from "../../../server/src/edition";
import {
  BrokerAccountGoneError,
  brokerSentence,
  type ListedTool,
  type McpCallResult,
  VERSION_ARG,
} from "../../../server/src/plugins/connector-types";
import { MAX_RESULT_CHARS } from "../../../server/src/plugins/mcp";
import { fitJsonResult } from "../../../server/src/plugins/result-fit";
import { type ActionShape, shapeOf } from "./shapes";
import {
  asksForArguments,
  effectOf,
  isSchemaMismatch,
  listingSentence,
  passableSentence,
  schemaNode,
  thrownSentence,
  unexplained,
  VENDOR_PLACEHOLDER,
  VENDOR_RESPONSE_DUMP,
  vendorSentence,
  withheldArguments,
  withoutOptionalFiles,
} from "./transport-schema";

export {
  asksForArguments,
  effectOf,
  unexplained,
  VENDOR_PLACEHOLDER,
  VENDOR_RESPONSE_DUMP,
  VERSION_ARG,
  vendorSentence,
  withheldArguments,
};

export const LISTING_LIMIT = 1000;
export const listNeedsCredential = false;

export type ComposioAction = {
  slug: string;
  description?: string;
  inputParameters?: Record<string, unknown>;
  tags?: string[];
  version?: string;
};

export type ComposioResult = {
  data: Record<string, unknown>;
  error: string | null;
  successful: boolean;
  logId?: string;
  sessionInfo?: unknown;
};

export type ComposioActions = {
  listActions(
    toolkit: string,
    page: { limit: number },
  ): Promise<ComposioAction[]>;
  execute(
    call: {
      toolkit: string;
      slug: string;
      userId: string;
      version: string;
      connectedAccountId?: string;
    },
    args: Record<string, unknown>,
  ): Promise<ComposioResult>;
};

let installed: ComposioActions | null = null;

export function useComposioClient(client: ComposioActions | null): void {
  installed = client;
}

const TOOLKIT_SLUG = /^[A-Za-z0-9_-]+$/;

export function toolkitOf(url: string): string | null {
  const prefix = "composio://";
  if (!url.startsWith(prefix)) return null;
  const slug = url.slice(prefix.length).trim().replace(/\/+$/, "");
  return TOOLKIT_SLUG.test(slug) ? slug : null;
}

export async function listTools(connection: {
  url: string;
}): Promise<ListedTool[]> {
  const toolkit = toolkitOf(connection.url);
  if (!toolkit) {
    throw new Error(
      `${connection.url} does not name a Composio app, so nothing was asked what it offers. A row reached through this transport is one whose provenance says composio, and its url has to be composio:// followed by an app slug; correct the url on the ${appsPage()} page.`,
    );
  }
  if (!installed) {
    throw new Error(
      `Composio is not configured for this deployment, so nothing could be asked what ${toolkit} offers. That is the expected answer until COMPOSIO_API_KEY is configured, and the actions already recorded for this app are kept rather than cleared.`,
    );
  }
  let actions: ComposioAction[];
  try {
    actions = await installed.listActions(toolkit, { limit: LISTING_LIMIT });
  } catch (error) {
    throw new Error(listingSentence(toolkit, error), { cause: error });
  }
  if (
    !Array.isArray(actions) ||
    actions.some((action) => schemaNode(action) === null)
  ) {
    throw new Error(
      `Composio did not answer with an action list for ${toolkit}: what came back was not a list of actions at all. Nothing was refreshed and the actions already recorded for this app are kept.`,
    );
  }
  const read = actions.map((action, position) => ({
    action,
    named:
      typeof action.slug === "string" && action.slug.trim() !== ""
        ? action.slug.trim()
        : `action ${position + 1} of the listing`,
    verdict: withoutOptionalFiles(action.inputParameters),
  }));
  const unreadableSchema = read.find((row) => typeof row.verdict === "string");
  if (unreadableSchema) {
    throw new Error(
      `Composio's action list for ${toolkit} carries an input schema for ${unreadableSchema.named} that this deployment could not read to the bottom: it ${unreadableSchema.verdict}. Whether an action stages a file is what decides whether this deployment can offer it at all: one that needs a file is dropped, and one that only accepts one is offered without it, because a model can only invent the staging key a file asks for. So a schema that settles neither is not one to publish an action from. Nothing was refreshed and the actions already recorded for this app are kept rather than replaced by a listing whose schemas could not be read.`,
    );
  }
  const offered: ComposioAction[] = [];
  for (const { action, verdict } of read) {
    if (verdict === true || typeof verdict === "string") continue;
    offered.push(
      verdict.withheld.length === 0
        ? action
        : {
            ...action,
            inputParameters: verdict.schema as Record<string, unknown>,
          },
    );
  }
  if (
    offered.some(
      (action) => typeof action.slug !== "string" || action.slug.trim() === "",
    )
  ) {
    throw new Error(
      `Composio's action list for ${toolkit} contained an action with no slug, which is the name this deployment would have to record it under and send back to call it. Nothing was refreshed and the actions already recorded for this app are kept rather than replaced by a listing this one could not be read from.`,
    );
  }
  const oddTags = offered.find((action) => {
    const tags: unknown = action.tags;
    return (
      tags !== undefined &&
      tags !== null &&
      (!Array.isArray(tags) || tags.some((label) => typeof label !== "string"))
    );
  });
  if (oddTags) {
    throw new Error(
      `Composio's action list for ${toolkit} described ${oddTags.slug.trim()}'s tags as something other than a list of labels, and those labels are the only thing that says whether an action reads or writes and whether it destroys anything. Nothing was refreshed and the actions already recorded for this app are kept rather than replaced by a listing whose effects could not be read.`,
    );
  }
  const oddVersion = offered.find((action) => {
    const version: unknown = action.version;
    return (
      version !== undefined && version !== null && typeof version !== "string"
    );
  });
  if (oddVersion) {
    throw new Error(
      `Composio's action list for ${toolkit} described ${oddVersion.slug.trim()}'s version as something other than a version string, and the version is what this deployment has to send back to call the action at all. Nothing was refreshed and the actions already recorded for this app are kept rather than replaced by a listing whose versions could not be read.`,
    );
  }
  const oddDescription = offered.find((action) => {
    const description: unknown = action.description;
    return (
      description !== undefined &&
      description !== null &&
      typeof description !== "string"
    );
  });
  if (oddDescription) {
    throw new Error(
      `Composio's action list for ${toolkit} described ${oddDescription.slug.trim()}'s description as something other than text, and the description is what a model reads to decide whether to call the action at all. Nothing was refreshed and the actions already recorded for this app are kept rather than replaced by a listing whose descriptions could not be read.`,
    );
  }
  if (actions.length > 0 && offered.length === 0) {
    throw new Error(
      `Every one of the ${actions.length} actions Composio listed for ${toolkit} needs a file upload, which this deployment cannot stage, so there is none it can offer. Recording that would say the app advertises nothing and delete every action, effect and version already held for it, so nothing was refreshed and those are kept.`,
    );
  }
  return offered.map((action) => {
    const { effect, destructive, unclassified } = effectOf(action.tags);
    const version = action.version?.trim();
    return {
      name: action.slug.trim(),
      description: action.description ?? "",
      inputSchema: action.inputParameters ?? {},
      effect,
      destructive,
      ...(unclassified ? { unclassified } : {}),
      ...(version ? { version } : {}),
    };
  });
}

function cap(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_RESULT_CHARS) return { text, truncated: false };
  return {
    text: `${cutAtCodeUnits(text, MAX_RESULT_CHARS)}\n\n[truncated]`,
    truncated: true,
  };
}

const failure = (message: string): McpCallResult => ({
  ...cap(message),
  isError: true,
});

const ENVELOPE_FIELDS = ["data", "error", "successful"] as const;

function envelopeGap(answer: unknown): string | null {
  const node = schemaNode(answer);
  if (node === null) return "what came back was not one";
  const absent = ENVELOPE_FIELDS.filter((field) => node[field] === undefined);
  return absent.length === 0
    ? null
    : `what came back carried no ${absent.join(" and no ")}`;
}

const NOTHING = new Set(["", "null", "{}"]);

function resultOf(
  data: ComposioResult["data"] | undefined,
  toolName: string,
  shape: ActionShape | null,
): McpCallResult {
  const shown =
    shape && data && typeof data === "object" && !Array.isArray(data)
      ? shape.answer(data)
      : data;
  const text: string | undefined = JSON.stringify(shown ?? null, null, 2);
  if (text === undefined) {
    throw new Error(
      "its data has no JSON form at all, so there is nothing to show",
    );
  }
  if (NOTHING.has(text)) {
    return {
      text: "The action returned nothing.",
      isError: false,
      truncated: false,
    };
  }
  return {
    ...fitJsonResult(shown, text, toolName, shape?.list),
    isError: false,
  };
}

function reportedFailure(
  answer: ComposioResult,
  toolName: string,
): { sentence: string; answered: boolean } | null {
  const reported: unknown = answer.error;
  const outcome: unknown = answer.successful;
  if (reported !== null && typeof reported !== "string") {
    return outcome === false
      ? { sentence: unexplained(toolName), answered: true }
      : {
          sentence: `${toolName} was sent to Composio and Composio answered, but this deployment could not read what it said about the call: the answer's error was neither a sentence nor null, which is all Composio's own schema permits it to be, so nothing here can tell whether the action ran.`,
          answered: false,
        };
  }
  const sentence = reported === null ? "" : reported.trim();
  if (sentence !== "") {
    return {
      sentence: passableSentence(sentence) ?? unexplained(toolName),
      answered: true,
    };
  }
  if (typeof outcome !== "boolean") {
    return {
      sentence: `${toolName} was sent to Composio and Composio answered, but this deployment could not read whether the call worked: the answer's successful was neither true nor false, which is all Composio's own schema permits it to be, so nothing here can tell whether the action ran.`,
      answered: false,
    };
  }
  return outcome === false
    ? { sentence: unexplained(toolName), answered: true }
    : null;
}

export async function callTool(
  connection: { url: string; actorId?: string; accountId?: string | null },
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  return (await askAction(connection, toolName, args)).result;
}

export type ActionAnswer = {
  result: McpCallResult;
  answered: boolean;
};

export async function askAction(
  connection: { url: string; actorId?: string; accountId?: string | null },
  toolName: string,
  args: Record<string, unknown>,
): Promise<ActionAnswer> {
  const unreached = (message: string): ActionAnswer => ({
    result: failure(message),
    answered: false,
  });
  const userId = connection.actorId?.trim();
  if (!userId) {
    return unreached(
      "This action runs in the account of the person asking, and this run is not attributed to anybody.",
    );
  }
  const toolkit = toolkitOf(connection.url);
  if (!toolkit)
    return unreached(`${connection.url} does not name a Composio app.`);
  if (!installed) {
    return unreached(
      "Apps like this aren't set up yet, so this action can't be called. An admin has to turn them on.",
    );
  }
  const { [VERSION_ARG]: rawVersion, ...rest } = args;
  const shape = shapeOf(toolName);
  const version = typeof rawVersion === "string" ? rawVersion.trim() : "";
  if (!version) {
    return unreached(
      `${toolName} has no recorded version, so it cannot be called: Composio requires a specific one and rejects "latest", so there is nothing to fall back on. Refreshing this app's tools on ${itsAppPage()} recovers it only if Composio publishes a version for this action. Where Composio publishes none, no refresh will make it callable.`,
    );
  }
  const pinned = connection.accountId;
  const account =
    typeof pinned === "string" && pinned.trim() !== "" ? pinned.trim() : null;
  if (pinned !== undefined && pinned !== null && account === null) {
    return unreached(
      `This call names one account of this person's for ${toolName} to run in, and what it was handed is not an account id, so nothing was sent. An unpinned call runs in whichever account Composio picks, and a verdict written off that is a verdict about a different account.`,
    );
  }
  let answer: ComposioResult;
  try {
    answer = await installed.execute(
      {
        toolkit,
        slug: toolName,
        userId,
        version,
        ...(account === null ? {} : { connectedAccountId: account }),
      },
      shape?.request ? shape.request(rest) : rest,
    );
  } catch (error) {
    const authored = brokerSentence(error);
    if (authored !== null && error instanceof BrokerAccountGoneError) {
      return {
        result: { ...failure(authored), accountGone: true },
        answered: false,
      };
    }
    if (authored !== null) return unreached(authored);
    if (isSchemaMismatch(error)) {
      return unreached(
        `Composio was asked about ${toolName} and this deployment's @composio/core would not accept what came back: it did not match the shape that package parses with, so nothing here can say whether the action ran. That is a vendor change rather than a setting on this connection — upgrading the package is the fix.`,
      );
    }
    return unreached(
      vendorSentence(error) ?? thrownSentence(error) ?? unexplained(toolName),
    );
  }
  const gap = envelopeGap(answer);
  if (gap !== null) {
    return unreached(
      `${toolName} was sent to Composio and its client resolved, but this deployment could not read what it resolved with: Composio's own schema requires a { data, error, successful } envelope and ${gap}, so nothing here can tell whether the action ran. That is a change in what the vendor or this deployment's @composio/core answers with rather than a setting on this connection — upgrading the package is the fix.`,
    );
  }
  const reported = reportedFailure(answer, toolName);
  if (reported !== null) {
    return { result: failure(reported.sentence), answered: reported.answered };
  }
  try {
    return { result: resultOf(answer.data, toolName, shape), answered: true };
  } catch (error) {
    const why =
      passableSentence(
        error instanceof Error ? error.message : String(error),
      ) ?? "the reason it failed with is not one this deployment will pass on";
    return unreached(
      `${toolName} ran and Composio answered, but this deployment could not turn that answer into text: ${why}`,
    );
  }
}
