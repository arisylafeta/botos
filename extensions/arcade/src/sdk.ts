import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type ArcadeConnectionRow = {
  connection_id?: string;
  provider_id?: string;
  connection_status?: unknown;
  provider_user_info?: unknown;
};

export type ArcadeApiErrorLike = Error & {
  status?: unknown;
  error?: unknown;
};

export type ArcadeClientLike = {
  tools: {
    list(params: {
      toolkit?: string;
      user_id?: string;
      limit?: number;
      offset?: number;
    }): Promise<unknown>;
    execute(params: {
      tool_name: string;
      input: Record<string, unknown>;
      user_id: string;
    }): Promise<{
      success?: boolean;
      output?: {
        value?: unknown;
        error?: { message?: string };
        authorization?: unknown;
      };
    }>;
    authorize(params: {
      tool_name: string;
      user_id: string;
    }): Promise<{ status?: unknown; url?: unknown; id?: unknown } | null>;
  };
  auth: {
    authorize(params: {
      auth_requirement: unknown;
      user_id: string;
    }): Promise<{ status?: unknown; url?: unknown; id?: unknown } | null>;
    status(
      params: { id: string },
      options?: { signal?: AbortSignal },
    ): Promise<{
      status?: unknown;
      user_id?: unknown;
      scopes?: unknown;
    } | null>;
    confirmUser(
      params: { flow_id: string; user_id: string },
      options?: { signal?: AbortSignal },
    ): Promise<{ auth_id?: unknown } | null>;
  };
  admin: {
    authProviders: {
      list(params?: {
        query?: { limit?: number; offset?: number };
      }): Promise<unknown>;
    };
    userConnections: {
      list(params: {
        user_id: string;
        limit?: number;
        offset?: number;
      }): Promise<unknown>;
      delete(connectionId: string): Promise<unknown>;
    };
  };
  get<T>(path: string): Promise<T>;
  put<T>(path: string, options: { body: unknown }): Promise<T>;
};

type ArcadeConstructor = new (options: { apiKey: string }) => ArcadeClientLike;
type ApiErrorConstructor = abstract new (
  ...args: never[]
) => ArcadeApiErrorLike;

type LoadedArcadeSdk = {
  Arcade: ArcadeConstructor;
  APIError: ApiErrorConstructor | null;
};

let cachedSdk: LoadedArcadeSdk | null = null;

/** Lazily load the optional `@arcadeai/arcadejs` peer dependency on first use. */
function loadArcadeSdk(): LoadedArcadeSdk {
  if (cachedSdk !== null) return cachedSdk;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const serverDir = path.resolve(here, "../../../server");
  const req = createRequire(import.meta.url);
  for (const baseDir of [here, serverDir]) {
    try {
      const target = Bun.resolveSync("@arcadeai/arcadejs", baseDir);
      const mod = req(target) as {
        default?: ArcadeConstructor;
        Arcade?: ArcadeConstructor;
        APIError?: ApiErrorConstructor;
      };
      const ctor = mod.default ?? mod.Arcade;
      if (typeof ctor === "function") {
        cachedSdk = {
          Arcade: ctor,
          APIError: typeof mod.APIError === "function" ? mod.APIError : null,
        };
        return cachedSdk;
      }
    } catch {
      // Optional peerDependency may reside in the host workspace or be omitted.
    }
  }
  throw new Error(
    'Optional peer dependency "@arcadeai/arcadejs" is not installed. Install @arcadeai/arcadejs to enable the Arcade extension.',
  );
}

/** Whether `error` is an `@arcadeai/arcadejs` `APIError` instance (safe when SDK is absent). */
export function isArcadeApiError(error: unknown): error is ArcadeApiErrorLike {
  try {
    const { APIError } = loadArcadeSdk();
    return APIError !== null && error instanceof APIError;
  } catch {
    return false;
  }
}

export function instantiateArcade(apiKey: string): ArcadeClientLike {
  const { Arcade } = loadArcadeSdk();
  return new Arcade({ apiKey });
}
