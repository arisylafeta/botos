import type {
  BackgroundAgentDriver,
  BgAgentEvent,
  DriverCapabilities,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRunHandle,
  DriverStartInput,
  PermissionReply,
} from "./types";

/**
 * Strict Hermes profile identifier validation.
 * Profiles are ONLY ever interpolated as a URL prefix (`/p/<profile>`) and never
 * placed into JSON request bodies.
 */
export const HERMES_PROFILE_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;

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
  /** Base delay between automatic SSE reconnect attempts (ms). */
  reconnectDelayMs?: number;
  /** Maximum consecutive reconnect attempts when an SSE stream drops before terminal state. */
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

/**
 * Validates `remoteConfig.profile`.
 * Returns `undefined` for the default profile (when omitted or empty string).
 * Throws `HermesDriverError` on traversal segments (`.`, `..`) or characters outside
 * `^[a-zA-Z0-9._-]{1,64}$`.
 */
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

/**
 * Builds a Hermes Gateway URL with optional `/p/<profile>` prefix.
 * Rejects non-HTTP(S) schemes and validates the profile before interpolation.
 */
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
  const expectedPath = `${basePath}${profilePrefix}${normalizedPath}`;

  parsed.pathname = expectedPath;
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

/**
 * Builds the deterministic `X-Hermes-Session-Key` header (<= 256 chars).
 */
export function buildHermesSessionKey(
  sessionId: string,
  botId?: string,
): string {
  const scope = botId && botId.trim().length > 0 ? botId.trim() : "bg";
  const raw = `supabots:${scope}:${sessionId}`;
  return raw.length <= 256 ? raw : raw.slice(0, 256);
}

/**
 * Builds the `[SupaBots Background Context]` instructions envelope sent to Hermes
 * `POST /v1/runs`, always identifying the calling Bot and giving clear one-call
 * callback/reply instructions.
 */
export function buildHermesPromptEnvelope(input: DriverStartInput): string {
  const botLabel = input.bot
    ? `${input.bot.name} (id: ${input.bot.id})`
    : "SupaBots (background session)";
  const lines = [
    "[SupaBots Background Context]",
    `session_id: ${input.sessionId}`,
    `run_id: ${input.runId}`,
    `caller_bot: ${botLabel}`,
  ];
  if (input.bot) {
    lines.push(`bot_id: ${input.bot.id}`);
    lines.push(`bot_name: ${input.bot.name}`);
  }
  lines.push(
    `Reply instructions: You were messaged by ${botLabel}. To report progress, ask a clarifying question, or deliver your final answer directly to ${input.bot?.name ?? "the calling Bot"} in one call, invoke mcp_supabots_report_progress, mcp_supabots_ask_bot, mcp_supabots_deliver_result, or mcp_supabots_notify_bot with session_id="${input.sessionId}".`,
  );

  const envelope = lines.join("\n");
  const extra = input.instructions?.trim();
  if (!extra) {
    return envelope;
  }
  return `${envelope}\n\n${extra}`;
}

/**
 * Generates a copyable `~/.hermes/config.yaml` Streamable HTTP MCP snippet so
 * Hermes can call back to SupaBots with profile attribution (`X-Hermes-Profile`).
 */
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

function sanitizeIdempotencyKey(raw: string): string {
  // Hermes requires 1..255 visible ASCII characters (0x21..0x7e).
  const cleaned = raw.replace(/[^\x21-\x7e]/g, "_").slice(0, 255);
  return cleaned.length > 0 ? cleaned : `sb_${Date.now()}`;
}

function getBearerToken(ctx: DriverConnectionContext): string {
  const token = ctx.secrets?.outboundToken?.trim() ?? "";
  if (token.length < HERMES_MIN_TOKEN_LENGTH) {
    const profile = ctx.remoteConfig?.profile;
    const scopeHint = profile ? `for profile "/p/${profile}" ` : "";
    throw new HermesDriverError(
      `Hermes Gateway requires a Bearer API_SERVER_KEY ${scopeHint}of at least ${HERMES_MIN_TOKEN_LENGTH} characters.`,
      { status: 401, code: "needs_auth" },
    );
  }
  return token;
}

function buildHeaders(
  ctx: DriverConnectionContext,
  token: string,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {};
  const reservedLower = new Set<string>(["authorization"]);
  if (extra) {
    for (const k of Object.keys(extra)) {
      reservedLower.add(k.toLowerCase());
    }
  }
  if (ctx.remoteConfig?.customHeaders) {
    for (const [k, v] of Object.entries(ctx.remoteConfig.customHeaders)) {
      if (
        typeof k === "string" &&
        typeof v === "string" &&
        !reservedLower.has(k.toLowerCase())
      ) {
        headers[k] = v;
      }
    }
  }
  headers.Authorization = `Bearer ${token}`;
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      headers[k] = v;
    }
  }
  return headers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function detectSupabotsMcpToolset(payload: unknown): boolean {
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
      if (item === "mcp_supabots" || item.startsWith("mcp_supabots_")) {
        return true;
      }
      continue;
    }
    if (!isRecord(item)) {
      continue;
    }
    if (item.enabled === false || item.configured === false) {
      continue;
    }
    const name = asString(item.name);
    if (name && (name === "mcp_supabots" || name.startsWith("mcp_supabots_"))) {
      return true;
    }
    if (Array.isArray(item.tools)) {
      for (const tool of item.tools) {
        if (typeof tool === "string" && tool.startsWith("mcp_supabots_")) {
          return true;
        }
      }
    }
  }

  if (isRecord(payload) && Array.isArray(payload.tools)) {
    for (const tool of payload.tools) {
      if (typeof tool === "string" && tool.startsWith("mcp_supabots_")) {
        return true;
      }
    }
  }

  return false;
}

function mapHermesApprovalChoices(rawChoices: unknown): Array<{
  id: string;
  label: string;
  kind: "allow_once" | "allow_always" | "deny";
}> {
  const list = Array.isArray(rawChoices)
    ? rawChoices.filter((c): c is string => typeof c === "string")
    : ["once", "session", "always", "deny"];

  const mapped: Array<{
    id: string;
    label: string;
    kind: "allow_once" | "allow_always" | "deny";
  }> = [];

  for (const choice of list) {
    switch (choice) {
      case "once":
        mapped.push({ id: "once", label: "Allow once", kind: "allow_once" });
        break;
      case "session":
        mapped.push({
          id: "session",
          label: "Allow for session",
          kind: "allow_always",
        });
        break;
      case "always":
        mapped.push({
          id: "always",
          label: "Always allow",
          kind: "allow_always",
        });
        break;
      case "deny":
        mapped.push({ id: "deny", label: "Deny", kind: "deny" });
        break;
      default:
        mapped.push({
          id: choice,
          label: choice,
          kind: choice.includes("deny") ? "deny" : "allow_once",
        });
        break;
    }
  }

  if (mapped.length === 0) {
    return [
      { id: "once", label: "Allow once", kind: "allow_once" },
      { id: "deny", label: "Deny", kind: "deny" },
    ];
  }
  return mapped;
}

function inferPermissionKind(
  payload: Record<string, unknown>,
): "command" | "edit" | "network" | "mcp" | "other" {
  if (typeof payload.command === "string") {
    return "command";
  }
  const tool = (
    asString(payload.tool) ??
    asString(payload.tool_name) ??
    ""
  ).toLowerCase();
  if (tool.startsWith("mcp_")) return "mcp";
  if (
    tool.includes("write") ||
    tool.includes("edit") ||
    tool.includes("patch")
  ) {
    return "edit";
  }
  if (tool.includes("http") || tool.includes("fetch") || tool.includes("web")) {
    return "network";
  }
  if (
    tool.includes("terminal") ||
    tool.includes("bash") ||
    tool.includes("exec")
  ) {
    return "command";
  }
  return "other";
}

function mapPermissionReplyToHermesChoice(reply: PermissionReply): string {
  if (reply.decision === "deny" || reply.decision === "cancel") {
    return "deny";
  }
  if (
    reply.optionId === "once" ||
    reply.optionId === "session" ||
    reply.optionId === "always" ||
    reply.optionId === "deny"
  ) {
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

function parseUsageEvent(
  usage: unknown,
  model: string | undefined,
  ts: number,
): Extract<BgAgentEvent, { type: "usage" }> | null {
  if (!isRecord(usage)) return null;
  const inputTokens = asNumber(usage.input_tokens);
  const outputTokens = asNumber(usage.output_tokens);
  const cachedTokens =
    asNumber(usage.cache_read_tokens) ?? asNumber(usage.cached_tokens);
  const reasoningTokens = asNumber(usage.reasoning_tokens);
  const costUsd = asNumber(usage.cost_usd);
  const costUsdMicros =
    costUsd !== undefined ? Math.round(costUsd * 1_000_000) : undefined;

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedTokens === undefined &&
    reasoningTokens === undefined &&
    costUsdMicros === undefined
  ) {
    return null;
  }

  return {
    type: "usage",
    inputTokens,
    outputTokens,
    cachedTokens,
    reasoningTokens,
    costUsdMicros,
    model,
    ts,
  };
}

interface ParsedSseFrame {
  id?: string;
  event?: string;
  data: string;
}

async function* readSseFrames(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<ParsedSseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let frameId: string | undefined;
  let frameEvent: string | undefined;
  let dataLines: string[] = [];

  const flushFrame = (): ParsedSseFrame | null => {
    if (dataLines.length === 0) {
      frameId = undefined;
      frameEvent = undefined;
      return null;
    }
    const frame: ParsedSseFrame = {
      id: frameId,
      event: frameEvent,
      data: dataLines.join("\n"),
    };
    frameId = undefined;
    frameEvent = undefined;
    dataLines = [];
    return frame;
  };

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        let line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        if (line.endsWith("\r")) {
          line = line.slice(0, -1);
        }

        if (line === "") {
          const frame = flushFrame();
          if (frame) yield frame;
        } else if (line.startsWith(":")) {
          // SSE comment (: open, : keepalive, : stream closed)
        } else {
          const colonIdx = line.indexOf(":");
          const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
          let val = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
          if (val.startsWith(" ")) {
            val = val.slice(1);
          }
          if (field === "id") {
            frameId = val;
          } else if (field === "event") {
            frameEvent = val;
          } else if (field === "data") {
            dataLines.push(val);
          }
        }
        newlineIdx = buffer.indexOf("\n");
      }
    }

    if (buffer.length > 0) {
      let line = buffer;
      if (line.endsWith("\r")) {
        line = line.slice(0, -1);
      }
      if (line.startsWith("data:")) {
        let val = line.slice(5);
        if (val.startsWith(" ")) val = val.slice(1);
        dataLines.push(val);
      }
    }
    const trailing = flushFrame();
    if (trailing) yield trailing;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

async function readErrorBody(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `${res.status} ${res.statusText}`;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (isRecord(parsed)) {
        if (
          isRecord(parsed.error) &&
          typeof parsed.error.message === "string"
        ) {
          return parsed.error.message;
        }
        if (typeof parsed.message === "string") {
          return parsed.message;
        }
        if (typeof parsed.error === "string") {
          return parsed.error;
        }
      }
    } catch {
      // Plain text error body
    }
    return text.slice(0, 300);
  } catch {
    return `${res.status} ${res.statusText}`;
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function profileAuthInstructions(profile?: string): string {
  if (profile) {
    return `Profile "/p/${profile}" failed authentication (HTTP 401). Hermes secondary profiles fail closed and require that profile's own API_SERVER_KEY (>= 16 chars) rather than the default profile key.`;
  }
  return "Hermes Gateway authentication failed (HTTP 401). Verify API_SERVER_KEY (>= 16 chars) in ~/.hermes/.env.";
}

export class HermesGatewayDriver implements BackgroundAgentDriver {
  readonly id = "hermes_gateway" as const;

  private readonly reconnectDelayMs: number;
  private readonly maxReconnectAttempts: number;

  constructor(opts?: HermesDriverOptions) {
    this.reconnectDelayMs = opts?.reconnectDelayMs ?? 200;
    this.maxReconnectAttempts = opts?.maxReconnectAttempts ?? 5;
  }

  async probe(ctx: DriverConnectionContext): Promise<DriverProbeResult> {
    let profile: string | undefined;
    let capabilitiesUrl: string;
    let toolsetsUrl: string;
    try {
      profile = validateHermesProfile(ctx.remoteConfig?.profile);
      capabilitiesUrl = buildHermesUrl(
        ctx.endpointUrl,
        "/v1/capabilities",
        profile,
      );
      toolsetsUrl = buildHermesUrl(ctx.endpointUrl, "/v1/toolsets", profile);
    } catch (err) {
      return {
        ok: false,
        status: "error",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const token = ctx.secrets?.outboundToken?.trim() ?? "";
    if (token.length < HERMES_MIN_TOKEN_LENGTH) {
      return {
        ok: false,
        status: "needs_auth",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        authInstructions: profileAuthInstructions(profile),
        error: `Hermes API_SERVER_KEY must be at least ${HERMES_MIN_TOKEN_LENGTH} characters.`,
      };
    }

    const fetchFn = ctx.fetchFn ?? fetch;
    const headers = buildHeaders(ctx, token, { Accept: "application/json" });

    let capRes: Response;
    try {
      capRes = await fetchFn(capabilitiesUrl, { method: "GET", headers });
    } catch (err) {
      return {
        ok: false,
        status: "offline",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        error: `Unable to reach Hermes Gateway: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (capRes.status === 401 || capRes.status === 403) {
      const detail = await readErrorBody(capRes);
      return {
        ok: false,
        status: "needs_auth",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        authInstructions: profileAuthInstructions(profile),
        error: `HTTP ${capRes.status}: ${detail}`,
      };
    }

    if (capRes.status === 404) {
      const detail = await readErrorBody(capRes);
      return {
        ok: false,
        status: "error",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        error: profile
          ? `Hermes profile "${profile}" not found (HTTP 404). Verify gateway.multiplex_profiles is enabled and "${profile}" is served. (${detail})`
          : `Hermes /v1/capabilities not found (HTTP 404): ${detail}`,
      };
    }

    if (!capRes.ok) {
      const detail = await readErrorBody(capRes);
      return {
        ok: false,
        status: "error",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        error: `Hermes probe failed (HTTP ${capRes.status}): ${detail}`,
      };
    }

    let capBody: Record<string, unknown> = {};
    try {
      const parsed = (await capRes.json()) as unknown;
      if (isRecord(parsed)) capBody = parsed;
    } catch {
      return {
        ok: false,
        status: "error",
        capabilities: { ...DEFAULT_HERMES_CAPABILITIES },
        error: "Hermes /v1/capabilities returned invalid JSON.",
      };
    }

    const features = isRecord(capBody.features) ? capBody.features : {};
    const modelName = asString(capBody.model);
    const capabilities: DriverCapabilities = {
      ...DEFAULT_HERMES_CAPABILITIES,
      streaming:
        typeof features.run_events_sse === "boolean"
          ? features.run_events_sse
          : DEFAULT_HERMES_CAPABILITIES.streaming,
      nativeMidTurnSteer:
        typeof features.run_steer === "boolean"
          ? features.run_steer
          : DEFAULT_HERMES_CAPABILITIES.nativeMidTurnSteer,
      sessionFork:
        typeof features.session_fork === "boolean"
          ? features.session_fork
          : DEFAULT_HERMES_CAPABILITIES.sessionFork,
      interactivePermissions:
        typeof features.run_approval_response === "boolean"
          ? features.run_approval_response
          : typeof features.approval_events === "boolean"
            ? features.approval_events
            : DEFAULT_HERMES_CAPABILITIES.interactivePermissions,
      resumableWatchCursor:
        typeof features.run_events_sse === "boolean"
          ? features.run_events_sse
          : DEFAULT_HERMES_CAPABILITIES.resumableWatchCursor,
      ...(modelName ? { models: [{ id: modelName, label: modelName }] } : {}),
    };

    const version =
      asString(capBody.version) ?? asString(capBody.platform) ?? undefined;

    let mcpCallbackVerified = false;
    try {
      const toolsetsRes = await fetchFn(toolsetsUrl, {
        method: "GET",
        headers,
      });
      if (toolsetsRes.status === 401 || toolsetsRes.status === 403) {
        const detail = await readErrorBody(toolsetsRes);
        return {
          ok: false,
          status: "needs_auth",
          version,
          capabilities,
          authInstructions: profileAuthInstructions(profile),
          error: `Hermes /v1/toolsets rejected credentials (HTTP ${toolsetsRes.status}): ${detail}`,
        };
      }
      if (toolsetsRes.ok) {
        const toolsetsPayload = (await toolsetsRes.json()) as unknown;
        mcpCallbackVerified = detectSupabotsMcpToolset(toolsetsPayload);
      }
    } catch {
      // Non-fatal: capabilities succeeded; leave mcpCallbackVerified=false.
    }

    return {
      ok: true,
      status: "online",
      version,
      capabilities,
      mcpCallbackVerified,
    };
  }

  async startOrResumeRun(
    ctx: DriverConnectionContext,
    input: DriverStartInput,
    onEvent: (e: BgAgentEvent) => void,
  ): Promise<DriverRunHandle> {
    const profile = validateHermesProfile(ctx.remoteConfig?.profile);
    const token = getBearerToken(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;

    let targetSessionId = input.externalSessionId;

    // Optional native session fork if requested without an already-forked session ID.
    if (!targetSessionId && input.forkFromExternalSessionId) {
      const forkUrl = buildHermesUrl(
        ctx.endpointUrl,
        `/api/sessions/${encodeURIComponent(input.forkFromExternalSessionId)}/fork`,
        profile,
      );
      try {
        const forkRes = await fetchFn(forkUrl, {
          method: "POST",
          headers: buildHeaders(ctx, token, {
            "Content-Type": "application/json",
            Accept: "application/json",
          }),
          body: JSON.stringify({}),
          signal: input.signal,
        });
        if (forkRes.ok) {
          const forkBody = (await forkRes.json()) as unknown;
          if (isRecord(forkBody)) {
            targetSessionId =
              asString(forkBody.id) ?? asString(forkBody.session_id);
          }
        }
      } catch {
        // Fall through to starting a run without server-side fork.
      }
    }

    const runsUrl = buildHermesUrl(ctx.endpointUrl, "/v1/runs", profile);
    const sessionKey = buildHermesSessionKey(input.sessionId, input.bot?.id);
    const idempotencyKey = sanitizeIdempotencyKey(input.idempotencyKey);

    const requestBody: Record<string, unknown> = {
      input: input.prompt,
      instructions: buildHermesPromptEnvelope(input),
    };
    if (targetSessionId) {
      requestBody.session_id = targetSessionId;
    }
    if (input.model) {
      requestBody.model = input.model;
    }

    const res = await fetchFn(runsUrl, {
      method: "POST",
      headers: buildHeaders(ctx, token, {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Idempotency-Key": idempotencyKey,
        "X-Hermes-Session-Key": sessionKey,
      }),
      body: JSON.stringify(requestBody),
      signal: input.signal,
    });

    if (res.status === 401 || res.status === 403) {
      const detail = await readErrorBody(res);
      throw new HermesDriverError(
        `${profileAuthInstructions(profile)} (${detail})`,
        { status: res.status, code: "needs_auth" },
      );
    }

    if (!res.ok) {
      const detail = await readErrorBody(res);
      throw new HermesDriverError(
        `Hermes POST /v1/runs failed (HTTP ${res.status}): ${detail}`,
        { status: res.status },
      );
    }

    const rawBody = (await res.json()) as unknown;
    const body = isRecord(rawBody) ? rawBody : {};
    const externalRunId = asString(body.run_id) ?? asString(body.id);
    if (!externalRunId) {
      throw new HermesDriverError(
        "Hermes POST /v1/runs response missing run_id.",
        { code: "invalid_response" },
      );
    }

    // Track compression-rotated X-Hermes-Session-Id header when echoed by Hermes.
    const rotatedHeaderSessionId =
      res.headers.get("X-Hermes-Session-Id")?.trim() || undefined;
    const externalSessionId =
      rotatedHeaderSessionId ??
      asString(body.session_id) ??
      targetSessionId ??
      externalRunId;

    const now = Date.now();
    onEvent({
      type: "session.bound",
      externalSessionId,
      externalRunId,
      model: input.model,
      ts: now,
    });
    onEvent({
      type: "status",
      status: "running",
      ts: now,
    });

    return {
      externalSessionId,
      externalRunId,
      attachRequired: true,
    };
  }

  async reattachWatch(
    ctx: DriverConnectionContext,
    ref: {
      sessionId: string;
      runId: string;
      externalSessionId: string;
      externalRunId: string;
      cursor?: string;
    },
    onEvent: (e: BgAgentEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const profile = validateHermesProfile(ctx.remoteConfig?.profile);
    const token = getBearerToken(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;

    const eventsUrl = buildHermesUrl(
      ctx.endpointUrl,
      `/v1/runs/${encodeURIComponent(ref.externalRunId)}/events`,
      profile,
    );
    const statusUrl = buildHermesUrl(
      ctx.endpointUrl,
      `/v1/runs/${encodeURIComponent(ref.externalRunId)}`,
      profile,
    );

    let currentSessionId = ref.externalSessionId;
    let lastCursor = ref.cursor;
    let terminalEmitted = false;
    let consecutiveErrors = 0;
    let toolSeq = 0;
    const activeToolsByName = new Map<string, string[]>();

    const trackSessionRotation = (
      candidate: string | null | undefined,
      model?: string,
    ) => {
      const trimmed = candidate?.trim();
      if (trimmed && trimmed !== currentSessionId) {
        currentSessionId = trimmed;
        onEvent({
          type: "session.bound",
          externalSessionId: currentSessionId,
          externalRunId: ref.externalRunId,
          model,
          ts: Date.now(),
        });
      }
    };

    const handleParsedEvent = (
      eventName: string,
      payload: Record<string, unknown>,
      frameId?: string,
    ) => {
      const rawTs = asNumber(payload.timestamp);
      const ts =
        rawTs !== undefined
          ? rawTs < 1e12
            ? Math.round(rawTs * 1000)
            : Math.round(rawTs)
          : Date.now();

      const seqCandidate =
        frameId !== undefined && frameId !== ""
          ? frameId
          : payload.seq !== undefined && payload.seq !== null
            ? String(payload.seq)
            : undefined;
      if (seqCandidate !== undefined && seqCandidate !== lastCursor) {
        lastCursor = seqCandidate;
        onEvent({ type: "cursor", cursor: lastCursor, ts });
      }

      const payloadSessionId = asString(payload.session_id);
      const runtime = isRecord(payload.runtime) ? payload.runtime : undefined;
      const runtimeModel = runtime ? asString(runtime.model) : undefined;
      if (payloadSessionId) {
        trackSessionRotation(payloadSessionId, runtimeModel);
      }

      switch (eventName) {
        case "message.delta": {
          const delta =
            typeof payload.delta === "string"
              ? payload.delta
              : typeof payload.text === "string"
                ? payload.text
                : undefined;
          if (delta) {
            onEvent({
              type: "text.delta",
              channel: "output",
              delta,
              ts,
            });
          }
          break;
        }
        case "message.interim": {
          if (
            payload.already_streamed !== true &&
            typeof payload.text === "string" &&
            payload.text.length > 0
          ) {
            onEvent({
              type: "text.delta",
              channel: "output",
              delta: payload.text,
              ts,
            });
          }
          break;
        }
        case "reasoning.available": {
          if (typeof payload.text === "string" && payload.text.length > 0) {
            onEvent({
              type: "text.delta",
              channel: "thought",
              delta: payload.text,
              ts,
            });
          }
          break;
        }
        case "tool.started": {
          const toolName = asString(payload.tool) ?? "tool";
          const callId =
            asString(payload.call_id) ??
            asString(payload.tool_call_id) ??
            `hermes-tool-${++toolSeq}`;
          const stack = activeToolsByName.get(toolName) ?? [];
          stack.push(callId);
          activeToolsByName.set(toolName, stack);
          const preview = asString(payload.preview);
          onEvent({
            type: "tool.activity",
            callId,
            name: toolName,
            phase: "started",
            input: preview ? { preview } : undefined,
            ts,
          });
          break;
        }
        case "tool.completed": {
          const toolName = asString(payload.tool) ?? "tool";
          const stack = activeToolsByName.get(toolName);
          const popped = stack?.pop();
          const callId =
            asString(payload.call_id) ??
            asString(payload.tool_call_id) ??
            popped ??
            `hermes-tool-${++toolSeq}`;
          onEvent({
            type: "tool.activity",
            callId,
            name: toolName,
            phase: payload.error ? "failed" : "completed",
            output:
              typeof payload.preview === "string" ? payload.preview : undefined,
            ts,
          });
          break;
        }
        case "approval.request": {
          const requestId =
            asString(payload.request_id) ??
            asString(payload.id) ??
            `hermes-approval-${seqCandidate ?? ++toolSeq}`;
          const command = asString(payload.command);
          const toolName =
            asString(payload.tool) ?? asString(payload.tool_name) ?? "exec";
          const title =
            asString(payload.title) ??
            (command ? `Run command: ${command}` : "Hermes approval requested");
          onEvent({
            type: "status",
            status: "waiting_permission",
            label: title,
            ts,
          });
          onEvent({
            type: "permission.requested",
            requestId,
            toolName,
            kind: inferPermissionKind(payload),
            title,
            command,
            filePath: asString(payload.file_path) ?? asString(payload.path),
            rawInput: payload,
            options: mapHermesApprovalChoices(payload.choices),
            ts,
          });
          break;
        }
        case "approval.responded": {
          onEvent({
            type: "status",
            status: "running",
            label: "Approval resolved",
            ts,
          });
          break;
        }
        case "run.steered": {
          onEvent({
            type: "status",
            status: "running",
            label: "Steered",
            ts,
          });
          break;
        }
        case "run.completed": {
          const usageEvent = parseUsageEvent(payload.usage, runtimeModel, ts);
          if (usageEvent) {
            onEvent(usageEvent);
          }
          onEvent({
            type: "run.terminal",
            outcome: "completed",
            summary:
              typeof payload.output === "string" ? payload.output : undefined,
            ts,
          });
          terminalEmitted = true;
          break;
        }
        case "run.failed": {
          onEvent({
            type: "run.terminal",
            outcome: "failed",
            error:
              asString(payload.error) ??
              asString(payload.turn_exit_reason) ??
              "Hermes run failed",
            summary:
              typeof payload.output === "string" ? payload.output : undefined,
            ts,
          });
          terminalEmitted = true;
          break;
        }
        case "run.cancelled":
        case "run.interrupted": {
          onEvent({
            type: "run.terminal",
            outcome: "cancelled",
            error: asString(payload.error),
            ts,
          });
          terminalEmitted = true;
          break;
        }
        default: {
          if (eventName.startsWith("subagent.")) {
            const callId =
              asString(payload.subagent_id) ??
              asString(payload.delegation_id) ??
              asString(payload.child_session_id) ??
              `hermes-subagent-${seqCandidate ?? ++toolSeq}`;
            const subStatus = asString(payload.status)?.toLowerCase();
            let phase: "started" | "updated" | "completed" | "failed";
            if (
              eventName === "subagent.start" ||
              eventName === "subagent.started"
            ) {
              phase = "started";
            } else if (
              eventName === "subagent.complete" ||
              eventName === "subagent.completed"
            ) {
              phase =
                subStatus === "failed" || subStatus === "error"
                  ? "failed"
                  : "completed";
            } else if (
              eventName === "subagent.failed" ||
              eventName === "subagent.error"
            ) {
              phase = "failed";
            } else {
              phase = "updated";
            }
            const inputPayload: Record<string, unknown> = {};
            for (const key of [
              "goal",
              "model",
              "depth",
              "task_count",
              "task_index",
              "child_session_id",
              "preview",
            ]) {
              if (payload[key] !== undefined) {
                inputPayload[key] = payload[key];
              }
            }
            const output =
              asString(payload.summary) ??
              asString(payload.output_tail) ??
              asString(payload.preview);
            onEvent({
              type: "tool.activity",
              callId,
              name: asString(payload.tool) ?? "subagent",
              kind: "subagent",
              phase,
              input:
                phase === "started" && Object.keys(inputPayload).length > 0
                  ? inputPayload
                  : undefined,
              output: phase !== "started" ? output : undefined,
              ts,
            });
          }
          break;
        }
      }
    };

    const pollRunStatus = async (): Promise<
      "terminal" | "active" | "unavailable"
    > => {
      try {
        const res = await fetchFn(statusUrl, {
          method: "GET",
          headers: buildHeaders(ctx, token, { Accept: "application/json" }),
          signal,
        });
        if (res.status === 401 || res.status === 403) {
          const detail = await readErrorBody(res);
          throw new HermesDriverError(
            `${profileAuthInstructions(profile)} (${detail})`,
            { status: res.status, code: "needs_auth" },
          );
        }
        if (!res.ok) {
          return "unavailable";
        }
        trackSessionRotation(res.headers.get("X-Hermes-Session-Id"));
        const raw = (await res.json()) as unknown;
        if (!isRecord(raw)) return "unavailable";
        const runtime = isRecord(raw.runtime) ? raw.runtime : undefined;
        const model = runtime ? asString(runtime.model) : asString(raw.model);
        trackSessionRotation(asString(raw.session_id), model);
        const status = asString(raw.status);
        const ts = Date.now();
        if (status === "completed") {
          const usageEvent = parseUsageEvent(raw.usage, model, ts);
          if (usageEvent) onEvent(usageEvent);
          onEvent({
            type: "run.terminal",
            outcome: "completed",
            summary: typeof raw.output === "string" ? raw.output : undefined,
            ts,
          });
          terminalEmitted = true;
          return "terminal";
        }
        if (status === "failed") {
          onEvent({
            type: "run.terminal",
            outcome: "failed",
            error: asString(raw.error) ?? "Hermes run failed",
            summary: typeof raw.output === "string" ? raw.output : undefined,
            ts,
          });
          terminalEmitted = true;
          return "terminal";
        }
        if (status === "cancelled" || status === "interrupted") {
          onEvent({
            type: "run.terminal",
            outcome: "cancelled",
            error: asString(raw.error),
            ts,
          });
          terminalEmitted = true;
          return "terminal";
        }
        return "active";
      } catch (err) {
        if (err instanceof HermesDriverError && err.code === "needs_auth") {
          throw err;
        }
        return "unavailable";
      }
    };

    while (!signal.aborted && !terminalEmitted) {
      const reqHeaders = buildHeaders(ctx, token, {
        Accept: "text/event-stream",
        ...(lastCursor !== undefined ? { "Last-Event-ID": lastCursor } : {}),
      });

      let res: Response;
      try {
        res = await fetchFn(eventsUrl, {
          method: "GET",
          headers: reqHeaders,
          signal,
        });
      } catch (err) {
        if (signal.aborted) return;
        consecutiveErrors += 1;
        const polled = await pollRunStatus();
        if (polled === "terminal") return;
        if (consecutiveErrors > this.maxReconnectAttempts) {
          throw new HermesDriverError(
            `Hermes SSE stream disconnected after ${consecutiveErrors} attempts: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        await sleepWithAbort(this.reconnectDelayMs * consecutiveErrors, signal);
        continue;
      }

      if (res.status === 401 || res.status === 403) {
        const detail = await readErrorBody(res);
        throw new HermesDriverError(
          `${profileAuthInstructions(profile)} (${detail})`,
          { status: res.status, code: "needs_auth" },
        );
      }

      if (!res.ok) {
        const polled = await pollRunStatus();
        if (polled === "terminal") return;
        const detail = await readErrorBody(res);
        throw new HermesDriverError(
          `Hermes GET /v1/runs/${ref.externalRunId}/events failed (HTTP ${res.status}): ${detail}`,
          { status: res.status },
        );
      }

      trackSessionRotation(res.headers.get("X-Hermes-Session-Id"));

      let receivedFrameThisAttempt = false;
      if (res.body) {
        try {
          for await (const frame of readSseFrames(res.body, signal)) {
            if (signal.aborted) return;
            const rawData = frame.data.trim();
            if (!rawData || rawData === "[DONE]") {
              continue;
            }
            let parsed: unknown;
            try {
              parsed = JSON.parse(rawData);
            } catch {
              continue;
            }
            if (!isRecord(parsed)) continue;
            const eventName = asString(parsed.event) ?? frame.event ?? "";
            if (!eventName) continue;
            receivedFrameThisAttempt = true;
            consecutiveErrors = 0;
            handleParsedEvent(eventName, parsed, frame.id);
            if (terminalEmitted) {
              return;
            }
          }
        } catch (err) {
          if (signal.aborted) return;
          consecutiveErrors += 1;
          if (consecutiveErrors > this.maxReconnectAttempts) {
            throw new HermesDriverError(
              `Hermes SSE stream read failed: ${err instanceof Error ? err.message : String(err)}`,
              { code: "sse_read_failed" },
            );
          }
          await sleepWithAbort(this.reconnectDelayMs, signal);
          continue;
        }
      }

      if (signal.aborted || terminalEmitted) {
        return;
      }

      // Stream ended without a terminal event; check durable run status before reconnecting.
      const polled = await pollRunStatus();
      if (polled === "terminal" || signal.aborted) {
        return;
      }

      consecutiveErrors = receivedFrameThisAttempt ? 1 : consecutiveErrors + 1;
      if (consecutiveErrors > this.maxReconnectAttempts) {
        throw new HermesDriverError(
          `Hermes SSE stream for run ${ref.externalRunId} ended without a terminal event after ${this.maxReconnectAttempts} reconnect attempts.`,
          { code: "sse_disconnected" },
        );
      }
      await sleepWithAbort(this.reconnectDelayMs, signal);
    }
  }

  async steerRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    instruction: string,
    _mode?: "auto" | "steer" | "follow_up",
  ): Promise<void> {
    const profile = validateHermesProfile(ctx.remoteConfig?.profile);
    const token = getBearerToken(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;
    const url = buildHermesUrl(
      ctx.endpointUrl,
      `/v1/runs/${encodeURIComponent(ref.externalRunId)}/steer`,
      profile,
    );

    const res = await fetchFn(url, {
      method: "POST",
      headers: buildHeaders(ctx, token, {
        "Content-Type": "application/json",
        Accept: "application/json",
      }),
      body: JSON.stringify({ input: instruction }),
    });

    if (!res.ok) {
      const detail = await readErrorBody(res);
      throw new HermesDriverError(
        `Hermes POST /v1/runs/${ref.externalRunId}/steer failed (HTTP ${res.status}): ${detail}`,
        { status: res.status },
      );
    }
  }

  async resolvePermission(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
    requestId: string,
    reply: PermissionReply,
  ): Promise<void> {
    const profile = validateHermesProfile(ctx.remoteConfig?.profile);
    const token = getBearerToken(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;
    const url = buildHermesUrl(
      ctx.endpointUrl,
      `/v1/runs/${encodeURIComponent(ref.externalRunId)}/approval`,
      profile,
    );

    const choice = mapPermissionReplyToHermesChoice(reply);
    const body: Record<string, unknown> = { choice };
    if (requestId) {
      body.request_id = requestId;
    }

    const res = await fetchFn(url, {
      method: "POST",
      headers: buildHeaders(ctx, token, {
        "Content-Type": "application/json",
        Accept: "application/json",
      }),
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const detail = await readErrorBody(res);
      throw new HermesDriverError(
        `Hermes POST /v1/runs/${ref.externalRunId}/approval failed (HTTP ${res.status}): ${detail}`,
        { status: res.status },
      );
    }
  }

  async cancelRun(
    ctx: DriverConnectionContext,
    ref: { externalSessionId: string; externalRunId: string },
  ): Promise<void> {
    const profile = validateHermesProfile(ctx.remoteConfig?.profile);
    const token = getBearerToken(ctx);
    const fetchFn = ctx.fetchFn ?? fetch;
    const url = buildHermesUrl(
      ctx.endpointUrl,
      `/v1/runs/${encodeURIComponent(ref.externalRunId)}/stop`,
      profile,
    );

    const res = await fetchFn(url, {
      method: "POST",
      headers: buildHeaders(ctx, token, {
        Accept: "application/json",
      }),
    });

    if (!res.ok) {
      const detail = await readErrorBody(res);
      throw new HermesDriverError(
        `Hermes POST /v1/runs/${ref.externalRunId}/stop failed (HTTP ${res.status}): ${detail}`,
        { status: res.status },
      );
    }
  }
}

export function createHermesGatewayDriver(
  opts?: HermesDriverOptions,
): HermesGatewayDriver {
  return new HermesGatewayDriver(opts);
}

export const hermesGatewayDriver = new HermesGatewayDriver();
