import { eq } from "drizzle-orm";
import type { AuditStore } from "../audit";
import type { AuthenticatedActor, RoleRepository } from "../auth/guards";
import {
  ORGANIZATION_SESSION_COOKIE,
  ORGANIZATION_SESSION_MAX_AGE_SECONDS,
  organizationCookieExpiresAt,
} from "../auth/organization";
import type { DeploymentConfig } from "../config";
import { decryptSecret, encryptSecret } from "../credentials";
import type { Database } from "../db/client";
import { users } from "../db/schema";
import type { PeopleStore } from "../people/store";
import {
  createRecorderConnectionStore,
  type RecorderConnectionLifetime,
} from "./connections";
import { allowedExtensionIds } from "./extension-origins";
import {
  createRecorderResolver,
  type RecorderMode,
  type RecorderRefusalSink,
  type RecorderResolver,
} from "./guard";
import { createRecordings, fetchTrajectorySummaries } from "./recordings";
import { createRecorderRefusalAudit } from "./refusal-audit";
import type { RecorderRouteDeps } from "./routes";
import { createRecorderSignOut, type SignOutRecorders } from "./sign-out";
import { createTrajectoryBindingStore } from "./trajectory-bindings";

/** What createApp's `coworker.recorder` takes. */
export type RecorderExtensionDeps = Omit<
  RecorderRouteDeps,
  "requireUser" | "requireRecorder" | "auditStore"
> & {
  resolve: RecorderResolver;
  onRefused: RecorderRefusalSink;
  /** Ends a person's Recorders when their sign-in here ends (recorder/sign-out.ts): what every such path calls. */
  signOut: SignOutRecorders;
};

/** The value of one cookie in a Cookie header, or undefined. */
function cookieValue(header: string, name: string): string | undefined {
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) {
      return part.slice(at + 1).trim();
    }
  }
  return undefined;
}

/** Better Auth's session lifetime, which a deployment that signs people in through it must say. */
function betterAuthLifetime(ms: number | undefined): number {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    throw new Error(
      "The Recorder needs Better Auth's session lifetime to bound its connections.",
    );
  }
  return ms;
}

/**
 * Every piece of Recorder wiring `index.ts` would otherwise hold, so tests build what `index.ts` builds.
 */
export function createRecorderExtension(deps: {
  config: DeploymentConfig;
  database: Database;
  organizationAuth:
    | {
        verifySessionQuietly(
          cookieHeader: string,
        ): Promise<AuthenticatedActor | null>;
      }
    | undefined;
  roleRepository: RoleRepository;
  peopleStore: Pick<PeopleStore, "isRevoked">;
  /** Deprecated: retained as an optional ignored field for existing recorder integration tests. */
  personalSpaces?: unknown;
  auditStore: AuditStore;
  sessionLifetimeMs?: number;
  auditFor?: (executor: Database) => AuditStore;
  intelligenceFetch?: typeof fetch;
}): RecorderExtensionDeps & {
  recordingTitles: (
    userId: string,
    ids: string[],
  ) => Promise<Map<string, string | null>>;
} {
  const { config, database, organizationAuth } = deps;
  const trajectoryBindings = createTrajectoryBindingStore(database);

  const lifetime: RecorderConnectionLifetime = config.singleUser
    ? null
    : organizationAuth
      ? {
          kind: "organization",
          ms: ORGANIZATION_SESSION_MAX_AGE_SECONDS * 1_000,
        }
      : { kind: "idle", ms: betterAuthLifetime(deps.sessionLifetimeMs) };
  const connections = createRecorderConnectionStore(database, {
    lifetime,
    auditFor: deps.auditFor ?? (() => deps.auditStore),
  });

  const mode: RecorderMode = config.singleUser
    ? { kind: "single-user" }
    : organizationAuth
      ? {
          kind: "organization",
          session: (cookie) => organizationAuth.verifySessionQuietly(cookie),
          unseal: (value) => decryptSecret(config.keyEncryptionKey, value),
        }
      : {
          kind: "better-auth",
          roles: deps.roleRepository,
          isRevoked: (email) => deps.peopleStore.isRevoked(email),
          allowedEmails: config.auth?.allowedEmails ?? [],
          allowedEmailDomains: config.auth?.allowedEmailDomains ?? [],
        };

  const userRow = async (userId: string) =>
    (
      await database
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          image: users.image,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1)
    )[0] ?? null;
  const resolve = createRecorderResolver({
    connections,
    mode,
    user: userRow,
    endConnection: async (userId, connectionId) => {
      await connections.revoke(
        userId,
        connectionId,
        "signed_out",
        "organization",
      );
    },
  });

  const sealOrganizationSession: RecorderExtensionDeps["sealOrganizationSession"] =
    organizationAuth
      ? async (cookieHeader) => {
          const value = cookieHeader
            ? cookieValue(cookieHeader, ORGANIZATION_SESSION_COOKIE)
            : undefined;
          return value
            ? {
                sealed: await encryptSecret(config.keyEncryptionKey, value),
                expiresAt: organizationCookieExpiresAt(value),
              }
            : null;
        }
      : async () => null;

  const { apiUrl, apiKey } = config.runtime.intelligence;
  const recordings = createRecordings({
    pageForUser: trajectoryBindings.pageForUser,
    isBoundTo: trajectoryBindings.isBoundTo,
    boundTo: trajectoryBindings.boundTo,
    summaries: (ids) =>
      fetchTrajectorySummaries({
        apiUrl,
        apiKey,
        fetch: deps.intelligenceFetch ?? fetch,
        ids,
      }),
  });

  return {
    connections,
    recordings,
    recordingTitles: (userId, ids) => recordings.recordingTitles(userId, ids),
    allowedExtensionIds: () => allowedExtensionIds(config),
    learningSpace: async () => ({ state: "learning-off", containerId: null }),
    onConnected: () => {},
    user: async (userId) => {
      const row = await userRow(userId);
      return row
        ? { id: row.id, email: row.email, name: row.name?.trim() || row.email }
        : null;
    },
    sealOrganizationSession,
    resolve,
    onRefused: createRecorderRefusalAudit(deps.auditStore),
    signOut: createRecorderSignOut({
      connections,
      auditStore: deps.auditStore,
    }),
  };
}
