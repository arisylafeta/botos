import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "@/lib/chat/types";
import { client, tryClient } from "@/lib/client";
import type {
  BackgroundAgent,
  BackgroundAgentBotGrant,
  BackgroundAgentSession,
  BackgroundAgentSessionDetail,
  BackgroundAgentSessionsResponse,
  BackgroundAgentsListResponse,
  CreateBackgroundAgentInput,
  DetectedLocalAgent,
  DriverProbeResult,
  ProbeDraftInput,
  RegistryImportResponse,
  RegistryListResponse,
  SessionActionInput,
  UpdateBackgroundAgentInput,
} from "./types";

const BASE = "/api/background-agents";

const MUTATION_HEADERS: Record<string, string> = {
  [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
};

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Lists connected Background Agents (plus optional catalog & detected local binaries).
 * Gracefully returns empty lists if the backend returns 404 (feature flag off / pre-rollout)
 * or empty JSON payloads so the UI never hard-crashes.
 */
export async function listBackgroundAgents(
  options: {
    includeCatalog?: boolean;
    includeDetected?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<BackgroundAgentsListResponse> {
  const includes: string[] = [];
  if (options.includeCatalog) includes.push("catalog");
  if (options.includeDetected) includes.push("detected");
  const query = includes.length > 0 ? `?include=${includes.join(",")}` : "";

  const response = await tryClient(`${BASE}${query}`, {
    signal: options.signal,
  });
  if (response.status === 404) {
    return { agents: [], catalog: [], detected: [] };
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    throw new Error(
      typeof body?.error === "string"
        ? body.error
        : "Couldn't load your Background Agents.",
    );
  }
  const raw = (await response.json().catch(() => null)) as unknown;
  if (!isObject(raw)) {
    return { agents: [], catalog: [], detected: [] };
  }
  return {
    agents: Array.isArray(raw.agents) ? (raw.agents as BackgroundAgent[]) : [],
    catalog: Array.isArray(raw.catalog)
      ? (raw.catalog as BackgroundAgentsListResponse["catalog"])
      : undefined,
    detected: Array.isArray(raw.detected)
      ? (raw.detected as DetectedLocalAgent[])
      : undefined,
  };
}

export async function getBackgroundAgent(
  id: string,
  signal?: AbortSignal,
): Promise<BackgroundAgent> {
  return client<BackgroundAgent>(`${BASE}/${encodeURIComponent(id)}`, "agent", {
    fallback: "Couldn't load that Background Agent.",
    signal,
  });
}

export async function createBackgroundAgent(
  input: CreateBackgroundAgentInput,
): Promise<{
  agent: BackgroundAgent;
  callbackToken?: string | null;
}> {
  const response = await client(BASE, {
    method: "POST",
    headers: MUTATION_HEADERS,
    body: input,
    fallback: "Couldn't connect that Background Agent.",
  });
  const data = (await response.json()) as {
    agent?: BackgroundAgent;
    callbackToken?: string | null;
  };
  if (data.agent) {
    return { agent: data.agent, callbackToken: data.callbackToken };
  }
  return { agent: data as unknown as BackgroundAgent };
}

export async function updateBackgroundAgent(
  id: string,
  input: UpdateBackgroundAgentInput,
): Promise<BackgroundAgent> {
  return client<BackgroundAgent>(`${BASE}/${encodeURIComponent(id)}`, "agent", {
    method: "PATCH",
    headers: MUTATION_HEADERS,
    body: input,
    fallback: "Couldn't update that Background Agent.",
  });
}

export async function deleteBackgroundAgent(
  id: string,
): Promise<{ deleted: boolean; id: string }> {
  const response = await client(`${BASE}/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: MUTATION_HEADERS,
    fallback: "Couldn't disconnect that Background Agent.",
  });
  const body = (await response.json().catch(() => null)) as {
    deleted?: boolean;
    id?: string;
  } | null;
  return { deleted: body?.deleted ?? true, id: body?.id ?? id };
}

/**
 * Live connectivity / handshake probe for a saved Background Agent (`POST /:id/probe`).
 */
export async function probeBackgroundAgent(
  id: string,
): Promise<DriverProbeResult> {
  const encodedId = encodeURIComponent(id);
  const response = await tryClient(`${BASE}/${encodedId}/probe`, {
    method: "POST",
    headers: MUTATION_HEADERS,
  });
  // Support Slice 1/§7 alias `/:id/test` transparently if `/:id/probe` returns 404.
  const finalResponse =
    response.status === 404
      ? await client(`${BASE}/${encodedId}/test`, {
          method: "POST",
          headers: MUTATION_HEADERS,
          fallback: "Couldn't test that Background Agent.",
        })
      : response;

  if (!finalResponse.ok) {
    const body = (await finalResponse.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    throw new Error(
      typeof body?.error === "string"
        ? body.error
        : "Couldn't test that Background Agent.",
    );
  }
  const raw = (await finalResponse.json().catch(() => null)) as unknown;
  if (isObject(raw) && isObject(raw.probe)) {
    return raw.probe as unknown as DriverProbeResult;
  }
  if (isObject(raw)) {
    return raw as unknown as DriverProbeResult;
  }
  return { ok: false, status: "error", error: "Unexpected probe response." };
}

/**
 * Pre-save live connectivity handshake (`POST /api/background-agents/probe`).
 */
export async function probeDraftBackgroundAgent(
  input: ProbeDraftInput,
): Promise<DriverProbeResult> {
  const response = await client(`${BASE}/probe`, {
    method: "POST",
    headers: MUTATION_HEADERS,
    body: input,
    fallback: "Couldn't reach that Background Agent.",
  });
  const raw = (await response.json().catch(() => null)) as unknown;
  if (isObject(raw) && isObject(raw.probe)) {
    return raw.probe as unknown as DriverProbeResult;
  }
  if (isObject(raw)) {
    return raw as unknown as DriverProbeResult;
  }
  return { ok: false, status: "error", error: "Unexpected probe response." };
}

export async function listAgentGrants(
  id: string,
  signal?: AbortSignal,
): Promise<BackgroundAgentBotGrant[]> {
  const response = await tryClient(`${BASE}/${encodeURIComponent(id)}/grants`, {
    signal,
  });
  if (response.status === 404) return [];
  if (!response.ok) {
    throw new Error("Couldn't load Bot grants for that Background Agent.");
  }
  const raw = (await response.json().catch(() => null)) as {
    grants?: unknown;
  } | null;
  return Array.isArray(raw?.grants)
    ? (raw.grants as BackgroundAgentBotGrant[])
    : [];
}

export async function grantBotBackgroundAgent(
  backgroundAgentId: string,
  botId: string,
  options?: { policy?: "auto" | "ask" },
): Promise<{ granted: boolean; grant?: BackgroundAgentBotGrant }> {
  const response = await client(
    `${BASE}/${encodeURIComponent(backgroundAgentId)}/grants/${encodeURIComponent(botId)}`,
    {
      method: "PUT",
      headers: MUTATION_HEADERS,
      ...(options ? { body: options } : {}),
      fallback: "Couldn't grant that Bot access.",
    },
  );
  return (await response.json().catch(() => ({ granted: true }))) as {
    granted: boolean;
    grant?: BackgroundAgentBotGrant;
  };
}

export async function revokeBotBackgroundAgent(
  backgroundAgentId: string,
  botId: string,
): Promise<{ revoked: boolean }> {
  const response = await client(
    `${BASE}/${encodeURIComponent(backgroundAgentId)}/grants/${encodeURIComponent(botId)}`,
    {
      method: "DELETE",
      headers: MUTATION_HEADERS,
      fallback: "Couldn't revoke that Bot's access.",
    },
  );
  return (await response.json().catch(() => ({ revoked: true }))) as {
    revoked: boolean;
  };
}

export async function listBotBackgroundAgents(
  botId: string,
  signal?: AbortSignal,
): Promise<BackgroundAgent[]> {
  const response = await tryClient(
    `/api/bots/${encodeURIComponent(botId)}/background-agents`,
    { signal },
  );
  if (response.status === 404) return [];
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    throw new Error(
      typeof body?.error === "string"
        ? body.error
        : "Couldn't load Background Agents for this Bot.",
    );
  }
  const raw = (await response.json().catch(() => null)) as {
    agents?: unknown;
  } | null;
  return Array.isArray(raw?.agents) ? (raw.agents as BackgroundAgent[]) : [];
}

export async function replaceBotBackgroundAgents(
  botId: string,
  backgroundAgentIds: string[],
): Promise<BackgroundAgent[]> {
  return client<BackgroundAgent[]>(
    `/api/bots/${encodeURIComponent(botId)}/background-agents`,
    "agents",
    {
      method: "PUT",
      headers: MUTATION_HEADERS,
      body: { backgroundAgentIds },
      fallback: "Couldn't update Background Agent access for this Bot.",
    },
  );
}

export interface RotateBackgroundAgentTokenResult {
  token?: string;
  callbackToken?: string;
  webhookSecret?: string;
  issuedAt?: string;
  revoked?: boolean;
}

export async function rotateBackgroundAgentToken(
  id: string,
  input: {
    action: "rotate" | "revoke";
    target: "callback_token" | "webhook_secret";
  },
): Promise<RotateBackgroundAgentTokenResult> {
  const response = await client(`${BASE}/${encodeURIComponent(id)}/token`, {
    method: "POST",
    headers: MUTATION_HEADERS,
    body: input,
    fallback: "Couldn't update that Background Agent token.",
  });
  const raw = (await response.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!raw || typeof raw !== "object") return {};
  const callbackToken =
    typeof raw.callbackToken === "string" ? raw.callbackToken : undefined;
  const webhookSecret =
    typeof raw.webhookSecret === "string" ? raw.webhookSecret : undefined;
  const token =
    typeof raw.token === "string"
      ? raw.token
      : (callbackToken ?? webhookSecret);
  const issuedAt = typeof raw.issuedAt === "string" ? raw.issuedAt : undefined;
  const revoked = typeof raw.revoked === "boolean" ? raw.revoked : undefined;
  return {
    ...(token !== undefined ? { token } : {}),
    ...(callbackToken !== undefined ? { callbackToken } : {}),
    ...(webhookSecret !== undefined ? { webhookSecret } : {}),
    ...(issuedAt !== undefined ? { issuedAt } : {}),
    ...(revoked !== undefined ? { revoked } : {}),
  };
}

export async function listBackgroundAgentRegistry(
  signal?: AbortSignal,
): Promise<RegistryListResponse> {
  const response = await tryClient(`${BASE}/registry`, { signal });
  if (response.status === 404) {
    return { schemaVersion: 1, count: 0, manifests: [] };
  }
  if (!response.ok) {
    throw new Error("Couldn't load the Background Agent registry.");
  }
  const raw = (await response.json().catch(() => null)) as unknown;
  if (!isObject(raw) || !Array.isArray(raw.manifests)) {
    return { schemaVersion: 1, count: 0, manifests: [] };
  }
  return {
    schemaVersion: 1,
    count: typeof raw.count === "number" ? raw.count : raw.manifests.length,
    manifests: raw.manifests as RegistryListResponse["manifests"],
  };
}

export async function importBackgroundAgentRegistry(input: {
  url?: string;
  agentId?: string;
  manifest?: unknown;
}): Promise<RegistryImportResponse> {
  const response = await client(`${BASE}/registry/import`, {
    method: "POST",
    headers: MUTATION_HEADERS,
    body: input,
    fallback: "Couldn't import that manifest.",
  });
  return (await response.json()) as RegistryImportResponse;
}

function normalizeDetectedLocalResponse(raw: unknown): {
  detected: DetectedLocalAgent[];
  scope?: "local_host" | "desktop_only";
  cached?: boolean;
  scannedAt?: string | null;
} {
  if (!isObject(raw)) return { detected: [] };
  const list = Array.isArray(raw.detected)
    ? raw.detected
    : Array.isArray(raw.binaries)
      ? raw.binaries
      : [];
  const scope =
    raw.scope === "local_host" || raw.scope === "desktop_only"
      ? raw.scope
      : undefined;
  const cached = typeof raw.cached === "boolean" ? raw.cached : undefined;
  const scannedAt =
    typeof raw.scannedAt === "string" || raw.scannedAt === null
      ? raw.scannedAt
      : undefined;
  return {
    detected: list as DetectedLocalAgent[],
    ...(scope !== undefined ? { scope } : {}),
    ...(cached !== undefined ? { cached } : {}),
    ...(scannedAt !== undefined ? { scannedAt } : {}),
  };
}

function normalizeSession(raw: unknown): BackgroundAgentSession {
  if (!isObject(raw)) return raw as BackgroundAgentSession;
  const agentName =
    typeof raw.backgroundAgentName === "string" && raw.backgroundAgentName
      ? raw.backgroundAgentName
      : typeof raw.agentName === "string" && raw.agentName
        ? raw.agentName
        : "Background Agent";
  const botId = typeof raw.botId === "string" ? raw.botId : "";
  const botName =
    typeof raw.botName === "string" && raw.botName ? raw.botName : botId;
  const startedAt =
    typeof raw.startedAt === "string" && raw.startedAt
      ? raw.startedAt
      : typeof raw.createdAt === "string"
        ? raw.createdAt
        : new Date().toISOString();
  return {
    ...(raw as unknown as BackgroundAgentSession),
    backgroundAgentName: agentName,
    botName,
    startedAt,
  };
}

/**
 * Reads cached locally installed Background Agent CLIs (`GET /api/background-agents/detect-local`).
 */
export async function getDetectedLocalBackgroundAgents(
  signal?: AbortSignal,
): Promise<{
  detected: DetectedLocalAgent[];
  scope?: "local_host" | "desktop_only";
  cached?: boolean;
  scannedAt?: string | null;
}> {
  const response = await tryClient(`${BASE}/detect-local`, {
    method: "GET",
    signal,
  });
  if (response.status === 404) {
    return { detected: [] };
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    throw new Error(
      typeof body?.error === "string"
        ? body.error
        : "Couldn't load local Background Agent binaries.",
    );
  }
  const raw = (await response.json().catch(() => null)) as unknown;
  return normalizeDetectedLocalResponse(raw);
}

/**
 * Triggers a fresh local CLI rescan (`POST /api/background-agents/detect-local`).
 */
export async function detectLocalBackgroundAgents(
  signal?: AbortSignal,
): Promise<{
  detected: DetectedLocalAgent[];
  scope?: "local_host" | "desktop_only";
  cached?: boolean;
  scannedAt?: string | null;
}> {
  const response = await tryClient(`${BASE}/detect-local`, {
    method: "POST",
    headers: MUTATION_HEADERS,
    signal,
  });
  if (response.status === 404) {
    return { detected: [] };
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    throw new Error(
      typeof body?.error === "string"
        ? body.error
        : "Couldn't scan local Background Agent binaries.",
    );
  }
  const raw = (await response.json().catch(() => null)) as unknown;
  return normalizeDetectedLocalResponse(raw);
}

export async function listBackgroundAgentSessions(
  options: {
    botId?: string;
    backgroundAgentId?: string;
    status?: string;
    limit?: number;
    signal?: AbortSignal;
  } = {},
): Promise<BackgroundAgentSessionsResponse> {
  const params = new URLSearchParams();
  if (options.botId) params.set("botId", options.botId);
  if (options.backgroundAgentId) {
    params.set("backgroundAgentId", options.backgroundAgentId);
  }
  if (options.status) params.set("status", options.status);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  const query = params.toString();

  const response = await tryClient(
    `${BASE}/sessions${query ? `?${query}` : ""}`,
    { signal: options.signal },
  );
  if (response.status === 404) {
    return {
      sessions: [],
      counts: { needsDecision: 0, running: 0, completed: 0, total: 0 },
    };
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    throw new Error(
      typeof body?.error === "string"
        ? body.error
        : "Couldn't load Background Agent runs.",
    );
  }
  const raw = (await response.json().catch(() => null)) as unknown;
  if (!isObject(raw)) {
    return {
      sessions: [],
      counts: { needsDecision: 0, running: 0, completed: 0, total: 0 },
    };
  }
  const sessions = Array.isArray(raw.sessions)
    ? raw.sessions.map(normalizeSession)
    : [];
  return {
    sessions,
    counts: isObject(raw.counts)
      ? (raw.counts as BackgroundAgentSessionsResponse["counts"])
      : undefined,
  };
}

export async function getBackgroundAgentSession(
  sessionId: string,
  signal?: AbortSignal,
): Promise<BackgroundAgentSessionDetail> {
  const response = await client(
    `${BASE}/sessions/${encodeURIComponent(sessionId)}`,
    {
      fallback: "Couldn't load that Background Agent session.",
      signal,
    },
  );
  const raw = (await response.json()) as {
    session: unknown;
    runs?: BackgroundAgentSessionDetail["runs"];
    messages?: BackgroundAgentSessionDetail["messages"];
  };
  return {
    session: normalizeSession(raw.session),
    ...(Array.isArray(raw.runs) ? { runs: raw.runs } : {}),
    messages: Array.isArray(raw.messages) ? raw.messages : [],
  };
}

export async function sendBackgroundAgentSessionAction(
  sessionId: string,
  input: SessionActionInput,
): Promise<{ ok: boolean; session?: BackgroundAgentSession }> {
  const response = await client(
    `${BASE}/sessions/${encodeURIComponent(sessionId)}/action`,
    {
      method: "POST",
      headers: MUTATION_HEADERS,
      body: input,
      fallback: "Couldn't apply that action to the background run.",
    },
  );
  const raw = (await response.json().catch(() => null)) as {
    ok?: boolean;
    session?: BackgroundAgentSession;
  } | null;
  return {
    ok: raw?.ok ?? true,
    session: raw?.session,
  };
}

export function backgroundAgentsStreamUrl(): string {
  return `${BASE}/stream`;
}

/**
 * Builds the real Supabots MCP callback URL for a connected Background Agent.
 */
export function mcpCallbackUrl(agentId: string): string {
  const origin =
    typeof window !== "undefined" &&
    window.location?.origin &&
    window.location.origin !== "null"
      ? window.location.origin
      : "https://supabots.example.com";
  return `${origin}${BASE}/mcp/connections/${encodeURIComponent(agentId)}`;
}
