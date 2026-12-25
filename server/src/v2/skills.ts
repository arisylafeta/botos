import { Hono } from "hono";
import {
  emptyPage,
  notAvailable,
  readJson,
  relay,
  requireAdmin,
  seg,
} from "./extension-kit";
import {
  delegateV1Json,
  problem,
  resolvePersonId,
  type V2Context,
  type V2Deps,
  type V2Variables,
} from "./org";

/**
 * Org-scoped Skills, Apps, Bot grants, Shared use and App access request routes mounted under
 * `/api/v2/organizations/:organizationId`.
 *
 * Thin adapters over the v1 Plugins surface (`/api/plugins`, server/src/plugins/routes.ts) and the
 * shared-account approvals (`/api/approvals/shared-use`, server/src/plugins/shared-use-routes.ts).
 * Teams are an enterprise module, so team grants read as none and refuse a non-empty write.
 */

// ── v1 payload shapes (only the fields read here) ────────────────────────────

type V1Tool = {
  name: string;
  ref: string;
  description: string;
  effect: "read" | "write";
  destructive: boolean;
  grantedTo: string[];
  ownerGrantedTo?: string[];
};

type V1Server = {
  id: string;
  title: string;
  logo: string | null;
  vendor: string | null;
  url: string;
  summary: string;
  docsUrl: string;
  provenance: string;
  hasCredential: boolean;
  toolsRefreshedAt: string | null;
  lastError: string | null;
  skippedTools: string[];
  addedBy: string | null;
  dynamicClient: boolean;
  signIn: boolean;
  authScheme: string | null;
  accountMode: "personal" | "shared" | null;
  entraScope: string | null;
  sharedVendorConnected: boolean;
  sharedOnly: boolean;
  ownerGrants: "any" | "admin";
  ownerGrantsChosen: "any" | "admin" | null;
  tools: V1Tool[];
  withdrawn: { ref: string; name: string; grantedTo: string[] }[];
};

type V1Skill = {
  slug: string;
  ownerUserId: string | null;
  title: string;
  summary: string;
  instructions: string;
  grantedTo: string[];
  tools: string[];
};

type V1CatalogueEntry = {
  key: string;
  title: string;
  vendor: string;
  summary: string;
  docsUrl: string;
  auth: "none" | "deployment-bearer" | "user-oauth" | "builtin";
  perInstance: boolean;
  oneStep: boolean;
};

type V1Plugins = {
  catalogue?: V1CatalogueEntry[];
  botsMayCallBack?: boolean;
  composioConfigured?: boolean;
  authorizesPerAction?: boolean;
  provider?: string;
  servers?: V1Server[];
  skills?: V1Skill[];
  redirectUri?: string | null;
};

type V1BrokerApp = {
  slug: string;
  name: string;
  description: string;
  logo: string | null;
  categories: string[];
  actionCount: number;
  classifiedCount: number | null;
  permissionCount: number | null;
  scopedActionCount: number | null;
  connection?: { kind: string };
  enabled?: boolean;
};

type V1AppAccess = {
  key: string;
  displayName: string;
  logo: string | null;
  provider: string;
  account: "personal" | "shared" | "deployment";
  connect: "oauth" | "consent" | "key" | null;
  state: string;
  unavailable: string | null;
  accountHolder: "you" | "owner" | null;
  asksFirst: boolean;
  granted: boolean;
  ownerGrants: "any" | "admin";
  givenByOwner: boolean;
  needsConnect: boolean;
  connectedAt: string | null;
  requestKind: "enable" | "grant" | "connect_shared" | null;
  request: { id: string; kind: string; createdAt: string } | null;
};

type V1AccessRequest = {
  id: string;
  appKey: string;
  appTitle: string;
  kind: "enable" | "grant" | "connect_shared";
  status: string;
  agentId: string | null;
  botName: string | null;
  requestedBy: string;
  requesterEmail: string | null;
  requesterName: string | null;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
};

type V1Granted = {
  tools?: {
    ref: string;
    toolName: string;
    description: string;
    destructive: boolean;
    read?: boolean;
  }[];
  skills?: { slug: string; title: string; summary: string }[];
};

// ── Mappers ──────────────────────────────────────────────────────────────────

/** A row reached through a broker has a `<provider>://<toolkit>` address rather than https. */
function brokeredToolkit(url: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):\/\/(.+)$/i.exec(url);
  if (!match || /^https?$/i.test(match[1] ?? "")) return null;
  return match[2] ?? null;
}

function appSource(server: V1Server): "catalogue" | "address" | "directory" {
  if (server.provenance === "first-party") return "catalogue";
  return brokeredToolkit(server.url) !== null ? "directory" : "address";
}

function connectsWith(server: V1Server) {
  if (appSource(server) !== "directory") return null;
  const scheme = server.authScheme;
  if (scheme === null) return "unreadable" as const;
  if (/^(none|no_auth|no-auth)$/i.test(scheme)) return "nothing" as const;
  if (/oauth|consent/i.test(scheme)) return "sign-in" as const;
  return "key" as const;
}

function mapApp(server: V1Server) {
  const source = appSource(server);
  const toolkit = source === "directory" ? brokeredToolkit(server.url) : null;
  return {
    id: server.id,
    title: server.title,
    source,
    directoryEntryId:
      source === "catalogue"
        ? `catalogue:${server.id}`
        : toolkit
          ? `directory:${toolkit}`
          : null,
    address: source === "address" ? server.url : null,
    logo: server.logo ?? null,
    vendor: server.vendor ?? null,
    summary: server.summary ?? "",
    docsUrl: server.docsUrl ?? "",
    connectsWith: connectsWith(server),
    hasCredential: Boolean(server.hasCredential),
    dynamicClient: Boolean(server.dynamicClient),
    signIn: Boolean(server.signIn),
    entraScope: server.entraScope ?? null,
    accountMode: server.accountMode ?? null,
    sharedAccountConnected: Boolean(server.sharedVendorConnected),
    sharedOnly: Boolean(server.sharedOnly),
    ownerGrants: server.ownerGrants ?? "admin",
    ownerGrantsChosen: server.ownerGrantsChosen ?? null,
    addedBy: server.addedBy ?? null,
    toolsRefreshedAt: server.toolsRefreshedAt ?? null,
    lastError: server.lastError ?? null,
    skippedTools: server.skippedTools ?? [],
    tools: (server.tools ?? []).map((tool) => ({
      name: tool.name,
      ref: tool.ref,
      description: tool.description ?? "",
      effect: tool.effect,
      destructive: Boolean(tool.destructive),
      grantedTo: tool.grantedTo ?? [],
      ownerGrantedTo: tool.ownerGrantedTo ?? [],
    })),
    withdrawn: (server.withdrawn ?? []).map((grant) => ({
      ref: grant.ref,
      name: grant.name,
      grantedTo: grant.grantedTo ?? [],
    })),
  };
}

function mapSkill(skill: V1Skill, context: V2Context) {
  const actor = context.var.actor;
  return {
    slug: skill.slug,
    title: skill.title,
    summary: skill.summary ?? "",
    instructions: skill.instructions ?? "",
    tools: skill.tools ?? [],
    ownerId: skill.ownerUserId ?? null,
    botIds: skill.grantedTo ?? [],
    usableOnYourBots: actor.role === "admin" || skill.ownerUserId === actor.id,
  };
}

function mapBotApp(access: V1AppAccess) {
  return {
    id: access.key,
    title: access.displayName,
    logo: access.logo ?? null,
    source:
      access.provider === "catalogue"
        ? "catalogue"
        : access.provider === "custom"
          ? "address"
          : "directory",
    account: access.account,
    connect: access.connect ?? null,
    state: access.state,
    unavailable: access.unavailable ?? null,
    accountHolder: access.accountHolder ?? null,
    asksFirst: Boolean(access.asksFirst),
    granted: Boolean(access.granted),
    ownerGrants: access.ownerGrants,
    givenByOwner: Boolean(access.givenByOwner),
    needsConnect: Boolean(access.needsConnect),
    connectedAt: access.connectedAt ?? null,
    requestKind: access.requestKind ?? null,
    pendingRequest: access.request ?? null,
  };
}

function mapAccessRequest(request: V1AccessRequest) {
  return {
    id: request.id,
    appId: request.appKey,
    appTitle: request.appTitle,
    kind: request.kind,
    status: request.status,
    botId: request.agentId ?? null,
    botName: request.botName ?? null,
    requestedBy: request.requestedBy,
    requesterEmail: request.requesterEmail ?? null,
    requesterName: request.requesterName ?? null,
    createdAt: request.createdAt,
    resolvedAt: request.resolvedAt ?? null,
    resolvedBy: request.resolvedBy ?? null,
  };
}

function mapApprovalAnswer(data: {
  request: V1AccessRequest;
  enabled?: boolean;
  granted?: string[];
}) {
  return {
    appAccessRequest: mapAccessRequest(data.request),
    enabled: Boolean(data.enabled),
    granted: data.granted ?? [],
  };
}

type BotGrant = {
  id: string;
  kind: "action" | "skill" | "bot";
  ref: string;
  action: {
    appId: string;
    name: string;
    description: string;
    destructive: boolean;
    read: boolean;
  } | null;
  skill: { slug: string; title: string; summary: string } | null;
};

function actionGrantId(ref: string): string {
  const slash = ref.indexOf("/");
  return slash === -1
    ? `action:${ref}:`
    : `action:${ref.slice(0, slash)}:${ref.slice(slash + 1)}`;
}

function mapGrants(data: V1Granted): BotGrant[] {
  const actions: BotGrant[] = (data.tools ?? []).map((tool) => ({
    id: actionGrantId(tool.ref),
    kind: "action",
    ref: tool.ref,
    action: {
      appId: tool.ref.split("/")[0] ?? "",
      name: tool.toolName,
      description: tool.description ?? "",
      destructive: Boolean(tool.destructive),
      read: Boolean(tool.read),
    },
    skill: null,
  }));
  const skills: BotGrant[] = (data.skills ?? []).map((skill) => ({
    id: `skill:${skill.slug}`,
    kind: "skill",
    ref: skill.slug,
    action: null,
    skill: {
      slug: skill.slug,
      title: skill.title,
      summary: skill.summary ?? "",
    },
  }));
  return [...actions, ...skills];
}

/** `action:<app>:<name>` → v1 `mcp` + `<app>/<name>`; `skill:<slug>`; `bot:<Bot id>`. */
function parseGrantId(grantId: string): {
  kind: "mcp" | "skill" | "bot";
  ref: string;
  v2Kind: BotGrant["kind"];
} | null {
  const colon = grantId.indexOf(":");
  if (colon === -1) return null;
  const prefix = grantId.slice(0, colon);
  const rest = grantId.slice(colon + 1);
  if (!rest) return null;
  if (prefix === "skill") return { kind: "skill", ref: rest, v2Kind: "skill" };
  if (prefix === "bot") return { kind: "bot", ref: rest, v2Kind: "bot" };
  if (prefix === "action") {
    const inner = rest.indexOf(":");
    if (inner <= 0) return null;
    return {
      kind: "mcp",
      ref: `${rest.slice(0, inner)}/${rest.slice(inner + 1)}`,
      v2Kind: "action",
    };
  }
  return null;
}

// ── Routes ───────────────────────────────────────────────────────────────────

const APPS_UNCONFIGURED = "Apps aren't set up on this Supabots.";
const SHARED_UNCONFIGURED =
  "Shared app accounts aren't set up on this Supabots.";
const TEAMS_UNAVAILABLE =
  "Teams aren't available in this edition of Supabots, so nothing can be granted to one.";

export function createV2SkillRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  const appsUnconfigured = (c: V2Context) =>
    notAvailable(c, APPS_UNCONFIGURED, "apps_not_configured", 503);
  const sharedUnconfigured = (c: V2Context) =>
    notAvailable(c, SHARED_UNCONFIGURED, "shared_use_not_configured", 503);

  /** Reads `GET /api/plugins`; `null` when the Plugins surface is not mounted here. */
  async function readPlugins(
    c: V2Context,
  ): Promise<
    { ok: true; data: V1Plugins | null } | { ok: false; response: Response }
  > {
    const res = await delegateV1Json<V1Plugins>(c, deps, "/api/plugins", {
      method: "GET",
    });
    if (res.ok) return { ok: true, data: res.data ?? {} };
    if (res.response.status === 404) {
      const body = (await res.response
        .clone()
        .json()
        .catch(() => null)) as { detail?: string } | null;
      if (body?.detail === "404 Not Found") return { ok: true, data: null };
    }
    return res;
  }

  /** Answers one app by id after a write, re-read so the envelope is the full App. */
  async function answerApp(
    c: V2Context,
    appId: string,
    status: 200 | 201,
    written?: Partial<V1Server> | null,
  ) {
    const plugins = await readPlugins(c);
    if (!plugins.ok) return plugins.response;
    const found = plugins.data?.servers?.find((server) => server.id === appId);
    if (found) return c.json(mapApp(found), status);
    if (written?.id) return c.json(mapApp(written as V1Server), status);
    return problem(c, 404, "That app hasn't been added.", {
      code: "app_not_found",
    });
  }

  // ── Skills ────────────────────────────────────────────────────────────────

  routes.get("/skills", async (c) => {
    const plugins = await readPlugins(c);
    if (!plugins.ok) return plugins.response;
    return c.json({
      skills: (plugins.data?.skills ?? []).map((skill) => mapSkill(skill, c)),
      nextCursor: null,
    });
  });

  routes.get("/skills/:skillId", async (c) => {
    const slug = c.req.param("skillId");
    const plugins = await readPlugins(c);
    if (!plugins.ok) return plugins.response;
    const found = plugins.data?.skills?.find((skill) => skill.slug === slug);
    if (!found) {
      return problem(c, 404, `There's no skill called ${slug}.`, {
        code: "skill_not_found",
      });
    }
    return c.json(mapSkill(found, c));
  });

  routes.put("/skills/:skillId", async (c) => {
    const slug = c.req.param("skillId");
    const body =
      (await readJson<{
        title?: unknown;
        summary?: unknown;
        instructions?: unknown;
        tools?: unknown;
        forEveryone?: unknown;
      }>(c)) ?? {};
    return relay<{ skills?: V1Skill[] }>(c, deps, "/api/plugins/skills", {
      method: "POST",
      body: {
        slug,
        title: body.title,
        summary: body.summary ?? "",
        instructions: body.instructions,
        tools: body.tools ?? [],
        global: body.forEveryone === true,
      },
      fallback: appsUnconfigured,
      map: (data) => {
        const saved = data?.skills?.find((skill) => skill.slug === slug);
        return saved
          ? mapSkill(saved, c)
          : mapSkill(
              {
                slug,
                ownerUserId: body.forEveryone === true ? null : c.var.actor.id,
                title: String(body.title ?? "").trim(),
                summary: typeof body.summary === "string" ? body.summary : "",
                instructions: String(body.instructions ?? "").trim(),
                grantedTo: [],
                tools: Array.isArray(body.tools)
                  ? (body.tools as string[])
                  : [],
              },
              c,
            );
      },
    });
  });

  routes.delete("/skills/:skillId", async (c) =>
    relay(c, deps, `/api/plugins/skills/${seg(c.req.param("skillId"))}`, {
      method: "DELETE",
      status: 204,
      fallback: appsUnconfigured,
    }),
  );

  routes.get("/skills/:skillId/team-grants", async (c) => {
    const refused = requireAdmin(c, "Only an admin can read a skill's teams.");
    if (refused) return refused;
    return c.json({ teams: [] });
  });

  routes.put("/skills/:skillId/team-grants", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can grant a skill to teams.",
    );
    if (refused) return refused;
    const body = await readJson<{ teams?: unknown }>(c);
    if (Array.isArray(body?.teams) && body.teams.length === 0) {
      return c.json({ teams: [] });
    }
    return notAvailable(c, TEAMS_UNAVAILABLE, "teams_not_available");
  });

  // ── Apps ──────────────────────────────────────────────────────────────────

  routes.get("/apps", async (c) => {
    const plugins = await readPlugins(c);
    if (!plugins.ok) return plugins.response;
    return c.json({
      apps: (plugins.data?.servers ?? []).map(mapApp),
      nextCursor: null,
    });
  });

  routes.post("/apps", async (c) => {
    const body = (await readJson<Record<string, unknown>>(c)) ?? {};
    if (body.from === "address") {
      const res = await delegateV1Json<{ server?: V1Server }>(
        c,
        deps,
        "/api/plugins/servers/by-url",
        {
          method: "POST",
          body: { title: body.title, url: body.url, token: body.token },
        },
      );
      if (!res.ok) return unconfiguredOr(c, res.response, appsUnconfigured);
      return answerApp(c, res.data?.server?.id ?? "", 201, res.data?.server);
    }
    if (body.from !== "directory") {
      return problem(
        c,
        400,
        "Add an app from the directory or by its address.",
        {
          code: "invalid_request",
        },
      );
    }
    const refused = requireAdmin(
      c,
      "Only an admin can add an app from the directory.",
    );
    if (refused) return refused;
    const rawEntryId =
      typeof body.directoryEntryId === "string"
        ? body.directoryEntryId.trim()
        : "";
    if (!rawEntryId) {
      return problem(c, 400, "A directory entry id is required.", {
        code: "invalid_request",
      });
    }
    const plugins = await readPlugins(c);
    if (!plugins.ok) return plugins.response;
    if (!plugins.data) return appsUnconfigured(c);

    let target: "catalogue" | "directory";
    let entryId: string;
    if (rawEntryId.startsWith("catalogue:")) {
      target = "catalogue";
      entryId = rawEntryId.slice("catalogue:".length).trim();
    } else if (rawEntryId.startsWith("directory:")) {
      target = "directory";
      entryId = rawEntryId.slice("directory:".length).trim();
    } else if (rawEntryId.includes(":")) {
      return problem(c, 400, "Unknown directory entry prefix.", {
        code: "invalid_request",
      });
    } else {
      entryId = rawEntryId;
      const inCatalogue = (plugins.data.catalogue ?? []).some(
        (entry) => entry.key === entryId,
      );
      target = inCatalogue ? "catalogue" : "directory";
    }

    if (!entryId) {
      return problem(c, 400, "A directory entry id is required.", {
        code: "invalid_request",
      });
    }

    const res =
      target === "catalogue"
        ? await delegateV1Json<{ server?: V1Server }>(
            c,
            deps,
            "/api/plugins/servers",
            {
              method: "POST",
              body: {
                key: entryId,
                ...(body.instanceHost !== undefined
                  ? { instanceHost: body.instanceHost }
                  : {}),
                ...(body.credentialId !== undefined
                  ? { credentialId: body.credentialId }
                  : {}),
              },
            },
          )
        : await delegateV1Json<{ server?: V1Server }>(
            c,
            deps,
            "/api/plugins/composio/apps",
            { method: "POST", body: { slug: entryId } },
          );
    if (!res.ok) return res.response;
    return answerApp(c, res.data?.server?.id ?? entryId, 201, res.data?.server);
  });

  routes.get("/app-directory", async (c) => {
    const search = (c.req.query("search") ?? "").trim().toLowerCase();
    const source = c.req.query("source");
    const isAdmin = c.var.actor.role === "admin";
    if (source === "directory" && !isAdmin) {
      return problem(
        c,
        403,
        "Only an admin can browse the wider app directory.",
        {
          code: "admin_only",
        },
      );
    }
    const plugins = await readPlugins(c);
    if (!plugins.ok) return plugins.response;
    const added = new Set((plugins.data?.servers ?? []).map((s) => s.id));
    const matches = (...fields: string[]) =>
      !search || fields.some((field) => field.toLowerCase().includes(search));

    const catalogue =
      source === "directory"
        ? []
        : (plugins.data?.catalogue ?? [])
            .filter((entry) => matches(entry.title, entry.summary))
            .map((entry) => ({
              id: `catalogue:${entry.key}`,
              source: "catalogue" as const,
              title: entry.title,
              summary: entry.summary,
              appId: added.has(entry.key) ? entry.key : null,
              vendor: entry.vendor,
              docsUrl: entry.docsUrl,
              auth: entry.auth,
              perInstance: Boolean(entry.perInstance),
              oneStep: Boolean(entry.oneStep),
            }));

    let directory: unknown[] = [];
    if (source !== "catalogue" && isAdmin && plugins.data?.composioConfigured) {
      const res = await delegateV1Json<{ apps?: V1BrokerApp[] }>(
        c,
        deps,
        "/api/plugins/composio/apps",
        {
          method: "GET",
          ...(search ? { query: `q=${encodeURIComponent(search)}` } : {}),
        },
      );
      if (!res.ok) {
        if (source === "directory") return res.response;
      } else {
        const brokered = new Map(
          (plugins.data?.servers ?? [])
            .map((server) => [brokeredToolkit(server.url), server.id] as const)
            .filter(([toolkit]) => toolkit !== null),
        );
        directory = (res.data?.apps ?? [])
          .map((app) => ({
            id: `directory:${app.slug}`,
            source: "directory" as const,
            title: app.name,
            summary: app.description ?? "",
            appId: brokered.get(app.slug) ?? null,
            logo: app.logo ?? null,
            categories: app.categories ?? [],
            actionCount: app.actionCount ?? 0,
            classifiedCount: app.classifiedCount ?? null,
            permissionCount: app.permissionCount ?? null,
            scopedActionCount: app.scopedActionCount ?? null,
            connectsWith:
              app.connection?.kind === "no-auth"
                ? ("nothing" as const)
                : app.connection?.kind === "fields"
                  ? ("key" as const)
                  : ("sign-in" as const),
          }))
          .sort(
            (a, b) =>
              a.title.toLowerCase().localeCompare(b.title.toLowerCase()) ||
              a.id.localeCompare(b.id),
          );
      }
    } else if (source === "directory") {
      return notAvailable(
        c,
        "The wider app directory isn't set up on this Supabots.",
        "directory_unavailable",
        503,
      );
    }
    return c.json({ entries: [...catalogue, ...directory], nextCursor: null });
  });

  routes.get("/app-setup", async (c) => {
    const plugins = await readPlugins(c);
    if (!plugins.ok) return plugins.response;
    const data = plugins.data ?? {};
    const directoryAvailable = Boolean(data.composioConfigured);
    const provider = data.provider;
    return c.json({
      directoryAvailable,
      directoryProvider:
        directoryAvailable && (provider === "composio" || provider === "arcade")
          ? provider
          : null,
      redirectUri: data.redirectUri ?? null,
      authorizesPerAction: Boolean(data.authorizesPerAction),
      botsMayCallBack: Boolean(data.botsMayCallBack),
    });
  });

  routes.get("/shortened-tool-names", async (c) => c.json({ names: {} }));

  routes.get("/apps/:appId", async (c) => {
    const appId = c.req.param("appId");
    const plugins = await readPlugins(c);
    if (!plugins.ok) return plugins.response;
    const found = plugins.data?.servers?.find((server) => server.id === appId);
    if (!found) {
      return problem(c, 404, "That app hasn't been added.", {
        code: "app_not_found",
      });
    }
    return c.json(mapApp(found));
  });

  routes.put("/apps/:appId", async (c) => {
    const appId = c.req.param("appId");
    const body = (await readJson<Record<string, unknown>>(c)) ?? {};
    const res = await delegateV1Json<{ server?: V1Server }>(
      c,
      deps,
      "/api/plugins/servers/custom",
      {
        method: "POST",
        body: {
          id: appId,
          title: body.title,
          url: body.url,
          ...(body.credentialId !== undefined
            ? { credentialId: body.credentialId }
            : {}),
          ...(body.entraScope !== undefined
            ? { entraScope: body.entraScope }
            : {}),
        },
      },
    );
    if (!res.ok) return unconfiguredOr(c, res.response, appsUnconfigured);
    return answerApp(c, appId, 200, res.data?.server);
  });

  routes.patch("/apps/:appId", async (c) => {
    const appId = c.req.param("appId");
    const body = (await readJson<{ ownerGrants?: unknown }>(c)) ?? {};
    if (!("ownerGrants" in body)) return answerApp(c, appId, 200);
    const res = await delegateV1Json(
      c,
      deps,
      `/api/plugins/servers/${seg(appId)}/owner-grants`,
      { method: "PUT", body: { ownerGrants: body.ownerGrants } },
    );
    if (!res.ok) return unconfiguredOr(c, res.response, appsUnconfigured);
    return answerApp(c, appId, 200);
  });

  routes.delete("/apps/:appId", async (c) =>
    relay(c, deps, `/api/plugins/servers/${seg(c.req.param("appId"))}`, {
      method: "DELETE",
      status: 204,
      fallback: appsUnconfigured,
    }),
  );

  routes.post("/apps/:appId/refresh", async (c) => {
    const appId = c.req.param("appId");
    const res = await delegateV1Json<{ server?: V1Server }>(
      c,
      deps,
      `/api/plugins/servers/${seg(appId)}/refresh`,
      { method: "POST" },
    );
    if (!res.ok) return unconfiguredOr(c, res.response, appsUnconfigured);
    if (res.data?.server) return c.json(mapApp(res.data.server));
    return answerApp(c, appId, 200);
  });

  routes.put("/apps/:appId/account-mode", async (c) => {
    const body =
      (await readJson<{
        mode?: unknown;
        approvals?: unknown;
        validateOnly?: unknown;
      }>(c)) ?? {};
    const mode = body.mode;
    type V1ModeResult =
      | {
          changed: false;
          preview: {
            mode: "personal" | "shared";
            wouldRevoke: { holder: "person" | "deployment"; count: number };
            bots: { botId: string; exposure: unknown }[];
          };
        }
      | { changed: true; revoked: number };
    return relay<V1ModeResult>(
      c,
      deps,
      `/api/plugins/servers/${seg(c.req.param("appId"))}/account-mode`,
      {
        method: "PUT",
        body: {
          mode,
          approvals: body.approvals,
          confirm: body.validateOnly !== true,
        },
        fallback: appsUnconfigured,
        map: (data) => {
          if (data && "preview" in data) {
            return {
              mode: data.preview.mode,
              applied: false,
              accountsEnded: data.preview.wouldRevoke,
              bots: data.preview.bots.map((bot) => ({
                botId: bot.botId,
                approval: bot.exposure,
              })),
            };
          }
          return {
            mode,
            applied: true,
            accountsEnded: {
              // Switching to shared ends each person's account; to personal, the one held for everybody.
              holder: mode === "shared" ? "person" : "deployment",
              count: data && "revoked" in data ? data.revoked : 0,
            },
            bots: [],
          };
        },
      },
    );
  });

  routes.put("/apps/:appId/oauth-client", async (c) => {
    const body = (await readJson<Record<string, unknown>>(c)) ?? {};
    return relay(
      c,
      deps,
      `/api/plugins/servers/${seg(c.req.param("appId"))}/oauth-client`,
      {
        method: "POST",
        body: { clientId: body.clientId, clientSecret: body.clientSecret },
        status: 204,
        fallback: appsUnconfigured,
      },
    );
  });

  routes.get("/apps/:appId/team-grants", async (c) => {
    const refused = requireAdmin(c, "Only an admin can read an app's teams.");
    if (refused) return refused;
    return c.json({ teams: [] });
  });

  routes.put("/apps/:appId/team-grants", async (c) => {
    const refused = requireAdmin(c, "Only an admin can grant an app to teams.");
    if (refused) return refused;
    const body = await readJson<{ teams?: unknown }>(c);
    if (Array.isArray(body?.teams) && body.teams.length === 0) {
      return c.json({ teams: [] });
    }
    return notAvailable(c, TEAMS_UNAVAILABLE, "teams_not_available");
  });

  routes.get("/people/:personId/giveable-apps", async (c) => {
    const resolved = resolvePersonId(c, c.req.param("personId"), {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    return relay<{
      apps?: Pick<V1AppAccess, "key" | "displayName" | "logo" | "account">[];
    }>(c, deps, "/api/plugins/giveable", {
      method: "GET",
      fallback: (ctx) => ctx.json(emptyPage("apps")),
      map: (data) => ({
        apps: (data?.apps ?? []).map((app) => ({
          id: app.key,
          title: app.displayName,
          logo: app.logo ?? null,
          account: app.account,
        })),
        nextCursor: null,
      }),
    });
  });

  // ── Bot grants & a Bot's apps ─────────────────────────────────────────────

  routes.get("/bots/:botId/grants", async (c) => {
    const kind = c.req.query("kind");
    return relay<V1Granted>(
      c,
      deps,
      `/api/plugins/for/${seg(c.req.param("botId"))}`,
      {
        method: "GET",
        fallback: (ctx) => ctx.json(emptyPage("grants")),
        map: (data) => ({
          grants: mapGrants(data ?? {}).filter(
            (grant) => !kind || grant.kind === kind,
          ),
          nextCursor: null,
        }),
      },
    );
  });

  routes.post("/bots/:botId/grants/batch-update", async (c) => {
    const body = (await readJson<Record<string, unknown>>(c)) ?? {};
    const appId = typeof body.appId === "string" ? body.appId : "";
    if (!appId) {
      return problem(c, 400, "Name the app whose actions change.", {
        code: "invalid_request",
      });
    }
    const { appId: _appId, ...rest } = body;
    return relay<{ added?: string[]; removed?: string[] }>(
      c,
      deps,
      `/api/plugins/for/${seg(c.req.param("botId"))}/apps/${seg(appId)}/grants`,
      {
        method: "POST",
        body: rest,
        fallback: appsUnconfigured,
        map: (data) => ({
          added: data?.added ?? [],
          removed: data?.removed ?? [],
        }),
      },
    );
  });

  routes.post("/bots/:botId/grants/translate", async (c) => {
    const body = (await readJson<{ appId?: unknown; text?: unknown }>(c)) ?? {};
    const appId = typeof body.appId === "string" ? body.appId : "";
    if (!appId) {
      return problem(c, 400, "Name the app to describe.", {
        code: "invalid_request",
      });
    }
    return relay<Record<string, unknown>>(
      c,
      deps,
      `/api/plugins/for/${seg(c.req.param("botId"))}/apps/${seg(appId)}/grants/translate`,
      {
        method: "POST",
        body: { text: body.text },
        fallback: appsUnconfigured,
        map: (data) => ({
          ...data,
          actions:
            (data?.actions as string[] | undefined) ??
            (data?.grants as string[] | undefined) ??
            [],
        }),
      },
    );
  });

  routes.post("/bots/:botId/grants/replay", async (c) => {
    const body =
      (await readJson<{ appId?: unknown; grants?: unknown }>(c)) ?? {};
    const appId = typeof body.appId === "string" ? body.appId : "";
    if (!appId) {
      return problem(c, 400, "Name the app to replay.", {
        code: "invalid_request",
      });
    }
    return relay(
      c,
      deps,
      `/api/plugins/for/${seg(c.req.param("botId"))}/apps/${seg(appId)}/grants/replay`,
      {
        method: "POST",
        body: { grants: body.grants },
        fallback: appsUnconfigured,
      },
    );
  });

  routes.put("/bots/:botId/grants/:grantId", async (c) => {
    const botId = c.req.param("botId");
    const grantId = c.req.param("grantId");
    const parsed = parseGrantId(grantId);
    if (!parsed) {
      return problem(
        c,
        400,
        "A grant is action:<app id>:<action name>, skill:<slug> or bot:<Bot id>.",
        { code: "invalid_grant" },
      );
    }
    const body = (await readJson<{ approval?: unknown }>(c)) ?? {};
    const written = await delegateV1Json(c, deps, "/api/plugins/grants", {
      method: "POST",
      body: {
        kind: parsed.kind,
        ref: parsed.ref,
        agentId: botId,
        ...(body.approval !== undefined ? { approval: body.approval } : {}),
      },
    });
    if (!written.ok)
      return unconfiguredOr(c, written.response, appsUnconfigured);
    const listed = await delegateV1Json<V1Granted>(
      c,
      deps,
      `/api/plugins/for/${seg(botId)}`,
      { method: "GET" },
    );
    const found = listed.ok
      ? mapGrants(listed.data ?? {}).find((grant) => grant.id === grantId)
      : undefined;
    return c.json(
      found ?? {
        id: grantId,
        kind: parsed.v2Kind,
        ref: parsed.ref,
        action: null,
        skill: null,
      },
    );
  });

  routes.delete("/bots/:botId/grants/:grantId", async (c) => {
    const parsed = parseGrantId(c.req.param("grantId"));
    if (!parsed) {
      return problem(
        c,
        400,
        "A grant is action:<app id>:<action name>, skill:<slug> or bot:<Bot id>.",
        { code: "invalid_grant" },
      );
    }
    const query = new URLSearchParams({
      kind: parsed.kind,
      ref: parsed.ref,
      agentId: c.req.param("botId"),
    });
    return relay(c, deps, "/api/plugins/grants", {
      method: "DELETE",
      query,
      status: 204,
      fallback: appsUnconfigured,
    });
  });

  routes.get("/bots/:botId/apps", async (c) =>
    relay<{ apps?: V1AppAccess[] }>(
      c,
      deps,
      `/api/plugins/for/${seg(c.req.param("botId"))}/apps`,
      {
        method: "GET",
        fallback: (ctx) => ctx.json(emptyPage("apps")),
        map: (data) => ({
          apps: (data?.apps ?? []).map(mapBotApp),
          nextCursor: null,
        }),
      },
    ),
  );

  routes.get("/bots/:botId/apps/:appId", async (c) =>
    relay<{ app: V1AppAccess }>(
      c,
      deps,
      `/api/plugins/for/${seg(c.req.param("botId"))}/apps/${seg(c.req.param("appId"))}`,
      {
        method: "GET",
        fallback: (ctx) =>
          problem(ctx, 404, "That app hasn't been added.", {
            code: "app_not_found",
          }),
        map: (data) => mapBotApp(data.app),
      },
    ),
  );

  routes.post("/bots/:botId/apps/:appId/give", async (c) =>
    relay<{ granted?: string[] }>(
      c,
      deps,
      `/api/plugins/for/${seg(c.req.param("botId"))}/apps/${seg(c.req.param("appId"))}/give`,
      {
        method: "POST",
        fallback: appsUnconfigured,
        map: (data) => ({ given: data?.granted ?? [] }),
      },
    ),
  );

  routes.post("/bots/:botId/apps/:appId/take-back", async (c) =>
    relay<{ revoked?: string[] }>(
      c,
      deps,
      `/api/plugins/for/${seg(c.req.param("botId"))}/apps/${seg(c.req.param("appId"))}/give`,
      {
        method: "DELETE",
        fallback: appsUnconfigured,
        map: (data) => ({ takenBack: data?.revoked ?? [] }),
      },
    ),
  );

  routes.post("/bots/:botId/apps/:appId/approve", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can approve an app for a Bot.",
    );
    if (refused) return refused;
    return relay<{
      request: V1AccessRequest;
      enabled?: boolean;
      granted?: string[];
    }>(
      c,
      deps,
      `/api/plugins/for/${seg(c.req.param("botId"))}/apps/${seg(c.req.param("appId"))}/approve`,
      { method: "POST", fallback: appsUnconfigured, map: mapApprovalAnswer },
    );
  });

  // ── App access requests ───────────────────────────────────────────────────

  routes.get("/app-access-requests", async (c) => {
    const appId = c.req.query("appId");
    const isAdmin = c.var.actor.role === "admin";
    return relay<{ requests?: V1AccessRequest[] }>(
      c,
      deps,
      isAdmin
        ? "/api/plugins/access-requests"
        : "/api/plugins/access-requests/mine",
      {
        method: "GET",
        ...(isAdmin && appId
          ? { query: new URLSearchParams({ app: appId }) }
          : {}),
        fallback: (ctx) => ctx.json(emptyPage("appAccessRequests")),
        map: (data) => ({
          appAccessRequests: (data?.requests ?? [])
            .filter((request) => !appId || request.appKey === appId)
            .map(mapAccessRequest),
          nextCursor: null,
        }),
      },
    );
  });

  routes.post("/app-access-requests", async (c) => {
    const body =
      (await readJson<{ botId?: unknown; appId?: unknown }>(c)) ?? {};
    return relay<{ request: V1AccessRequest }>(
      c,
      deps,
      "/api/plugins/access-requests",
      {
        method: "POST",
        body: { agentId: body.botId, app: body.appId },
        status: 200,
        fallback: appsUnconfigured,
        map: (data) => mapAccessRequest(data.request),
      },
    );
  });

  routes.delete("/app-access-requests/:appAccessRequestId", async (c) =>
    relay(
      c,
      deps,
      `/api/plugins/access-requests/${seg(c.req.param("appAccessRequestId"))}`,
      { method: "DELETE", status: 204, fallback: appsUnconfigured },
    ),
  );

  routes.post("/app-access-requests/:appAccessRequestId/approve", async (c) => {
    const refused = requireAdmin(c, "Only an admin can approve a request.");
    if (refused) return refused;
    const body = (await readJson<{ actions?: unknown }>(c)) ?? {};
    return relay<{
      request: V1AccessRequest;
      enabled?: boolean;
      granted?: string[];
    }>(
      c,
      deps,
      `/api/plugins/access-requests/${seg(c.req.param("appAccessRequestId"))}/approve`,
      {
        method: "POST",
        body: body.actions !== undefined ? { refs: body.actions } : {},
        fallback: appsUnconfigured,
        map: mapApprovalAnswer,
      },
    );
  });

  routes.post("/app-access-requests/:appAccessRequestId/dismiss", async (c) => {
    const refused = requireAdmin(c, "Only an admin can dismiss a request.");
    if (refused) return refused;
    return relay<{ request: V1AccessRequest }>(
      c,
      deps,
      `/api/plugins/access-requests/${seg(c.req.param("appAccessRequestId"))}/dismiss`,
      {
        method: "POST",
        fallback: appsUnconfigured,
        map: (data) => mapAccessRequest(data.request),
      },
    );
  });

  // ── Shared use ────────────────────────────────────────────────────────────

  routes.get("/shared-use-requests", async (c) => {
    const refused = requireAdmin(
      c,
      "Only an admin can read shared-use requests.",
    );
    if (refused) return refused;
    return relay<{ requests?: unknown[] }>(
      c,
      deps,
      "/api/approvals/shared-use",
      {
        method: "GET",
        fallback: (ctx) => ctx.json(emptyPage("sharedUseRequests")),
        map: (data) => ({
          sharedUseRequests: data?.requests ?? [],
          nextCursor: null,
        }),
      },
    );
  });

  routes.post("/shared-use-requests", async (c) => {
    const body = (await readJson<Record<string, unknown>>(c)) ?? {};
    return relay<{ id: string; created: boolean }>(
      c,
      deps,
      "/api/approvals/shared-use",
      {
        method: "POST",
        body: {
          botId: body.botId,
          serverId: body.serverId,
          reason: body.reason,
        },
        status: 200,
        fallback: sharedUnconfigured,
        map: (data) => ({ id: data.id, created: Boolean(data.created) }),
      },
    );
  });

  for (const decision of ["approve", "decline"] as const) {
    routes.post(
      `/shared-use-requests/:sharedUseRequestId/${decision}`,
      async (c) => {
        const refused = requireAdmin(
          c,
          `Only an admin can ${decision} a shared-use request.`,
        );
        if (refused) return refused;
        return relay<{ request: unknown }>(
          c,
          deps,
          `/api/approvals/shared-use/${seg(c.req.param("sharedUseRequestId"))}/${decision}`,
          {
            method: "POST",
            fallback: sharedUnconfigured,
            map: (data) => data.request,
          },
        );
      },
    );
  }

  routes.get("/bots/:botId/shared-use", async (c) =>
    relay<{ apps?: unknown[]; pending?: unknown[] }>(
      c,
      deps,
      `/api/approvals/shared-use/bot/${seg(c.req.param("botId"))}`,
      {
        method: "GET",
        fallback: (ctx) => ctx.json({ apps: [], pending: [] }),
        map: (data) => ({
          apps: data?.apps ?? [],
          pending: data?.pending ?? [],
        }),
      },
    ),
  );

  return routes;
}

/**
 * A write whose v1 route is not mounted answers `fallback`; any other refusal is passed on.
 * (`delegateV1Json` has already turned the v1 answer into a problem; an unmounted route's
 * problem carries Hono's plain "404 Not Found" text as its detail.)
 */
async function unconfiguredOr(
  c: V2Context,
  response: Response,
  fallback: (c: V2Context) => Response,
): Promise<Response> {
  if (response.status === 404) {
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as { detail?: string } | null;
    if (body?.detail === "404 Not Found") return fallback(c);
  }
  return response;
}
