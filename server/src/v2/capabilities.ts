import { Hono } from "hono";
import {
  CAPABILITIES,
  CAPABILITY_LABELS,
  DEFAULT_CAPABILITIES,
  isCapability,
} from "../admin/capabilities";
import { DEFAULT_ACTION_POLICY } from "../computer/policy-store";
import {
  isUnmounted,
  notAvailable,
  readJson,
  relay,
  requireAdmin,
  seg,
} from "./extension-kit";
import {
  delegateV1,
  problem,
  resolvePersonId,
  toProblemResponse,
  type V2Context,
  type V2Deps,
  type V2Variables,
} from "./org";

/*
 * `/api/v2` Capabilities, Approvals, Approval rules, Boundaries and Network policies (T5).
 *
 * Thin adapters over the v1 domain routes:
 * - permission switches  → `/api/admin/enterprise` (+ `/capabilities/{translate,preview,batch}`, `/me`)
 * - network policies     → `/api/admin/enterprise` (`network`), `/api/admin/enterprise/network/*`
 * - boundaries           → `/api/computers/policy`, `/policy-translate`, `/policy-dry-run`
 * - approvals & rules    → `/api/approvals/*`, `/api/approvals/team/rules/*`
 *
 * v1 speaks of the member role as `user`; v2 says `member`. The mapping lives here and nowhere else.
 */

// ── Shared mapping ───────────────────────────────────────────────────────────

const toV2Role = (role: string) => (role === "user" ? "member" : role);
const toV1Role = (role: string) => (role === "member" ? "user" : role);

type ScopeChange = {
  scopeKind?: string;
  scopeId?: string;
  capability?: string;
  allowed?: boolean | null;
  [key: string]: unknown;
};

/** A v2 change on its way to v1: a role's `member` is v1's `user`. */
function changeToV1(change: ScopeChange): ScopeChange {
  if (change?.scopeKind === "role" && typeof change.scopeId === "string") {
    return { ...change, scopeId: toV1Role(change.scopeId) };
  }
  return change;
}

/** A v1 change on its way back: v1's `user` role is v2's `member`, and the organization has no id. */
function changeToV2(change: ScopeChange): ScopeChange {
  if (change?.scopeKind === "role" && typeof change.scopeId === "string") {
    return { ...change, scopeId: toV2Role(change.scopeId) };
  }
  if (change?.scopeKind === "organization") {
    const { scopeId: _scopeId, ...rest } = change;
    return rest;
  }
  return change;
}

function changesBodyToV1(body: unknown): unknown {
  if (!body || typeof body !== "object") return body;
  const record = body as { changes?: unknown };
  if (!Array.isArray(record.changes)) return body;
  return {
    ...record,
    changes: record.changes.map((change) => changeToV1(change as ScopeChange)),
  };
}

type V1CapabilityRow = {
  capability: string;
  title: string;
  description: string;
  default: boolean;
  organization: boolean | null;
  roles: Record<string, boolean>;
  groups: Record<string, boolean>;
};

function mapCapabilityRow(row: V1CapabilityRow) {
  const roles: Record<string, boolean> = {};
  for (const [role, allowed] of Object.entries(row.roles ?? {})) {
    roles[toV2Role(role)] = allowed;
  }
  return {
    id: row.capability,
    title: row.title,
    description: row.description,
    default: row.default,
    organization: row.organization ?? null,
    roles,
    groups: row.groups ?? {},
  };
}

/** Every switch at its default: what a deployment that keeps no switches answers. */
function defaultCapabilityRows(): V1CapabilityRow[] {
  return CAPABILITIES.map((capability) => ({
    capability,
    ...CAPABILITY_LABELS[capability],
    default: DEFAULT_CAPABILITIES[capability],
    organization: null,
    roles: {},
    groups: {},
  }));
}

type V1NetworkPolicy = {
  scopeKind: string;
  scopeId: string;
  mode: string;
  rules: unknown[];
  locked: boolean;
  updatedBy: string | null;
  updatedAt: string;
};

type V1EnterpriseOverview = {
  capabilities?: V1CapabilityRow[];
  network?: V1NetworkPolicy[];
};

const networkPolicyId = (row: { scopeKind: string; scopeId: string }) =>
  row.scopeKind === "organization"
    ? "organization"
    : `${row.scopeKind}:${row.scopeId}`;

function mapNetworkPolicy(row: V1NetworkPolicy) {
  return {
    id: networkPolicyId(row),
    scopeKind: row.scopeKind,
    scopeId: row.scopeId ?? "",
    mode: row.mode,
    rules: row.rules ?? [],
    locked: Boolean(row.locked),
    updatedBy: row.updatedBy ?? null,
    updatedAt: row.updatedAt,
  };
}

/** `organization`, `group:<name>` or `team:<id>` → the v1 scope, or null when it names nothing. */
function parseNetworkPolicyId(
  id: string,
): { scopeKind: "organization" | "group" | "team"; scopeId: string } | null {
  if (id === "organization") return { scopeKind: "organization", scopeId: "" };
  const match = /^(group|team):(.+)$/.exec(id);
  if (!match?.[1] || !match[2]?.trim()) return null;
  return { scopeKind: match[1] as "group" | "team", scopeId: match[2] };
}

/**
 * Reads the enterprise overview (`GET /api/admin/enterprise`). `null` when this deployment keeps no
 * enterprise controls (v1 answers 503, or the personal edition has no such route).
 */
async function readEnterprise(
  context: V2Context,
  deps: V2Deps,
): Promise<
  | { ok: true; data: V1EnterpriseOverview | null }
  | { ok: false; response: Response }
> {
  const response = await delegateV1(context, deps, "/api/admin/enterprise", {
    method: "GET",
  });
  if (response.status === 503 || isUnmounted(response)) {
    return { ok: true, data: null };
  }
  if (response.status >= 400) {
    return { ok: false, response: await toProblemResponse(context, response) };
  }
  return {
    ok: true,
    data: (await response.json().catch(() => null)) as V1EnterpriseOverview,
  };
}

// ── Approvals inbox ──────────────────────────────────────────────────────────

type V1Rule = {
  id: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  behaviour: string;
  account?: string | null;
  kind?: string | null;
  createdBy?: string | null;
  revokedAt?: string | null;
  createdAt: string;
};

type V1Inbox = {
  enabled?: boolean;
  requests?: Array<Record<string, unknown> & { id: string }>;
  rules?: V1Rule[];
  teamRules?: V1Rule[];
  conversationGrants?: unknown[];
  preferences?: { enabled: boolean; autoReview: boolean; hostCommands: string };
  team?: Record<string, unknown>;
  hostCommands?: string;
  questions?: unknown[];
};

const DEFAULT_TEAM_SETTINGS = {
  enforceAutoReview: false,
  customRulesEnabled: true,
  hostCommandsCap: "allow",
  actionKinds: {},
};

const EMPTY_INBOX: V1Inbox = {
  enabled: false,
  requests: [],
  rules: [],
  teamRules: [],
  conversationGrants: [],
  questions: [],
};

/** The caller's approvals inbox (`GET /api/approvals`), empty where approvals are not configured. */
async function readInbox(
  context: V2Context,
  deps: V2Deps,
): Promise<{ ok: true; data: V1Inbox } | { ok: false; response: Response }> {
  const response = await delegateV1(context, deps, "/api/approvals", {
    method: "GET",
  });
  if (isUnmounted(response)) return { ok: true, data: EMPTY_INBOX };
  if (response.status >= 400) {
    return { ok: false, response: await toProblemResponse(context, response) };
  }
  return {
    ok: true,
    data: ((await response.json().catch(() => null)) as V1Inbox) ?? EMPTY_INBOX,
  };
}

function mapPersonRule(rule: V1Rule) {
  return {
    id: rule.id,
    botId: rule.botId,
    toolRef: rule.toolRef,
    effect: rule.effect,
    scope: rule.scope,
    behaviour: rule.behaviour,
    account: rule.account ?? null,
    kind: rule.kind ?? null,
    createdAt: rule.createdAt,
  };
}

function mapTeamRule(rule: V1Rule) {
  return {
    id: rule.id,
    botId: rule.botId,
    toolRef: rule.toolRef,
    effect: rule.effect,
    scope: rule.scope,
    behaviour: rule.behaviour,
    createdBy: rule.createdBy ?? null,
    createdAt: rule.createdAt,
  };
}

function mapPreferences(inbox: V1Inbox) {
  const preferences = inbox.preferences;
  const hostCommands = preferences?.hostCommands ?? "ask";
  return {
    enabled: preferences?.enabled ?? inbox.enabled ?? false,
    autoReview: preferences?.autoReview ?? false,
    hostCommands,
    effectiveHostCommands: inbox.hostCommands ?? hostCommands,
  };
}

const approvalsUnavailable = (context: V2Context) =>
  notAvailable(
    context,
    "Approvals aren't available on this server.",
    "approvals_unavailable",
    503,
  );

const computersUnavailable = (context: V2Context) =>
  notAvailable(
    context,
    "Boundaries need a computer, and this server has none set up.",
    "computers_unavailable",
    503,
  );

const enterpriseUnavailable = (context: V2Context) =>
  notAvailable(
    context,
    "Admin settings aren't available on this server.",
    "admin_settings_unavailable",
    503,
  );

/** `/people/:personId/...` that only the person themselves may use. */
function self(context: V2Context): Response | null {
  const resolved = resolvePersonId(
    context,
    context.req.param("personId") ?? "",
    {
      selfOnly: true,
    },
  );
  return resolved.ok ? null : resolved.response;
}

export function createV2CapabilityRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // ── Capabilities ───────────────────────────────────────────────────────────

  // GET /capabilities
  routes.get("/capabilities", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can read the permission switches.",
    );
    if (denied) return denied;
    const overview = await readEnterprise(c, deps);
    if (!overview.ok) return overview.response;
    const rows = overview.data?.capabilities ?? defaultCapabilityRows();
    return c.json({
      capabilities: rows
        .filter((row) => isCapability(row.capability))
        .map(mapCapabilityRow),
      nextCursor: null,
    });
  });

  // PATCH /capabilities/:capabilityId — one switch's levels, saved together as a batch
  routes.patch("/capabilities/:capabilityId", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can change a permission switch.",
    );
    if (denied) return denied;
    const capability = c.req.param("capabilityId");
    if (!isCapability(capability)) {
      return problem(c, 404, "There is no such permission switch.", {
        code: "capability_not_found",
      });
    }
    const body = await readJson<{
      organization?: boolean | null;
      roles?: Record<string, boolean | null | undefined>;
      groups?: Record<string, boolean | null>;
      teams?: Record<string, boolean | null>;
    }>(c);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return problem(c, 400, "Send the levels to change.", {
        code: "invalid_body",
      });
    }
    if (body.teams && Object.keys(body.teams).length > 0) {
      return problem(c, 400, "Teams aren't available on this server.", {
        code: "teams_unavailable",
      });
    }
    const changes: ScopeChange[] = [];
    if (body.organization !== undefined) {
      changes.push({
        scopeKind: "organization",
        capability,
        allowed: body.organization,
      });
    }
    for (const [role, allowed] of Object.entries(body.roles ?? {})) {
      if (allowed === undefined) continue;
      changes.push({
        scopeKind: "role",
        scopeId: toV1Role(role),
        capability,
        allowed,
      });
    }
    for (const [group, allowed] of Object.entries(body.groups ?? {})) {
      changes.push({ scopeKind: "group", scopeId: group, capability, allowed });
    }
    if (changes.length > 0) {
      const saved = await delegateV1(
        c,
        deps,
        "/api/admin/enterprise/capabilities/batch",
        { method: "POST", body: { changes } },
      );
      if (isUnmounted(saved)) return enterpriseUnavailable(c);
      if (saved.status >= 400) return toProblemResponse(c, saved);
    }
    const overview = await readEnterprise(c, deps);
    if (!overview.ok) return overview.response;
    if (!overview.data) return enterpriseUnavailable(c);
    const row = (overview.data.capabilities ?? []).find(
      (candidate) => candidate.capability === capability,
    );
    if (!row) {
      return problem(c, 404, "There is no such permission switch.", {
        code: "capability_not_found",
      });
    }
    return c.json(mapCapabilityRow(row));
  });

  // POST /capabilities/batch-update
  routes.post("/capabilities/batch-update", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can change the permission switches.",
    );
    if (denied) return denied;
    return relay<{ saved?: ScopeChange[] }>(
      c,
      deps,
      "/api/admin/enterprise/capabilities/batch",
      {
        method: "POST",
        body: changesBodyToV1(await readJson(c)),
        map: (data) => ({ saved: (data?.saved ?? []).map(changeToV2) }),
        fallback: enterpriseUnavailable,
      },
    );
  });

  // POST /capabilities/translate
  routes.post("/capabilities/translate", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can describe permission changes.",
    );
    if (denied) return denied;
    return relay<{ changes?: ScopeChange[] } & Record<string, unknown>>(
      c,
      deps,
      "/api/admin/enterprise/capabilities/translate",
      {
        method: "POST",
        body: await readJson(c),
        map: (data) => ({
          ...data,
          changes: (data?.changes ?? []).map((change) =>
            change.scopeKind === "role" && typeof change.scopeId === "string"
              ? { ...change, scopeId: toV2Role(change.scopeId) }
              : change,
          ),
        }),
        fallback: enterpriseUnavailable,
      },
    );
  });

  // POST /capabilities/preview
  routes.post("/capabilities/preview", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can preview permission changes.",
    );
    if (denied) return denied;
    return relay<
      { people?: Array<Record<string, unknown>> } & Record<string, unknown>
    >(c, deps, "/api/admin/enterprise/capabilities/preview", {
      method: "POST",
      body: changesBodyToV1(await readJson(c)),
      map: (data) => ({
        ...data,
        people: (data?.people ?? []).map((person) =>
          typeof person.role === "string"
            ? { ...person, role: toV2Role(person.role) }
            : person,
        ),
      }),
      fallback: enterpriseUnavailable,
    });
  });

  // GET /people/:personId/capabilities
  routes.get("/people/:personId/capabilities", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"));
    if (!resolved.ok) return resolved.response;
    if (resolved.personId !== c.var.actor.id) {
      const denied = requireAdmin(c, "You can only read your own permissions.");
      if (denied) return denied;
      return notAvailable(
        c,
        "Reading another member's permissions isn't available on this server.",
      );
    }
    return relay(c, deps, "/api/admin/enterprise/me", {
      method: "GET",
      fallback: (context) =>
        context.json({
          capabilities: { ...DEFAULT_CAPABILITIES },
          enforced: false,
        }),
    });
  });

  // POST /people/:personId/stop-computers
  routes.post("/people/:personId/stop-computers", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can stop a member's computers.",
    );
    if (denied) return denied;
    const resolved = resolvePersonId(c, c.req.param("personId"));
    if (!resolved.ok) return resolved.response;
    return relay<{ stopped?: string[]; failed?: unknown[] }>(
      c,
      deps,
      `/api/admin/enterprise/people/${seg(resolved.personId)}/terminate-computers`,
      {
        method: "POST",
        map: (data) => ({
          stopped: data?.stopped ?? [],
          failed: data?.failed ?? [],
        }),
        fallback: enterpriseUnavailable,
      },
    );
  });

  // ── Network policies ───────────────────────────────────────────────────────

  // GET /network-policies
  routes.get("/network-policies", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can read the network policies.",
    );
    if (denied) return denied;
    const overview = await readEnterprise(c, deps);
    if (!overview.ok) return overview.response;
    const rows = [...(overview.data?.network ?? [])].sort((a, b) =>
      a.scopeKind === b.scopeKind
        ? a.scopeId.localeCompare(b.scopeId)
        : a.scopeKind === "organization"
          ? -1
          : 1,
    );
    return c.json({
      networkPolicies: rows.map(mapNetworkPolicy),
      nextCursor: null,
    });
  });

  // POST /network-policies/translate
  routes.post("/network-policies/translate", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can describe a network policy.",
    );
    if (denied) return denied;
    return relay(c, deps, "/api/admin/enterprise/network/translate", {
      method: "POST",
      body: await readJson(c),
      fallback: enterpriseUnavailable,
    });
  });

  // POST /network-policies/replay
  routes.post("/network-policies/replay", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can replay a network policy.",
    );
    if (denied) return denied;
    return relay<{ report?: unknown }>(
      c,
      deps,
      "/api/admin/enterprise/network/replay",
      {
        method: "POST",
        body: await readJson(c),
        map: (data) => data?.report ?? data,
        fallback: enterpriseUnavailable,
      },
    );
  });

  // PUT /network-policies/:networkPolicyId
  routes.put("/network-policies/:networkPolicyId", async (c) => {
    const denied = requireAdmin(c, "Only an admin can set a network policy.");
    if (denied) return denied;
    const scope = parseNetworkPolicyId(c.req.param("networkPolicyId"));
    if (!scope) {
      return problem(c, 400, "Name the organization, a group or a team.", {
        code: "invalid_network_policy_id",
      });
    }
    if (scope.scopeKind === "team") {
      return problem(c, 400, "Teams aren't available on this server.", {
        code: "teams_unavailable",
      });
    }
    const body = (await readJson<Record<string, unknown>>(c)) ?? {};
    const saved = await delegateV1(c, deps, "/api/admin/enterprise/network", {
      method: "PUT",
      body: { ...body, scopeKind: scope.scopeKind, scopeId: scope.scopeId },
    });
    if (isUnmounted(saved)) return enterpriseUnavailable(c);
    if (saved.status >= 400) return toProblemResponse(c, saved);
    const overview = await readEnterprise(c, deps);
    if (!overview.ok) return overview.response;
    const row = (overview.data?.network ?? []).find(
      (candidate) =>
        candidate.scopeKind === scope.scopeKind &&
        candidate.scopeId === scope.scopeId,
    );
    if (!row) return enterpriseUnavailable(c);
    return c.json(mapNetworkPolicy(row));
  });

  // DELETE /network-policies/:networkPolicyId
  routes.delete("/network-policies/:networkPolicyId", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can remove a network policy.",
    );
    if (denied) return denied;
    const scope = parseNetworkPolicyId(c.req.param("networkPolicyId"));
    if (!scope || scope.scopeKind === "team") {
      return problem(c, 404, "There is no such network policy.", {
        code: "network_policy_not_found",
      });
    }
    const query =
      scope.scopeKind === "group"
        ? new URLSearchParams({ group: scope.scopeId })
        : undefined;
    const response = await delegateV1(
      c,
      deps,
      `/api/admin/enterprise/network/${scope.scopeKind}`,
      { method: "DELETE", ...(query ? { query } : {}) },
    );
    if (isUnmounted(response)) return enterpriseUnavailable(c);
    if (response.status >= 400) return toProblemResponse(c, response);
    const removed = (await response.json().catch(() => null)) as {
      removed?: boolean;
    } | null;
    if (!removed?.removed) {
      return problem(c, 404, "There is no such network policy.", {
        code: "network_policy_not_found",
      });
    }
    return c.body(null, 204);
  });

  // ── Boundaries ─────────────────────────────────────────────────────────────

  const mapPolicy = (data: { policy?: Record<string, unknown> } | null) => {
    const policy = data?.policy ?? {};
    return {
      mode: policy.mode ?? "enforce",
      deny: policy.deny ?? [],
      allow: policy.allow ?? [],
      labels: policy.labels ?? {},
    };
  };

  // GET /boundaries
  routes.get("/boundaries", async (c) => {
    const denied = requireAdmin(c, "Only an admin can read the boundaries.");
    if (denied) return denied;
    return relay<{ policy?: Record<string, unknown> }>(
      c,
      deps,
      "/api/computers/policy",
      {
        method: "GET",
        map: mapPolicy,
        fallback: (context) =>
          context.json(mapPolicy({ policy: { ...DEFAULT_ACTION_POLICY } })),
      },
    );
  });

  // PUT /boundaries
  routes.put("/boundaries", async (c) => {
    const denied = requireAdmin(c, "Only an admin can change the boundaries.");
    if (denied) return denied;
    return relay<{ policy?: Record<string, unknown> }>(
      c,
      deps,
      "/api/computers/policy",
      {
        method: "PUT",
        body: await readJson(c),
        map: mapPolicy,
        fallback: computersUnavailable,
      },
    );
  });

  // POST /boundaries/translate
  routes.post("/boundaries/translate", async (c) => {
    const denied = requireAdmin(c, "Only an admin can describe a boundary.");
    if (denied) return denied;
    return relay(c, deps, "/api/computers/policy-translate", {
      method: "POST",
      body: await readJson(c),
      fallback: computersUnavailable,
    });
  });

  // POST /boundaries/replay
  routes.post("/boundaries/replay", async (c) => {
    const denied = requireAdmin(c, "Only an admin can replay boundaries.");
    if (denied) return denied;
    const body =
      (await readJson<{ boundaries?: unknown; limit?: unknown }>(c)) ?? {};
    return relay<{ report?: unknown }>(
      c,
      deps,
      "/api/computers/policy-dry-run",
      {
        method: "POST",
        body: {
          policy: body.boundaries,
          ...(body.limit !== undefined ? { limit: body.limit } : {}),
        },
        map: (data) => data?.report ?? data,
        fallback: computersUnavailable,
      },
    );
  });

  // ── Approvals (the person's own) ───────────────────────────────────────────

  // GET /people/:personId/approvals
  routes.get("/people/:personId/approvals", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const inbox = await readInbox(c, deps);
    if (!inbox.ok) return inbox.response;
    return c.json({ approvals: inbox.data.requests ?? [], nextCursor: null });
  });

  // POST /people/:personId/approvals/:approvalId/decide
  routes.post("/people/:personId/approvals/:approvalId/decide", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const approvalId = c.req.param("approvalId");
    const decided = await delegateV1(
      c,
      deps,
      `/api/approvals/${seg(approvalId)}/decision`,
      { method: "POST", body: await readJson(c) },
    );
    if (isUnmounted(decided)) return approvalsUnavailable(c);
    if (decided.status >= 400) return toProblemResponse(c, decided);
    const answer = (await decided.json().catch(() => null)) as {
      id: string;
      status: string;
    } | null;
    // v1 answers only the id and status; the v2 answer is the whole decided approval.
    const inbox = await readInbox(c, deps);
    const found = inbox.ok
      ? (inbox.data.requests ?? []).find((request) => request.id === approvalId)
      : undefined;
    return c.json(found ?? answer);
  });

  // GET /people/:personId/questions
  routes.get("/people/:personId/questions", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const inbox = await readInbox(c, deps);
    if (!inbox.ok) return inbox.response;
    return c.json({ questions: inbox.data.questions ?? [], nextCursor: null });
  });

  // POST /people/:personId/questions/:questionId/respond
  routes.post("/people/:personId/questions/:questionId/respond", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    return relay<{ id: string; continueHere?: boolean }>(
      c,
      deps,
      `/api/approvals/questions/${seg(c.req.param("questionId"))}/respond`,
      {
        method: "POST",
        body: await readJson(c),
        map: (data) => ({
          id: data.id,
          continueHere: data.continueHere === true,
        }),
        fallback: approvalsUnavailable,
      },
    );
  });

  // POST /people/:personId/questions/:questionId/dismiss
  routes.post("/people/:personId/questions/:questionId/dismiss", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    return relay(
      c,
      deps,
      `/api/approvals/questions/${seg(c.req.param("questionId"))}/dismiss`,
      { method: "POST", status: 204, fallback: approvalsUnavailable },
    );
  });

  // GET /people/:personId/approval-preferences
  routes.get("/people/:personId/approval-preferences", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const inbox = await readInbox(c, deps);
    if (!inbox.ok) return inbox.response;
    return c.json(mapPreferences(inbox.data));
  });

  // PATCH /people/:personId/approval-preferences
  routes.patch("/people/:personId/approval-preferences", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const saved = await delegateV1(c, deps, "/api/approvals/preferences", {
      method: "PATCH",
      body: await readJson(c),
    });
    if (isUnmounted(saved)) return approvalsUnavailable(c);
    if (saved.status >= 400) return toProblemResponse(c, saved);
    const inbox = await readInbox(c, deps);
    if (!inbox.ok) return inbox.response;
    return c.json(mapPreferences(inbox.data));
  });

  // GET /people/:personId/approval-rules
  routes.get("/people/:personId/approval-rules", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const inbox = await readInbox(c, deps);
    if (!inbox.ok) return inbox.response;
    return c.json({
      approvalRules: (inbox.data.rules ?? [])
        .filter((rule) => !rule.revokedAt)
        .map(mapPersonRule),
      nextCursor: null,
    });
  });

  // POST /people/:personId/approval-rules
  routes.post("/people/:personId/approval-rules", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    return relay<{ rule: V1Rule }>(c, deps, "/api/approvals/rules", {
      method: "POST",
      body: await readJson(c),
      map: (data) => mapPersonRule(data.rule),
      status: 201,
      fallback: approvalsUnavailable,
    });
  });

  // PATCH /people/:personId/approval-rules/:approvalRuleId
  routes.patch(
    "/people/:personId/approval-rules/:approvalRuleId",
    async (c) => {
      const refused = self(c);
      if (refused) return refused;
      return relay<{ rule: V1Rule }>(
        c,
        deps,
        `/api/approvals/rules/${seg(c.req.param("approvalRuleId"))}`,
        {
          method: "PATCH",
          body: await readJson(c),
          map: (data) => mapPersonRule(data.rule),
          fallback: approvalsUnavailable,
        },
      );
    },
  );

  // DELETE /people/:personId/approval-rules/:approvalRuleId
  routes.delete(
    "/people/:personId/approval-rules/:approvalRuleId",
    async (c) => {
      const refused = self(c);
      if (refused) return refused;
      return relay(
        c,
        deps,
        `/api/approvals/rules/${seg(c.req.param("approvalRuleId"))}`,
        { method: "DELETE", status: 204, fallback: approvalsUnavailable },
      );
    },
  );

  // GET /people/:personId/conversation-grants
  routes.get("/people/:personId/conversation-grants", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const inbox = await readInbox(c, deps);
    if (!inbox.ok) return inbox.response;
    return c.json({
      conversationGrants: inbox.data.conversationGrants ?? [],
      nextCursor: null,
    });
  });

  // DELETE /people/:personId/conversation-grants/:conversationGrantId
  routes.delete(
    "/people/:personId/conversation-grants/:conversationGrantId",
    async (c) => {
      const refused = self(c);
      if (refused) return refused;
      return relay(
        c,
        deps,
        `/api/approvals/conversation-grants/${seg(c.req.param("conversationGrantId"))}`,
        { method: "DELETE", status: 204, fallback: approvalsUnavailable },
      );
    },
  );

  // GET /people/:personId/approval-modes/:conversationId
  routes.get("/people/:personId/approval-modes/:conversationId", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    return relay<{ asksEveryStep?: boolean }>(
      c,
      deps,
      `/api/approvals/threads/${seg(c.req.param("conversationId"))}`,
      {
        method: "GET",
        map: (data) => ({ asksEveryStep: data?.asksEveryStep === true }),
        fallback: (context) => context.json({ asksEveryStep: false }),
      },
    );
  });

  // POST /people/:personId/computer-steps
  routes.post("/people/:personId/computer-steps", async (c) => {
    const refused = self(c);
    if (refused) return refused;
    const body = await readJson<{ botId?: unknown; conversation?: unknown }>(c);
    if (
      !body ||
      typeof body.botId !== "string" ||
      !body.botId ||
      !body.conversation
    ) {
      return problem(c, 400, "Name the Bot and send the conversation.", {
        code: "invalid_body",
      });
    }
    const response = await delegateV1(
      c,
      deps,
      `/api/approvals/computer/${seg(body.botId)}`,
      { method: "POST", body: body.conversation },
    );
    if (isUnmounted(response)) return approvalsUnavailable(c);
    if (response.status >= 400) return toProblemResponse(c, response);
    const data = (await response.json().catch(() => null)) as {
      waiting?: boolean;
      approvalId?: string;
      reason?: string;
      result?: unknown;
    } | null;
    if (response.status === 202 || data?.waiting) {
      return c.json({
        outcome: "waiting",
        ...(data?.approvalId ? { approvalId: data.approvalId } : {}),
        reason: data?.reason ?? "Waiting for your approval.",
      });
    }
    const result = data?.result;
    if (
      result &&
      typeof result === "object" &&
      (result as { humanHasControl?: unknown }).humanHasControl === true
    ) {
      return c.json({
        outcome: "held",
        ...(result as Record<string, unknown>),
      });
    }
    return c.json({ outcome: "done", result });
  });

  // ── Organization approval settings & rules ────────────────────────────────

  // GET /approval-settings
  routes.get("/approval-settings", async (c) => {
    const inbox = await readInbox(c, deps);
    if (!inbox.ok) return inbox.response;
    return c.json({ ...DEFAULT_TEAM_SETTINGS, ...(inbox.data.team ?? {}) });
  });

  // PATCH /approval-settings
  routes.patch("/approval-settings", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can change the approval settings.",
    );
    if (denied) return denied;
    return relay<Record<string, unknown>>(c, deps, "/api/approvals/team", {
      method: "PATCH",
      body: await readJson(c),
      map: (data) => ({ ...DEFAULT_TEAM_SETTINGS, ...(data ?? {}) }),
      fallback: approvalsUnavailable,
    });
  });

  // GET /approval-rules
  routes.get("/approval-rules", async (c) => {
    const inbox = await readInbox(c, deps);
    if (!inbox.ok) return inbox.response;
    return c.json({
      approvalRules: (inbox.data.teamRules ?? [])
        .filter((rule) => !rule.revokedAt)
        .map(mapTeamRule),
      nextCursor: null,
    });
  });

  // POST /approval-rules/translate
  routes.post("/approval-rules/translate", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can describe approval rules.",
    );
    if (denied) return denied;
    return relay(c, deps, "/api/approvals/team/rules/translate", {
      method: "POST",
      body: await readJson(c),
      fallback: approvalsUnavailable,
    });
  });

  // POST /approval-rules/replay
  routes.post("/approval-rules/replay", async (c) => {
    const denied = requireAdmin(c, "Only an admin can replay approval rules.");
    if (denied) return denied;
    return relay(c, deps, "/api/approvals/team/rules/backtest", {
      method: "POST",
      body: await readJson(c),
      fallback: approvalsUnavailable,
    });
  });

  // POST /approval-rules/batch-create
  routes.post("/approval-rules/batch-create", async (c) => {
    const denied = requireAdmin(c, "Only an admin can save approval rules.");
    if (denied) return denied;
    return relay<{ rules?: V1Rule[] }>(
      c,
      deps,
      "/api/approvals/team/rules/batch",
      {
        method: "POST",
        body: await readJson(c),
        map: (data) => ({
          rules: (data?.rules ?? []).map((rule) => ({
            ...mapTeamRule(rule),
            revokedAt: rule.revokedAt ?? null,
          })),
        }),
        status: 201,
        fallback: approvalsUnavailable,
      },
    );
  });

  // POST /approval-rules
  routes.post("/approval-rules", async (c) => {
    const denied = requireAdmin(c, "Only an admin can save an approval rule.");
    if (denied) return denied;
    return relay<{ rule: V1Rule }>(c, deps, "/api/approvals/team/rules", {
      method: "POST",
      body: await readJson(c),
      map: (data) => mapTeamRule(data.rule),
      status: 201,
      fallback: approvalsUnavailable,
    });
  });

  // PATCH /approval-rules/:approvalRuleId
  routes.patch("/approval-rules/:approvalRuleId", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can change an approval rule.",
    );
    if (denied) return denied;
    return relay<{ rule: V1Rule }>(
      c,
      deps,
      `/api/approvals/team/rules/${seg(c.req.param("approvalRuleId"))}`,
      {
        method: "PATCH",
        body: await readJson(c),
        map: (data) => mapTeamRule(data.rule),
        fallback: approvalsUnavailable,
      },
    );
  });

  // DELETE /approval-rules/:approvalRuleId
  routes.delete("/approval-rules/:approvalRuleId", async (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can remove an approval rule.",
    );
    if (denied) return denied;
    return relay(
      c,
      deps,
      `/api/approvals/team/rules/${seg(c.req.param("approvalRuleId"))}`,
      { method: "DELETE", status: 204, fallback: approvalsUnavailable },
    );
  });

  return routes;
}
