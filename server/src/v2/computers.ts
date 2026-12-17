import { Hono } from "hono";
import {
  emptyPage,
  isUnmounted,
  notAvailable,
  readJson,
  relay,
  requireAdmin,
  seg,
} from "./extension-kit";
import {
  delegateV1,
  resolvePersonId,
  toProblemResponse,
  type V2Context,
  type V2Deps,
  type V2Variables,
} from "./org";

/**
 * `/api/v2` adapters for the computer surface: Computers, Browsers, Components, Host access,
 * Recorder, Saved logins, Sign-in requests and Credentials.
 *
 * Every operation delegates to the v1 route that owns the domain:
 * - `/api/computers` (the governed computer gateway, its Bot browser under `/:botId/browser`)
 * - `/api/browser` (a person's own OpenBot browser)
 * - `/api/components`, `/api/sandboxed` (generative UI components)
 * - `/api/host-access` (folders on the person's own machine through OpenBot Desktop)
 * - `/api/recorder` (the Recorder extension's connections and reports)
 * - `/api/passwords`, `/api/sign-in-requests` (the password manager)
 * - `/api/admin/credentials` (the organization's vault)
 *
 * The gateway, browser, recorder, host-access and password routes are mounted only where their
 * service is configured. Reads then answer an empty, schema-valid page; per-Bot reads and writes
 * answer a 503 problem (`computer_not_configured` and friends). Never a raw 404.
 */

const NO_COMPUTER = "This OpenBot has no computer set up for its Bots.";

const query = (c: V2Context) => new URL(c.req.url).searchParams;

function computerUnavailable(c: V2Context) {
  return notAvailable(c, NO_COMPUTER, "computer_not_configured", 503);
}

/** Runs `handler` only for the caller's own `:personId` (`me` or their id). */
function forSelf(
  handler: (c: V2Context, personId: string) => Response | Promise<Response>,
) {
  return (c: V2Context) => {
    const resolved = resolvePersonId(c, c.req.param("personId") ?? "", {
      selfOnly: true,
    });
    if (!resolved.ok) return resolved.response;
    return handler(c, resolved.personId);
  };
}

// ── Components ───────────────────────────────────────────────────────────────

type V1Component = {
  name: string;
  title: string;
  kind: string;
  draftDescription?: string;
  publishedDescription?: string | null;
  description?: string | null;
  published: boolean;
  publishedAt: string | null;
  updatedBy: string | null;
  updatedAt: string;
  hasUnpublishedChanges?: boolean | null;
  withheldFrom?: string[] | null;
  functions?: string[] | null;
  source?: unknown;
  draft?: unknown;
  draftSource?: unknown;
};

/** Maps a v1 `ComponentRecord` to the v2 `Component`. */
function mapComponent(row: V1Component) {
  return {
    name: row.name,
    title: row.title,
    kind: row.kind,
    published: row.published,
    publishedAt: row.publishedAt ?? null,
    description:
      row.description !== undefined
        ? row.description
        : (row.publishedDescription ?? null),
    source: row.source ?? null,
    draft:
      row.draft !== undefined
        ? row.draft
        : row.draftDescription !== undefined
          ? {
              title: row.title,
              description: row.draftDescription,
              source: row.draftSource ?? null,
            }
          : null,
    hasUnpublishedChanges: row.hasUnpublishedChanges ?? null,
    withheldFrom: row.withheldFrom ?? null,
    functions: row.functions ?? null,
    updatedBy: row.updatedBy ?? null,
    updatedAt: row.updatedAt,
  };
}

// ── Credentials ──────────────────────────────────────────────────────────────

type V1Credential = {
  id: string;
  kind: string;
  provider: string;
  keyId: string;
  metadata?: Record<string, unknown>;
  createdAt?: string | null;
  revokedAt?: string | null;
};

type V1CredentialList = {
  credentials: V1Credential[];
  modelKey?: { provider: "openai" | "anthropic"; keyId: string };
};

/**
 * The vault does not report when a credential was added; v2 requires a timestamp, so the epoch
 * stands in (the same choice `models.ts` makes for a connection with no recorded time).
 */
function mapCredential(row: V1Credential) {
  return {
    id: row.id,
    kind: row.kind,
    provider: row.provider,
    keyId: row.keyId,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt ?? new Date(0).toISOString(),
    revokedAt: row.revokedAt ?? null,
  };
}

// ── Recorder (public: connect code or Recorder token) ────────────────────────

/**
 * Recorder operations authenticated by a connect code or a Recorder token rather than a session.
 * Mounted before the v2 session guard; v1's `requireRecorder` does the authentication.
 */
export function createV2RecorderPublicRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();
  const unavailable = (c: V2Context) =>
    notAvailable(
      c,
      "This OpenBot does not accept the Recorder.",
      "recorder_not_configured",
      503,
    );

  // POST /recorder-connections — exchange a connect code for a Recorder token
  routes.post("/recorder-connections", async (c) =>
    relay(c, deps, "/api/recorder/connections", {
      method: "POST",
      body: (await readJson(c)) ?? {},
      status: 201,
      fallback: unavailable,
    }),
  );

  // DELETE /recorder-connections/current — the Recorder disconnecting itself
  routes.delete("/recorder-connections/current", (c) =>
    relay(c, deps, "/api/recorder/connections/current", {
      method: "DELETE",
      status: 204,
      fallback: unavailable,
    }),
  );

  // GET /recorder/me
  routes.get("/recorder/me", (c) =>
    relay(c, deps, "/api/recorder/me", { fallback: unavailable }),
  );

  // GET /recorder/learning
  routes.get("/recorder/learning", (c) =>
    relay(c, deps, "/api/recorder/learning", { fallback: unavailable }),
  );

  // POST /recorder/activity
  routes.post("/recorder/activity", async (c) =>
    relay(c, deps, "/api/recorder/activity", {
      method: "POST",
      body: (await readJson(c)) ?? {},
      status: 204,
      fallback: unavailable,
    }),
  );

  return routes;
}

export function createV2ComputerRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  /** POSTs the request body (or `{}`) to a per-Bot computer route. */
  const computerAction = (v1Suffix: string) => async (c: V2Context) =>
    relay(
      c,
      deps,
      `/api/computers/${seg(c.req.param("botId") ?? "")}${v1Suffix}`,
      {
        method: "POST",
        body: (await readJson(c)) ?? {},
        fallback: computerUnavailable,
      },
    );

  /** GETs a per-Bot computer route, forwarding the query string. */
  const computerRead = (v1Suffix: string) => (c: V2Context) =>
    relay(
      c,
      deps,
      `/api/computers/${seg(c.req.param("botId") ?? "")}${v1Suffix}`,
      { query: query(c), fallback: computerUnavailable },
    );

  // ── Computers (organization fleet) ─────────────────────────────────────────

  // GET /computers
  routes.get("/computers", async (c) => {
    const denied = requireAdmin(c, "Only an admin can see the computers.");
    if (denied) return denied;
    return relay<{ isolation: string; computers: unknown[] }>(
      c,
      deps,
      "/api/computers/fleet",
      {
        map: (data) => ({
          computers: data?.computers ?? [],
          isolation: data?.isolation ?? "per-person",
          nextCursor: null,
        }),
        fallback: (ctx) =>
          ctx.json({ ...emptyPage("computers"), isolation: "per-person" }),
      },
    );
  });

  for (const action of ["stop", "reset", "update"] as const) {
    // POST /computers/{stop,reset,update}
    routes.post(`/computers/${action}`, async (c) => {
      const denied = requireAdmin(c, "Only an admin can manage computers.");
      if (denied) return denied;
      const body = (await readJson<Record<string, unknown>>(c)) ?? {};
      return relay(c, deps, "/api/computers/fleet", {
        method: "POST",
        body: { ...body, action },
        fallback: computerUnavailable,
      });
    });
  }

  // GET /computers/:botId
  routes.get("/computers/:botId", (c) =>
    relay<Record<string, unknown>>(
      c,
      deps,
      `/api/computers/${seg(c.req.param("botId"))}/status`,
      {
        map: (data) => ({ ...data, botId: c.req.param("botId") }),
        fallback: computerUnavailable,
      },
    ),
  );

  // POST /computers/:botId/wake — answers the computer's state at once; the gateway starts a
  // sleeping computer on the Bot's next action, so no separate v1 wake exists.
  routes.post("/computers/:botId/wake", (c) =>
    relay<Record<string, unknown>>(
      c,
      deps,
      `/api/computers/${seg(c.req.param("botId"))}/status`,
      {
        method: "GET",
        map: (data) => ({ ...data, botId: c.req.param("botId") }),
        fallback: computerUnavailable,
      },
    ),
  );

  routes.get("/computers/:botId/screenshot", computerRead("/screenshot"));
  routes.get("/computers/:botId/page-frames/:toolCallId", (c) =>
    relay(
      c,
      deps,
      `/api/computers/${seg(c.req.param("botId"))}/page-frame/${seg(c.req.param("toolCallId"))}`,
      { fallback: (ctx) => ctx.json({ frame: null }) },
    ),
  );
  routes.get("/computers/:botId/page", computerRead("/read"));
  routes.get("/computers/:botId/control", computerRead("/control"));
  routes.post(
    "/computers/:botId/control/request",
    computerAction("/control/request"),
  );
  routes.post(
    "/computers/:botId/control/take",
    computerAction("/control/take"),
  );
  routes.post(
    "/computers/:botId/control/release",
    computerAction("/control/release"),
  );
  routes.post(
    "/computers/:botId/control/cancel",
    computerAction("/control/cancel"),
  );
  routes.post(
    "/computers/:botId/control/secret",
    computerAction("/control/secret"),
  );
  routes.post(
    "/computers/:botId/human-input/secret",
    computerAction("/human/secret"),
  );
  routes.post("/computers/:botId/human-input/:kind", (c) =>
    computerAction(`/human/${seg(c.req.param("kind"))}`)(c),
  );
  routes.post("/computers/:botId/snapshot", computerAction("/snapshot"));
  routes.post("/computers/:botId/navigate", computerAction("/navigate"));
  routes.post("/computers/:botId/click", computerAction("/click"));
  routes.post("/computers/:botId/type", computerAction("/type"));
  routes.post("/computers/:botId/key", computerAction("/key"));
  routes.post("/computers/:botId/scroll", computerAction("/scroll"));
  routes.post("/computers/:botId/exec", computerAction("/exec"));
  routes.post("/computers/:botId/files/list", computerAction("/files/list"));
  routes.post("/computers/:botId/files/read", computerAction("/files/read"));
  routes.post("/computers/:botId/files/write", computerAction("/files/write"));

  // ── Browsers ───────────────────────────────────────────────────────────────

  // GET /computers/:botId/browser
  routes.get("/computers/:botId/browser", (c) =>
    relay(c, deps, `/api/computers/${seg(c.req.param("botId"))}/browser`, {
      fallback: (ctx) =>
        ctx.json({
          open: false,
          tabs: [],
          mine: false,
          recordingIsMine: false,
        }),
    }),
  );
  for (const action of [
    "tabs",
    "navigate",
    "recording",
    "narration",
    "clear",
  ]) {
    routes.post(
      `/computers/:botId/browser/${action}`,
      computerAction(`/browser/${action}`),
    );
  }

  // GET /people/:personId/browser
  routes.get(
    "/people/:personId/browser",
    forSelf((c) =>
      relay(c, deps, "/api/browser", {
        fallback: (ctx) =>
          ctx.json({
            open: false,
            tabs: [],
            available: false,
            computerId: "",
          }),
      }),
    ),
  );
  for (const action of [
    "open",
    "tabs",
    "navigate",
    "recording",
    "narration",
    "clear",
  ]) {
    routes.post(
      `/people/:personId/browser/${action}`,
      forSelf(async (c) =>
        relay(c, deps, `/api/browser/${action}`, {
          method: "POST",
          body: (await readJson(c)) ?? {},
          fallback: (ctx) =>
            notAvailable(
              ctx,
              "This OpenBot has no browser set up for people.",
              "browser_not_configured",
              503,
            ),
        }),
      ),
    );
  }

  // ── Components ─────────────────────────────────────────────────────────────

  const componentsUnavailable = (c: V2Context) =>
    notAvailable(
      c,
      "This OpenBot does not keep a component catalogue.",
      "components_not_configured",
      503,
    );

  /** Reads the v1 catalogue and answers one component, mapped, or a 404 problem. */
  const answerComponent = async (c: V2Context, name: string) =>
    relay<{ components: V1Component[] }>(c, deps, "/api/components", {
      method: "GET",
      fallback: componentsUnavailable,
      map: (data) => {
        const found = (data?.components ?? []).find((row) => row.name === name);
        return found ? mapComponent(found) : null;
      },
    }).then(async (response) => {
      if (response.status !== 200) return response;
      const body = await response.clone().json();
      if (body === null) {
        return notAvailable(
          c,
          "There is no such component.",
          "component_not_found",
          404,
        );
      }
      return response;
    });

  /** Runs a v1 component write, then answers the component as it now is. */
  const writeThenAnswer = async (
    c: V2Context,
    v1Path: string,
    options: { method: string; body?: unknown },
  ) => {
    const name = c.req.param("componentId") ?? "";
    const response = await delegateV1(c, deps, v1Path, options);
    if (isUnmounted(response)) return componentsUnavailable(c);
    if (response.status >= 400) return toProblemResponse(c, response);
    return answerComponent(c, name);
  };

  // GET /components
  routes.get("/components", (c) =>
    relay<{ components: V1Component[] }>(c, deps, "/api/components", {
      map: (data) => ({
        components: (data?.components ?? []).map(mapComponent),
        nextCursor: null,
      }),
      fallback: (ctx) => ctx.json(emptyPage("components")),
    }),
  );

  // POST /components/announce
  routes.post("/components/announce", async (c) =>
    relay<{ added?: string[] }>(c, deps, "/api/components/catalogue", {
      method: "PUT",
      body: (await readJson(c)) ?? {},
      map: (data) => ({ added: data?.added ?? [] }),
      fallback: (ctx) => ctx.json({ added: [] }),
    }),
  );

  // GET /components/:componentId
  routes.get("/components/:componentId", (c) =>
    answerComponent(c, c.req.param("componentId")),
  );

  // DELETE /components/:componentId — only components authored in the browser can be deleted
  routes.delete("/components/:componentId", (c) =>
    relay(c, deps, `/api/sandboxed/${seg(c.req.param("componentId"))}`, {
      method: "DELETE",
      status: 204,
      fallback: componentsUnavailable,
    }),
  );

  // PUT /components/:componentId/draft
  routes.put("/components/:componentId/draft", async (c) =>
    writeThenAnswer(
      c,
      `/api/components/${seg(c.req.param("componentId"))}/draft`,
      { method: "PUT", body: (await readJson(c)) ?? {} },
    ),
  );

  // POST /components/:componentId/publish | unpublish
  for (const [action, published] of [
    ["publish", true],
    ["unpublish", false],
  ] as const) {
    routes.post(`/components/:componentId/${action}`, (c) =>
      writeThenAnswer(
        c,
        `/api/components/${seg(c.req.param("componentId"))}/publication`,
        { method: "POST", body: { published } },
      ),
    );
  }

  /** The build's data functions, each marked with whether this component holds it. */
  const componentFunctions = async (c: V2Context, name: string) => {
    const [fnRes, listRes] = await Promise.all([
      delegateV1(c, deps, "/api/components/functions", { method: "GET" }),
      delegateV1(c, deps, "/api/components", { method: "GET" }),
    ]);
    if (isUnmounted(fnRes) || isUnmounted(listRes)) return null;
    if (fnRes.status >= 400) return toProblemResponse(c, fnRes);
    if (listRes.status >= 400) return toProblemResponse(c, listRes);
    const fns =
      (
        (await fnRes.json()) as {
          functions?: { name: string; description: string; reads: string }[];
        }
      ).functions ?? [];
    const component = (
      ((await listRes.json()) as { components?: V1Component[] }).components ??
      []
    ).find((row) => row.name === name);
    if (!component) {
      return notAvailable(
        c,
        "There is no such component.",
        "component_not_found",
        404,
      );
    }
    const granted = new Set(component.functions ?? []);
    return fns.map((fn) => ({
      name: fn.name,
      description: fn.description,
      reads: fn.reads,
      granted: granted.has(fn.name),
    }));
  };

  // GET /components/:componentId/functions
  routes.get("/components/:componentId/functions", async (c) => {
    const result = await componentFunctions(c, c.req.param("componentId"));
    if (result === null) return c.json(emptyPage("functions"));
    if (result instanceof Response) return result;
    return c.json({ functions: result, nextCursor: null });
  });

  /** Grants or revokes one function, then answers that function's entry. */
  const functionWrite = (grant: boolean) => async (c: V2Context) => {
    const name = c.req.param("componentId") ?? "";
    const fn = c.req.param("functionId") ?? "";
    const response = await delegateV1(
      c,
      deps,
      grant
        ? `/api/components/${seg(name)}/functions`
        : `/api/components/${seg(name)}/functions/${seg(fn)}`,
      grant ? { method: "POST", body: { function: fn } } : { method: "DELETE" },
    );
    if (isUnmounted(response)) return componentsUnavailable(c);
    if (response.status >= 400) return toProblemResponse(c, response);
    if (!grant) return c.body(null, 204);
    const result = await componentFunctions(c, name);
    if (result === null) return componentsUnavailable(c);
    if (result instanceof Response) return result;
    const entry = result.find((row) => row.name === fn);
    return c.json(
      entry ?? { name: fn, description: "", reads: "", granted: true },
    );
  };

  // PUT|DELETE /components/:componentId/functions/:functionId
  routes.put(
    "/components/:componentId/functions/:functionId",
    functionWrite(true),
  );
  routes.delete(
    "/components/:componentId/functions/:functionId",
    functionWrite(false),
  );

  // GET /bots/:botId/components
  routes.get("/bots/:botId/components", (c) =>
    relay<{ components?: unknown[] }>(
      c,
      deps,
      `/api/components/for-agent/${seg(c.req.param("botId"))}`,
      {
        map: (data) => ({
          components: data?.components ?? [],
          nextCursor: null,
        }),
        fallback: (ctx) => ctx.json(emptyPage("components")),
      },
    ),
  );

  // PUT /bots/:botId/components/:componentId — stop holding the Bot back
  routes.put("/bots/:botId/components/:componentId", (c) =>
    relay(
      c,
      deps,
      `/api/components/${seg(c.req.param("componentId"))}/grants`,
      {
        method: "POST",
        body: { agentId: c.req.param("botId") },
        status: 204,
        fallback: componentsUnavailable,
      },
    ),
  );

  // DELETE /bots/:botId/components/:componentId — hold the Bot back
  routes.delete("/bots/:botId/components/:componentId", (c) =>
    relay(
      c,
      deps,
      `/api/components/${seg(c.req.param("componentId"))}/grants/${seg(c.req.param("botId"))}`,
      { method: "DELETE", status: 204, fallback: componentsUnavailable },
    ),
  );

  // POST /bots/:botId/components/:componentId/check
  routes.post("/bots/:botId/components/:componentId/check", async (c) => {
    const body = (await readJson<{ functions?: unknown }>(c)) ?? {};
    return relay<{ allowed: boolean; reason?: string | null }>(
      c,
      deps,
      `/api/components/${seg(c.req.param("componentId"))}/decision`,
      {
        method: "POST",
        body: {
          agentId: c.req.param("botId"),
          ...(body.functions !== undefined
            ? { functions: body.functions }
            : {}),
        },
        map: (data) => ({
          allowed: Boolean(data?.allowed),
          reason: data?.reason ?? null,
        }),
        fallback: componentsUnavailable,
      },
    );
  });

  // POST /bots/:botId/components/:componentId/call
  routes.post("/bots/:botId/components/:componentId/call", async (c) => {
    const body =
      (await readJson<{ function?: unknown; arguments?: unknown }>(c)) ?? {};
    return relay<{ allowed: boolean; data?: unknown; reason?: string | null }>(
      c,
      deps,
      `/api/components/${seg(c.req.param("componentId"))}/call`,
      {
        method: "POST",
        body: {
          agentId: c.req.param("botId"),
          function: body.function,
          ...(body.arguments !== undefined ? { args: body.arguments } : {}),
        },
        map: (data) => ({
          allowed: Boolean(data?.allowed),
          data: data?.data ?? null,
          reason: data?.reason ?? null,
        }),
        fallback: componentsUnavailable,
      },
    );
  });

  // ── Host access ────────────────────────────────────────────────────────────

  const noHost = (c: V2Context) =>
    notAvailable(
      c,
      "Local computer access needs OpenBot Desktop.",
      "host_access_not_configured",
      503,
    );

  routes.get(
    "/people/:personId/host-access",
    forSelf((c) =>
      relay(c, deps, "/api/host-access", {
        fallback: (ctx) =>
          ctx.json({
            connected: false,
            desktop: false,
            grants: [],
            pending: [],
          }),
      }),
    ),
  );
  routes.post(
    "/people/:personId/host-access/grants",
    forSelf(async (c) =>
      relay<{ grant: unknown }>(c, deps, "/api/host-access/grants", {
        method: "POST",
        body: (await readJson(c)) ?? {},
        map: (data) => data?.grant,
        status: 201,
        fallback: noHost,
      }),
    ),
  );
  routes.delete(
    "/people/:personId/host-access/grants/:hostAccessGrantId",
    forSelf((c) =>
      relay(
        c,
        deps,
        `/api/host-access/grants/${seg(c.req.param("hostAccessGrantId") ?? "")}`,
        { method: "DELETE", status: 204, fallback: noHost },
      ),
    ),
  );
  routes.post(
    "/people/:personId/host-access/stop",
    forSelf((c) =>
      relay(c, deps, "/api/host-access/stop", {
        method: "POST",
        status: 204,
        fallback: noHost,
      }),
    ),
  );

  // ── Recorder (session) ─────────────────────────────────────────────────────

  const noRecorder = (c: V2Context) =>
    notAvailable(
      c,
      "This OpenBot does not accept the Recorder.",
      "recorder_not_configured",
      503,
    );

  routes.post(
    "/people/:personId/recorder-connect-codes",
    forSelf(async (c) =>
      relay(c, deps, "/api/recorder/connect-codes", {
        method: "POST",
        body: (await readJson(c)) ?? {},
        status: 201,
        fallback: noRecorder,
      }),
    ),
  );
  routes.get(
    "/people/:personId/recorder-connections",
    forSelf((c) =>
      relay<{ connections?: unknown[]; extensionIds?: string[] }>(
        c,
        deps,
        "/api/recorder/connections",
        {
          map: (data) => ({
            recorderConnections: data?.connections ?? [],
            extensionIds: data?.extensionIds ?? [],
            nextCursor: null,
          }),
          fallback: (ctx) =>
            ctx.json({ ...emptyPage("recorderConnections"), extensionIds: [] }),
        },
      ),
    ),
  );
  routes.delete(
    "/people/:personId/recorder-connections/:recorderConnectionId",
    forSelf((c) =>
      relay(
        c,
        deps,
        `/api/recorder/connections/${seg(c.req.param("recorderConnectionId") ?? "")}`,
        { method: "DELETE", status: 204, fallback: noRecorder },
      ),
    ),
  );
  routes.get(
    "/people/:personId/recordings",
    forSelf(async (c) => {
      const cursor = query(c).get("cursor");
      const response = await delegateV1(c, deps, "/api/recorder/recordings", {
        method: "GET",
        ...(cursor ? { query: new URLSearchParams({ cursor }) } : {}),
      });
      // No recording store, or no Recorder at all: an empty page that says so.
      if (isUnmounted(response) || response.status === 503) {
        return c.json({
          ...emptyPage("recordings"),
          unavailable: "unavailable",
        });
      }
      if (response.status >= 400) return toProblemResponse(c, response);
      const data = (await response.json()) as {
        recordings?: unknown[];
        nextCursor?: string | null;
        unavailable?: string;
      };
      return c.json({
        recordings: data?.recordings ?? [],
        ...(data?.unavailable ? { unavailable: data.unavailable } : {}),
        nextCursor: data?.nextCursor ?? null,
      });
    }),
  );

  // ── Saved logins ───────────────────────────────────────────────────────────

  const noPasswords = (c: V2Context) =>
    notAvailable(
      c,
      "This OpenBot has no password manager.",
      "password_manager_not_configured",
      503,
    );

  routes.get(
    "/people/:personId/saved-logins",
    forSelf((c) =>
      relay<{ logins?: unknown[]; passwordManager?: boolean }>(
        c,
        deps,
        "/api/passwords",
        {
          map: (data) => ({
            savedLogins: data?.logins ?? [],
            passwordManager: Boolean(data?.passwordManager),
            nextCursor: null,
          }),
          fallback: (ctx) =>
            ctx.json({ ...emptyPage("savedLogins"), passwordManager: false }),
        },
      ),
    ),
  );
  routes.delete(
    "/people/:personId/saved-logins/:savedLoginId",
    forSelf((c) =>
      relay(
        c,
        deps,
        `/api/passwords/${seg(c.req.param("savedLoginId") ?? "")}`,
        { method: "DELETE", status: 204, fallback: noPasswords },
      ),
    ),
  );

  // ── Sign-in requests ───────────────────────────────────────────────────────

  routes.get(
    "/people/:personId/sign-in-requests",
    forSelf((c) =>
      relay<{ requests?: unknown[] }>(c, deps, "/api/sign-in-requests", {
        map: (data) => ({
          signInRequests: data?.requests ?? [],
          nextCursor: null,
        }),
        fallback: (ctx) => ctx.json(emptyPage("signInRequests")),
      }),
    ),
  );
  routes.post(
    "/people/:personId/sign-in-requests",
    forSelf(async (c) =>
      relay(c, deps, "/api/sign-in-requests", {
        method: "POST",
        body: (await readJson(c)) ?? {},
        map: (data) => ({ signInRequest: data }),
        status: 201,
        fallback: noPasswords,
      }),
    ),
  );
  routes.get(
    "/people/:personId/sign-in-requests/:signInRequestId",
    forSelf((c) =>
      relay(
        c,
        deps,
        `/api/sign-in-requests/${seg(c.req.param("signInRequestId") ?? "")}`,
        {
          map: (data) => ({ signInRequest: data }),
          fallback: noPasswords,
        },
      ),
    ),
  );
  for (const action of [
    "submit",
    "code",
    "use-saved",
    "take-over",
    "finish",
    "cancel",
  ]) {
    routes.post(
      `/people/:personId/sign-in-requests/:signInRequestId/${action}`,
      forSelf(async (c) =>
        relay(
          c,
          deps,
          `/api/sign-in-requests/${seg(c.req.param("signInRequestId") ?? "")}/${action}`,
          {
            method: "POST",
            body: (await readJson(c)) ?? {},
            map: (data) => ({ signInRequest: data }),
            fallback: noPasswords,
          },
        ),
      ),
    );
  }

  // ── Credentials (admin) ────────────────────────────────────────────────────

  const vaultAdminOnly = (c: V2Context) =>
    requireAdmin(c, "Only an admin can manage the vault.");

  routes.get("/credentials", (c) => {
    const denied = vaultAdminOnly(c);
    if (denied) return denied;
    return relay<V1CredentialList>(c, deps, "/api/admin/credentials", {
      map: (data) => ({
        credentials: (data?.credentials ?? []).map(mapCredential),
        nextCursor: null,
      }),
    });
  });

  routes.post("/credentials", async (c) => {
    const denied = vaultAdminOnly(c);
    if (denied) return denied;
    const body =
      (await readJson<{
        kind?: unknown;
        provider?: unknown;
        keyId?: unknown;
        metadata?: unknown;
        secret?: unknown;
      }>(c)) ?? {};
    return relay<{ credential: V1Credential }>(
      c,
      deps,
      "/api/admin/credentials",
      {
        method: "POST",
        body: {
          kind: body.kind,
          provider: body.provider,
          ...(body.keyId !== undefined ? { keyId: body.keyId } : {}),
          metadata: body.metadata ?? {},
          plaintext: body.secret,
        },
        map: (data) => mapCredential(data.credential),
        status: 201,
      },
    );
  });

  routes.post("/credentials/:credentialId/revoke", async (c) => {
    const denied = vaultAdminOnly(c);
    if (denied) return denied;
    const credentialId = c.req.param("credentialId");
    const revoked = await delegateV1(
      c,
      deps,
      `/api/admin/credentials/${seg(credentialId)}/revoke`,
      { method: "POST" },
    );
    if (revoked.status >= 400) return toProblemResponse(c, revoked);
    const { credential } = (await revoked.json()) as {
      credential: { id: string; revokedAt: string };
    };
    // v1 answers only the id and when; the record comes from the vault's list.
    const list = await delegateV1(c, deps, "/api/admin/credentials", {
      method: "GET",
    });
    const rows =
      list.status < 400
        ? (((await list.json()) as V1CredentialList).credentials ?? [])
        : [];
    const row = rows.find((candidate) => candidate.id === credential.id);
    return c.json(
      mapCredential({
        ...(row ?? {
          id: credential.id,
          kind: "model",
          provider: "",
          keyId: "",
        }),
        revokedAt: credential.revokedAt,
      }),
    );
  });

  routes.get("/model-key", async (c) => {
    const denied = vaultAdminOnly(c);
    if (denied) return denied;
    const response = await delegateV1(c, deps, "/api/admin/credentials", {
      method: "GET",
    });
    if (response.status >= 400) return toProblemResponse(c, response);
    const data = (await response.json()) as V1CredentialList;
    if (!data.modelKey) {
      return notAvailable(
        c,
        "This OpenBot's Bots do not read a model key from the vault.",
        "model_key_not_configured",
        404,
      );
    }
    const { provider, keyId } = data.modelKey;
    const set = (data.credentials ?? []).some(
      (row) =>
        row.kind === "model" &&
        row.keyId === keyId &&
        row.provider === provider &&
        !row.revokedAt,
    );
    return c.json({ provider, keyId, set });
  });

  return routes;
}
