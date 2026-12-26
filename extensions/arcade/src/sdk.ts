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
type ApiErrorConstructor = new (...args: never[]) => ArcadeApiErrorLike;

function resolveArcadeEntry(): string | null {
  const candidates = [
    import.meta.dir,
    fileURLToPath(new URL("../../../server/src/index.ts", import.meta.url)),
  ];
  for (const from of candidates) {
    try {
      return Bun.resolveSync("@arcadeai/arcadejs", from);
    } catch {
      // Optional peerDependency may reside in the host workspace or be omitted.
    }
  }
  return null;
}

let cachedArcadeCtor: ArcadeConstructor | null = null;
let cachedApiErrorCtor: ApiErrorConstructor | null = null;

const entry = resolveArcadeEntry();
if (entry !== null) {
  const mod = (await import(entry)) as {
    default?: ArcadeConstructor;
    APIError?: ApiErrorConstructor;
  };
  if (typeof mod.default === "function") cachedArcadeCtor = mod.default;
  if (typeof mod.APIError === "function") cachedApiErrorCtor = mod.APIError;
}

export function isArcadeApiError(error: unknown): error is ArcadeApiErrorLike {
  return cachedApiErrorCtor !== null && error instanceof cachedApiErrorCtor;
}

export function instantiateArcade(apiKey: string): ArcadeClientLike {
  if (cachedArcadeCtor === null) {
    throw new Error(
      'Optional peer dependency "@arcadeai/arcadejs" is not installed. Install @arcadeai/arcadejs to enable the Arcade extension.',
    );
  }
  return new cachedArcadeCtor({ apiKey });
}
