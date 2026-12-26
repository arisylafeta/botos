import {
  brokerSentence,
  flagOf,
} from "../../../server/src/plugins/connector-types";

export const VENDOR_PLACEHOLDER = /^error executing the tool\b/i;
export const VENDOR_RESPONSE_DUMP = /^\d{3} [[{]/;

const SCHEMA_DEPTH = 64;

export function schemaNode(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function effectOf(tags: readonly string[] | undefined): {
  effect: "read" | "write";
  destructive: boolean;
  unclassified?: true;
} {
  const labels = new Set((tags ?? []).map((label) => label.trim()));
  if (labels.has("destructiveHint")) {
    return { effect: "write", destructive: true };
  }
  if (labels.has("readOnlyHint")) {
    return { effect: "read", destructive: false };
  }
  if (labels.has("createHint") || labels.has("updateHint")) {
    return { effect: "write", destructive: false };
  }
  return { effect: "write", destructive: false, unclassified: true };
}

type FileVerdict = boolean | string;

function stagesAFile(schema: unknown, depth = 0): FileVerdict {
  if (depth > SCHEMA_DEPTH) {
    return `nests more than ${SCHEMA_DEPTH} objects deep`;
  }
  const node = schemaNode(schema);
  if (!node) return false;
  const flagged = flagOf(node.file_uploadable, false);
  if (flagged === null) {
    return "publishes a file_uploadable in it that is not a flag";
  }
  if (flagged) return true;
  for (const key of [
    "properties",
    "patternProperties",
    "$defs",
    "definitions",
    "dependentSchemas",
    "dependencies",
  ]) {
    const children = schemaNode(node[key]);
    if (!children) continue;
    for (const child of Object.values(children)) {
      const answer = stagesAFile(child, depth + 1);
      if (answer !== false) return answer;
    }
  }
  for (const key of [
    "anyOf",
    "oneOf",
    "allOf",
    "items",
    "prefixItems",
    "contains",
    "additionalProperties",
    "unevaluatedItems",
    "unevaluatedProperties",
    "propertyNames",
    "not",
    "if",
    "then",
    "else",
  ]) {
    const branch = node[key];
    for (const child of Array.isArray(branch) ? branch : [branch]) {
      const answer = stagesAFile(child, depth + 1);
      if (answer !== false) return answer;
    }
  }
  return false;
}

function listsName(list: unknown, name: string): boolean {
  if (list === undefined || list === null) return false;
  if (!Array.isArray(list)) return true;
  return list.some(
    (entry) => typeof entry !== "string" || entry.trim() === name.trim(),
  );
}

function requiresName(
  node: Record<string, unknown>,
  name: string,
  depth = 0,
): boolean {
  if (depth > SCHEMA_DEPTH) return true;
  if (node.$ref !== undefined) return true;
  if (listsName(node.required, name)) return true;
  for (const key of ["allOf", "anyOf", "oneOf", "if", "then", "else"]) {
    const branch = node[key];
    for (const child of Array.isArray(branch) ? branch : [branch]) {
      const arm = schemaNode(child);
      if (arm && requiresName(arm, name, depth + 1)) return true;
    }
  }
  for (const key of ["dependentRequired", "dependentSchemas", "dependencies"]) {
    for (const value of Object.values(schemaNode(node[key]) ?? {})) {
      if (typeof value === "boolean") continue;
      const arm = schemaNode(value);
      if (arm ? requiresName(arm, name, depth + 1) : listsName(value, name)) {
        return true;
      }
    }
  }
  return false;
}

export type OfferedSchema = {
  schema: unknown;
  withheld: string[][];
};

export type FileOffer = OfferedSchema | true | string;

export function withoutOptionalFiles(schema: unknown, depth = 0): FileOffer {
  if (depth > SCHEMA_DEPTH) {
    return `nests more than ${SCHEMA_DEPTH} objects deep`;
  }
  const node = schemaNode(schema);
  if (!node) return { schema, withheld: [] };
  const flagged = flagOf(node.file_uploadable, false);
  if (flagged === null) {
    return "publishes a file_uploadable in it that is not a flag";
  }
  if (flagged) return true;
  const { properties, ...besides } = node;
  const named = schemaNode(properties);
  const kept: [string, unknown][] = [];
  const withheld: string[][] = [];
  for (const [name, child] of Object.entries(named ?? {})) {
    const answer = withoutOptionalFiles(child, depth + 1);
    if (typeof answer === "string") return answer;
    if (answer === true) {
      if (requiresName(node, name)) return true;
      withheld.push([name]);
      continue;
    }
    kept.push([name, answer.schema]);
    for (const path of answer.withheld) withheld.push([name, ...path]);
  }
  const elsewhere = stagesAFile(besides, depth);
  if (elsewhere !== false) return elsewhere;
  if (withheld.length === 0) return { schema, withheld };
  return {
    schema: { ...node, properties: Object.fromEntries(kept) },
    withheld,
  };
}

export function withheldArguments(
  schema: unknown,
  args: Record<string, unknown>,
): string[] {
  const offer = withoutOptionalFiles(schema);
  if (offer === true || typeof offer === "string") return [];
  return offer.withheld
    .filter((path) => {
      let value: unknown = args;
      for (const name of path) {
        const holder = schemaNode(value);
        if (!holder || !Object.hasOwn(holder, name)) return false;
        value = holder[name];
      }
      return value !== undefined && value !== null;
    })
    .map((path) => path.join("."));
}

export function asksForArguments(schema: unknown, depth = 0): boolean {
  if (depth > SCHEMA_DEPTH) return true;
  if (schema === undefined || schema === null) return false;
  const node = schemaNode(schema);
  if (!node) return true;
  if (node.$ref !== undefined || node.not !== undefined) return true;
  const required = node.required;
  if (required !== undefined) {
    if (!Array.isArray(required)) return true;
    if (required.length > 0) return true;
  }
  for (const key of ["allOf", "anyOf", "oneOf", "if", "then", "else"]) {
    const branch = node[key];
    if (branch === undefined) continue;
    for (const child of Array.isArray(branch) ? branch : [branch]) {
      if (asksForArguments(child, depth + 1)) return true;
    }
  }
  return false;
}

export function passableSentence(message: unknown): string | null {
  const sentence = typeof message === "string" ? message.trim() : "";
  return sentence === "" ||
    VENDOR_PLACEHOLDER.test(sentence) ||
    VENDOR_RESPONSE_DUMP.test(sentence)
    ? null
    : sentence;
}

export function vendorSentence(error: unknown): string | null {
  const thrown = schemaNode(error);
  for (const carrier of [thrown, schemaNode(thrown?.cause)]) {
    const body = schemaNode(carrier?.error);
    const sentence = passableSentence(schemaNode(body?.error)?.message);
    if (sentence !== null) return sentence;
  }
  return null;
}

export function thrownSentence(error: unknown): string | null {
  return passableSentence(error instanceof Error ? error.message : null);
}

export function unexplained(toolName: string): string {
  return `${toolName} failed without saying why. Check that the app is still connected on Connections, then try again.`;
}

export function isSchemaMismatch(error: unknown): boolean {
  const shaped = error as
    | { name?: unknown; issues?: unknown }
    | null
    | undefined;
  const thrown = shaped?.name;
  if (typeof thrown === "string" && thrown.trim() === "ZodError") return true;
  const issues = shaped?.issues;
  return (
    Array.isArray(issues) &&
    issues.length > 0 &&
    issues.every((issue) => {
      const node = schemaNode(issue);
      return typeof node?.code === "string" && Array.isArray(node.path);
    })
  );
}

export function listingSentence(toolkit: string, error: unknown): string {
  const authored = brokerSentence(error);
  if (authored !== null) return authored;
  if (isSchemaMismatch(error)) {
    return `Composio's action list for ${toolkit} did not match the shape this deployment's @composio/core accepts, so the list was not refreshed and the tools already held are untouched. That is a vendor change rather than a setting: upgrading the package is the fix.`;
  }
  return (
    vendorSentence(error) ??
    thrownSentence(error) ??
    `Composio did not answer with an action list for ${toolkit}.`
  );
}
