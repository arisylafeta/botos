import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { BotLifecycleServices } from "../agents/lifecycle-routes";
import type { AgentProfileStore } from "../agents/profile-store";
import type { AuditStore } from "../audit";
import type { AppVariables, AuthService } from "../auth/guards";
import type { IdentityProviderStore } from "../auth/identity-provider-store";
import type { ChannelEventHub } from "../channels/events";
import type { GroupConversations } from "../channels/group";
import type { ModelChoices } from "../channels/model-choice";
import type { ChannelStore } from "../channels/routes";
import type { DeploymentConfig } from "../config";
import type { IdentityStore } from "../identity/store";
import type { ModelCatalogueReader } from "../model-catalogue";
import type { OnboardingStore } from "../people/onboarding";
import type { ProfileStore } from "../people/profile";
import type { PeopleStore } from "../people/store";
import type { SelfHostBanner } from "../self-host-banner";
import type { SetupSources } from "../setup/checklist";
import type { UserInstructionsStore } from "../user-instructions";
import type { UserPreferencesStore } from "../user-preferences";

export const DEFAULT_ORGANIZATION_ID = "default";

export type V2Variables = AppVariables & {
  organizationId: string;
};

export type V2Context = Context<{ Variables: V2Variables }>;

export type V2Deps = {
  config: DeploymentConfig;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  /** Delegates to the mounted v1 Hono app while preserving connection bindings. */
  v1Fetch: (request: Request, env?: unknown) => Response | Promise<Response>;
  auth?: AuthService;
  peopleStore?: PeopleStore;
  onboardingStore?: OnboardingStore;
  profileStore?: ProfileStore;
  userInstructions?: UserInstructionsStore;
  userPreferences?: UserPreferencesStore;
  identityProviders?: IdentityProviderStore;
  selfHostBanner?: SelfHostBanner;
  agentProfileStore?: AgentProfileStore;
  channelStore?: ChannelStore;
  channelEvents?: ChannelEventHub;
  auditStore?: AuditStore;
  identity?: IdentityStore;
  hasComputerGateway?: boolean;
  hasBuiltInBots?: boolean;
  coworker?: {
    setup?: SetupSources;
    models?: ModelCatalogueReader;
    modelChoices?: ModelChoices;
    lifecycle?: BotLifecycleServices;
    groups?: GroupConversations;
  };
};

const STATUS_TITLES: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  413: "Payload Too Large",
  422: "Unprocessable Entity",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
};

export type ProblemOptions = {
  type?: string;
  title?: string;
  code?: string;
  extra?: Record<string, unknown>;
};

/**
 * RFC-9457 `application/problem+json` response builder for all `/api/v2` errors.
 */
export function problem(
  context: Context,
  status: ContentfulStatusCode,
  detail: string,
  options: ProblemOptions = {},
): Response {
  const payload: Record<string, unknown> = {
    type: options.type ?? "about:blank",
    title: options.title ?? STATUS_TITLES[status] ?? "Error",
    status,
    detail,
    ...(options.code ? { code: options.code } : {}),
    ...(options.extra ?? {}),
  };
  return context.body(JSON.stringify(payload), status, {
    "content-type": "application/problem+json; charset=utf-8",
  });
}

/**
 * Wraps `requireUser` so any 401/403/503 refusal emitted by the auth middleware
 * is returned as RFC-9457 `application/problem+json`.
 */
export function createV2RequireUser(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
): MiddlewareHandler<{ Variables: V2Variables }> {
  return async (context, next) => {
    const result = await requireUser(
      context as unknown as Context<{ Variables: AppVariables }>,
      next,
    );
    if (result instanceof Response && result.status >= 400) {
      return toProblemResponse(context, result);
    }
    if (context.res && context.res.status >= 400) {
      const contentType = context.res.headers.get("content-type") ?? "";
      if (!contentType.includes("application/problem+json")) {
        context.res = await toProblemResponse(context, context.res);
      }
    }
    return result;
  };
}

/**
 * Resolves `:organizationId` in `/api/v2/organizations/:organizationId/*`.
 * `"default"` maps to the active workspace organization.
 */
export const resolveOrganization: MiddlewareHandler<{
  Variables: V2Variables;
}> = async (context, next) => {
  const organizationId = context.req.param("organizationId");
  if (!organizationId || organizationId !== DEFAULT_ORGANIZATION_ID) {
    return problem(context, 404, "Organization not found.", {
      code: "organization_not_found",
    });
  }
  context.set("organizationId", DEFAULT_ORGANIZATION_ID);
  return next();
};

/**
 * Converts a non-ok v1 JSON/text Response into an RFC-9457 `application/problem+json` Response,
 * preserving status, `code`, and any additional structured fields.
 */
export async function toProblemResponse(
  context: Context,
  response: Response,
): Promise<Response> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/problem+json")) {
    return response;
  }
  const status = (
    response.status >= 400 && response.status <= 599 ? response.status : 500
  ) as ContentfulStatusCode;
  const parsed = (await response
    .clone()
    .json()
    .catch(() => null)) as Record<string, unknown> | null;

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const detail =
      typeof parsed.detail === "string"
        ? parsed.detail
        : typeof parsed.error === "string"
          ? parsed.error
          : (STATUS_TITLES[status] ?? "Request failed.");
    const {
      error: _error,
      detail: _detail,
      type: rawType,
      title: rawTitle,
      status: _status,
      code: rawCode,
      ...rest
    } = parsed;
    return problem(context, status, detail, {
      type: typeof rawType === "string" ? rawType : "about:blank",
      title: typeof rawTitle === "string" ? rawTitle : undefined,
      code: typeof rawCode === "string" ? rawCode : undefined,
      extra: rest,
    });
  }

  const text = await response.text().catch(() => "");
  return problem(
    context,
    status,
    text.trim() || STATUS_TITLES[status] || "Request failed.",
  );
}

export type DelegateOptions = {
  method?: string;
  body?: unknown;
  rawBody?: BodyInit | null;
  headers?: Record<string, string>;
  query?: URLSearchParams | string;
};

/**
 * Delegates a request internally to an existing v1 route on the same app,
 * forwarding auth/origin headers and Hono connection bindings (`c.env`).
 */
export async function delegateV1(
  context: Context,
  deps: Pick<V2Deps, "v1Fetch">,
  v1Path: string,
  options: DelegateOptions = {},
): Promise<Response> {
  const incomingUrl = new URL(context.req.url);
  const targetUrl = new URL(v1Path, incomingUrl.origin);
  if (options.query) {
    const qs =
      typeof options.query === "string"
        ? options.query.replace(/^\?/, "")
        : options.query.toString();
    if (qs) {
      targetUrl.search = targetUrl.search
        ? `${targetUrl.search}&${qs}`
        : `?${qs}`;
    }
  }

  const headers = new Headers();
  const forwardHeaders = [
    "cookie",
    "authorization",
    "origin",
    "sec-fetch-site",
    "host",
    "x-forwarded-for",
    "x-forwarded-proto",
    "x-forwarded-host",
    "x-openbot-client",
    "user-agent",
    "accept",
  ];
  for (const name of forwardHeaders) {
    const val = context.req.header(name);
    if (val !== undefined) headers.set(name, val);
  }

  const method = options.method ?? context.req.method;
  let body: BodyInit | undefined;

  if (options.rawBody !== undefined) {
    body = options.rawBody ?? undefined;
    const ct = context.req.header("content-type");
    if (ct) headers.set("content-type", ct);
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers.set("content-type", "application/json");
  }

  if (options.headers) {
    for (const [key, value] of Object.entries(options.headers)) {
      headers.set(key, value);
    }
  }

  const requestInit: RequestInit & { duplex?: "half" } = {
    method,
    headers,
    ...(body !== undefined && method !== "GET" && method !== "HEAD"
      ? { body, duplex: "half" as const }
      : {}),
  };
  const request = new Request(targetUrl.toString(), requestInit);

  return deps.v1Fetch(request, context.env);
}

export type DelegateJsonResult<T> =
  | { ok: true; status: ContentfulStatusCode; data: T; response: Response }
  | { ok: false; response: Response };

/**
 * Delegates to a v1 route and parses a JSON success payload, automatically
 * converting any non-2xx response into RFC-9457 `application/problem+json`.
 */
export async function delegateV1Json<T = Record<string, unknown>>(
  context: Context,
  deps: Pick<V2Deps, "v1Fetch">,
  v1Path: string,
  options: DelegateOptions = {},
): Promise<DelegateJsonResult<T>> {
  const response = await delegateV1(context, deps, v1Path, options);
  if (response.status >= 400) {
    return { ok: false, response: await toProblemResponse(context, response) };
  }
  if (response.status === 204 || response.status === 304) {
    return {
      ok: true,
      status: response.status as ContentfulStatusCode,
      data: undefined as T,
      response,
    };
  }
  const data = (await response.json().catch(() => null)) as T;
  return {
    ok: true,
    status: response.status as ContentfulStatusCode,
    data,
    response,
  };
}

/**
 * Resolves `:personId` (`"me"` -> current actor's id).
 * When `selfOnly` is true, refuses access to another person's resources with 403.
 */
export function resolvePersonId(
  context: V2Context,
  rawPersonId: string,
  options: { selfOnly?: boolean } = {},
): { ok: true; personId: string } | { ok: false; response: Response } {
  const actor = context.var.actor;
  const personId = rawPersonId === "me" ? actor.id : rawPersonId;
  if (options.selfOnly && personId !== actor.id) {
    return {
      ok: false,
      response: problem(
        context,
        403,
        "You can only access your own settings and personal resources.",
        { code: "forbidden_person_scope" },
      ),
    };
  }
  return { ok: true, personId };
}

/** Maps a v1 role (`"admin" | "user"`) to OpenAPI `PersonRoleAnswer`. */
export function toPersonRole(
  roles: readonly string[] | string,
): "admin" | "member" {
  if (typeof roles === "string") {
    return roles === "admin" ? "admin" : "member";
  }
  return roles.includes("admin") ? "admin" : "member";
}
