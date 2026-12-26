import { flagOf } from "../../../server/src/plugins/connector-types";

export function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function shapeOf(value: unknown): string {
  if (Array.isArray(value)) return "a list";
  if (value === null || value === undefined) return "nothing";
  if (typeof value === "string" && value.trim() === "") return "a blank string";
  return `a ${typeof value}`;
}

export function classify(metadata: unknown): {
  effect: "read" | "write";
  destructive: boolean;
  unclassified?: true;
} {
  const closed = {
    effect: "write",
    destructive: false,
    unclassified: true,
  } as const;
  if (typeof metadata !== "object" || metadata === null) return closed;
  const behavior = (metadata as { behavior?: unknown }).behavior;
  if (typeof behavior !== "object" || behavior === null) return closed;
  const flags = behavior as { destructive?: unknown; read_only?: unknown };
  const stated = (value: unknown) => value !== undefined && value !== null;
  if (!stated(flags.destructive) && !stated(flags.read_only)) return closed;
  const destructive = flagOf(flags.destructive, false);
  const readOnly = flagOf(flags.read_only, false);
  if (destructive === null || readOnly === null) return closed;
  if (destructive) return { effect: "write", destructive: true };
  if (readOnly) return { effect: "read", destructive: false };
  return { effect: "write", destructive: false };
}

export type AuthorizationRequirement =
  | { kind: "none" }
  | {
      kind: "unreadable";
      field: "requirements" | "authorization";
      shape: string;
    }
  | { kind: "required"; authorization: Record<string, unknown> };

export function authorizationRequirementOf(
  item: unknown,
): AuthorizationRequirement {
  const requirements = record(item)?.requirements;
  if (requirements === undefined || requirements === null) {
    return { kind: "none" };
  }
  if (typeof requirements !== "object" || Array.isArray(requirements)) {
    return {
      kind: "unreadable",
      field: "requirements",
      shape: shapeOf(requirements),
    };
  }
  const authorization = (requirements as Record<string, unknown>).authorization;
  if (authorization === undefined || authorization === null) {
    return { kind: "none" };
  }
  if (typeof authorization !== "object" || Array.isArray(authorization)) {
    return {
      kind: "unreadable",
      field: "authorization",
      shape: shapeOf(authorization),
    };
  }
  return {
    kind: "required",
    authorization: authorization as Record<string, unknown>,
  };
}

export type ScopesRequirement =
  | { kind: "read"; scopes: string[] }
  | {
      kind: "unreadable";
      field: "requirements" | "authorization" | "oauth2" | "scopes";
      shape: string;
    };

export function requiredScopesOf(item: unknown): ScopesRequirement {
  const read = authorizationRequirementOf(item);
  if (read.kind === "none") return { kind: "read", scopes: [] };
  if (read.kind === "unreadable") return read;
  const oauth2 = read.authorization.oauth2;
  if (oauth2 === undefined || oauth2 === null) {
    return { kind: "read", scopes: [] };
  }
  if (typeof oauth2 !== "object" || Array.isArray(oauth2)) {
    return { kind: "unreadable", field: "oauth2", shape: shapeOf(oauth2) };
  }
  const scopes = (oauth2 as Record<string, unknown>).scopes;
  if (scopes === undefined || scopes === null) {
    return { kind: "read", scopes: [] };
  }
  if (!Array.isArray(scopes)) {
    return { kind: "unreadable", field: "scopes", shape: shapeOf(scopes) };
  }
  const odd = scopes.findIndex(
    (scope) => typeof scope !== "string" || scope.trim() === "",
  );
  if (odd !== -1) {
    return {
      kind: "unreadable",
      field: "scopes",
      shape: `a list holding ${shapeOf(scopes[odd])}`,
    };
  }
  return { kind: "read", scopes: scopes as string[] };
}

export type VendorStatus =
  | { kind: "absent" }
  | { kind: "unreadable"; shape: string }
  | { kind: "text"; text: string };

export function vendorStatusOf(value: unknown): VendorStatus {
  if (value === undefined || value === null) return { kind: "absent" };
  if (typeof value !== "string" || value.trim() === "") {
    return { kind: "unreadable", shape: shapeOf(value) };
  }
  return { kind: "text", text: value.trim().toLowerCase() };
}

export type ArcadeFailure = {
  status: number | undefined;
  name: string | undefined;
  message: string | undefined;
};

export class ArcadeFailureError extends Error {
  readonly status: number | undefined;
  readonly failure: ArcadeFailure;

  constructor(sentence: string, failure: ArcadeFailure) {
    super(sentence);
    this.name = "ArcadeFailureError";
    this.status = failure.status;
    this.failure = {
      status: failure.status,
      name: failure.name,
      message: undefined,
    };
  }
}

export function isAuthorizationRequired(failure: ArcadeFailure): boolean {
  return failure.name === "tool_authorization_required";
}
