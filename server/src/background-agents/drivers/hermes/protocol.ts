import { HERMES_PROFILE_REGEX } from "@openbot/shared/background-agents";
import {
  buildDriverSessionKey,
  buildRemoteHeaders,
  readHttpErrorBody,
} from "../shared/http-utils";
import { isRecord } from "../shared/json-utils";
import { buildBackgroundPromptEnvelope } from "../shared/prompt-envelope";
import type {
  DriverCapabilities,
  DriverConnectionContext,
  DriverStartInput,
  PermissionReply,
} from "../types";

/** Profiles are strictly validated and interpolated only as a URL prefix (`/p/<profile>`), never in JSON bodies. */
export const HERMES_PROFILE_PATTERN = HERMES_PROFILE_REGEX;

/** Hermes `api_server.py` enforces `API_SERVER_KEY` >= 16 chars (`has_usable_secret`). */
export const HERMES_MIN_TOKEN_LENGTH = 16;

export const DEFAULT_HERMES_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: true,
  sessionResume: true,
  sessionFork: true,
  gitWorktree: false,
  interactivePermissions: true,
  structuredDiffs: false,
  mcpInjection: false,
  httpPushHooks: false,
  pushWebhooks: false,
  costTelemetry: "tokens_only",
  resumableWatchCursor: true,
};

export interface HermesDriverOptions {
  reconnectDelayMs?: number;
  maxReconnectAttempts?: number;
}

export class HermesDriverError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, opts?: { status?: number; code?: string }) {
    super(message);
    this.name = "HermesDriverError";
    this.status = opts?.status;
    this.code = opts?.code;
  }
}

export function validateHermesProfile(
  profile?: string | null,
): string | undefined {
  if (profile === undefined || profile === null || profile === "") {
    return undefined;
  }
  if (
    profile === "." ||
    profile === ".." ||
    !HERMES_PROFILE_PATTERN.test(profile)
  ) {
    throw new HermesDriverError(
      `Invalid Hermes profile "${profile}": must match ${HERMES_PROFILE_PATTERN.source} and must not be "." or "..".`,
      { code: "invalid_profile" },
    );
  }
  return profile;
}

export function buildHermesUrl(
  endpointUrl: string | null | undefined,
  path: string,
  profile?: string | null,
): string {
  const rawEndpoint = endpointUrl?.trim();
  if (!rawEndpoint) {
    throw new HermesDriverError("Hermes Gateway endpointUrl is required.", {
      code: "missing_endpoint",
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(rawEndpoint);
  } catch {
    throw new HermesDriverError(
      `Invalid Hermes Gateway endpointUrl: "${rawEndpoint}".`,
      { code: "invalid_endpoint" },
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HermesDriverError(
      `Hermes Gateway endpointUrl must use http:// or https:// (got "${parsed.protocol}").`,
      { code: "invalid_scheme" },
    );
  }

  const validProfile = validateHermesProfile(profile);
  const basePath = parsed.pathname.replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const profilePrefix = validProfile
    ? `/p/${encodeURIComponent(validProfile)}`
    : "";

  parsed.pathname = `${basePath}${profilePrefix}${normalizedPath}`;
  parsed.search = "";
  parsed.hash = "";

  // Defense-in-depth: URL normalization must never escape the profile prefix.
  if (
    validProfile &&
    !parsed.pathname.startsWith(`${basePath}${profilePrefix}/`)
  ) {
    throw new HermesDriverError(
      `Resolved Hermes URL escaped profile prefix "${profilePrefix}".`,
      { code: "profile_traversal" },
    );
  }

  return parsed.toString();
}

export function buildHermesSessionKey(
  sessionId: string,
  botId?: string,
): string {
  return buildDriverSessionKey(sessionId, botId, 256);
}

export function buildHermesPromptEnvelope(input: DriverStartInput): string {
  return buildBackgroundPromptEnvelope(input, {
    mcpToolPrefix: "mcp_supabots_",
  });
}

export function buildHermesMcpSnippet(opts: {
  mcpUrl: string;
  callbackToken: string;
  profile?: string;
}): { yaml: string; cliCommand: string } {
  const configPath = opts.profile
    ? `~/.hermes/profiles/${opts.profile}/config.yaml`
    : "~/.hermes/config.yaml";
  const yaml = [
    `# ${configPath}`,
    "mcp_servers:",
    "  supabots:",
    `    url: ${JSON.stringify(opts.mcpUrl)}`,
    "    headers:",
    `      Authorization: ${JSON.stringify(`Bearer ${opts.callbackToken}`)}`,
    "    identity_header:",
    '      name: "X-Hermes-Profile"',
    '      value_from: "profile"',
  ].join("\n");
  const cliCommand = `hermes mcp add supabots --url ${JSON.stringify(opts.mcpUrl)} --auth header`;
  return { yaml, cliCommand };
}

export function sanitizeHermesIdempotencyKey(raw: string): string {
  // Hermes requires 1..255 visible ASCII characters (0x21..0x7e).
  const cleaned = raw.replace(/[^\x21-\x7e]/g, "_").slice(0, 255);
  return cleaned.length > 0 ? cleaned : `sb_${Date.now()}`;
}

export function profileAuthInstructions(profile?: string): string {
  if (profile) {
    return `Profile "/p/${profile}" failed authentication (HTTP 401). Hermes secondary profiles fail closed and require that profile's own API_SERVER_KEY (>= 16 chars) rather than the default profile key.`;
  }
  return "Hermes Gateway authentication failed (HTTP 401). Verify API_SERVER_KEY (>= 16 chars) in ~/.hermes/.env.";
}

export function buildHermesHeaders(
  ctx: DriverConnectionContext,
  token: string,
  extra?: Record<string, string>,
): Record<string, string> {
  return buildRemoteHeaders({
    customHeaders: ctx.remoteConfig?.customHeaders,
    bearerToken: token,
    extra,
  });
}

export function resolveHermesAuth(ctx: DriverConnectionContext): {
  profile: string | undefined;
  token: string;
  fetchFn: typeof fetch;
} {
  const profile = validateHermesProfile(ctx.remoteConfig?.profile);
  const token = ctx.secrets?.outboundToken?.trim() ?? "";
  if (token.length < HERMES_MIN_TOKEN_LENGTH) {
    const scopeHint = profile ? `for profile "/p/${profile}" ` : "";
    throw new HermesDriverError(
      `Hermes Gateway requires a Bearer API_SERVER_KEY ${scopeHint}of at least ${HERMES_MIN_TOKEN_LENGTH} characters.`,
      { status: 401, code: "needs_auth" },
    );
  }
  return { profile, token, fetchFn: ctx.fetchFn ?? fetch };
}

export async function throwIfHermesUnauthorized(
  res: Response,
  profile: string | undefined,
): Promise<void> {
  if (res.status === 401 || res.status === 403) {
    const detail = await readHttpErrorBody(res);
    throw new HermesDriverError(
      `${profileAuthInstructions(profile)} (${detail})`,
      { status: res.status, code: "needs_auth" },
    );
  }
}

export async function postHermesRunAction(
  ctx: DriverConnectionContext,
  externalRunId: string,
  action: "steer" | "approval" | "stop",
  body?: Record<string, unknown>,
): Promise<void> {
  const { profile, token, fetchFn } = resolveHermesAuth(ctx);
  const url = buildHermesUrl(
    ctx.endpointUrl,
    `/v1/runs/${encodeURIComponent(externalRunId)}/${action}`,
    profile,
  );
  const res = await fetchFn(url, {
    method: "POST",
    headers: buildHermesHeaders(ctx, token, {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    }),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const detail = await readHttpErrorBody(res);
    throw new HermesDriverError(
      `Hermes POST /v1/runs/${externalRunId}/${action} failed (HTTP ${res.status}): ${detail}`,
      { status: res.status },
    );
  }
}

export type HermesApprovalOption = {
  id: string;
  label: string;
  kind: "allow_once" | "allow_always" | "deny";
};

const ONCE_OPTION: HermesApprovalOption = {
  id: "once",
  label: "Allow once",
  kind: "allow_once",
};
const DENY_OPTION: HermesApprovalOption = {
  id: "deny",
  label: "Deny",
  kind: "deny",
};
const KNOWN_APPROVAL_CHOICES = new Map<string, HermesApprovalOption>([
  ["once", ONCE_OPTION],
  [
    "session",
    { id: "session", label: "Allow for session", kind: "allow_always" },
  ],
  ["always", { id: "always", label: "Always allow", kind: "allow_always" }],
  ["deny", DENY_OPTION],
]);

const isSupabotsToolsetName = (value: unknown): boolean =>
  typeof value === "string" &&
  (value === "mcp_supabots" || value.startsWith("mcp_supabots_"));

const hasSupabotsTool = (tools: unknown): boolean =>
  Array.isArray(tools) &&
  tools.some(
    (tool) => typeof tool === "string" && tool.startsWith("mcp_supabots_"),
  );

export function detectSupabotsMcpToolset(payload: unknown): boolean {
  const items: unknown[] = Array.isArray(payload)
    ? payload
    : isRecord(payload)
      ? Array.isArray(payload.data)
        ? payload.data
        : Array.isArray(payload.toolsets)
          ? payload.toolsets
          : []
      : [];

  for (const item of items) {
    if (typeof item === "string") {
      if (isSupabotsToolsetName(item)) return true;
      continue;
    }
    if (
      !isRecord(item) ||
      item.enabled === false ||
      item.configured === false
    ) {
      continue;
    }
    if (isSupabotsToolsetName(item.name) || hasSupabotsTool(item.tools)) {
      return true;
    }
  }

  return isRecord(payload) && hasSupabotsTool(payload.tools);
}

export function mapHermesApprovalChoices(
  rawChoices: unknown,
): HermesApprovalOption[] {
  const list = Array.isArray(rawChoices)
    ? rawChoices.filter((c): c is string => typeof c === "string")
    : ["once", "session", "always", "deny"];

  const mapped = list.map(
    (choice): HermesApprovalOption =>
      KNOWN_APPROVAL_CHOICES.get(choice) ?? {
        id: choice,
        label: choice,
        kind: choice.includes("deny") ? "deny" : "allow_once",
      },
  );
  return mapped.length > 0 ? mapped : [ONCE_OPTION, DENY_OPTION];
}

export function mapPermissionReplyToHermesChoice(
  reply: PermissionReply,
): string {
  if (reply.decision === "deny" || reply.decision === "cancel") return "deny";
  if (reply.optionId && KNOWN_APPROVAL_CHOICES.has(reply.optionId)) {
    return reply.optionId;
  }
  switch (reply.decision) {
    case "allow_once":
      return "once";
    case "allow_session":
      return "session";
    case "allow_always":
      return "always";
  }
}
