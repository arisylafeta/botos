import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { electron } from "@better-auth/electron";
import { expo } from "@better-auth/expo";
import { scim } from "@better-auth/scim";
import { sso } from "@better-auth/sso";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { genericOAuth, okta } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { createEnterpriseStore } from "../admin/settings-store";
import type { AuditStore } from "../audit";
import type { DeploymentConfig } from "../config";
import type { Database } from "../db/client";
import {
  accounts,
  scimConnectionBindings,
  scimGroupMembers,
  scimGroups,
  scimIdentityTombstones,
  scimProjectionGrants,
  scimSubjects,
  scimUsers,
  sessions,
  ssoProviders,
  users,
  verifications,
} from "../db/schema";
import { encryptSsoConfig } from "./encrypt-sso-config";
import { SIGN_OUT_UNFINISHED } from "./organization";
import { applyConfiguredAdmin, seedRole } from "./roles";
import { recordProvisioned, scimOptions } from "./scim";
import {
  assertEmailAdmitted,
  decideSignInMethod,
  mapEntraProfile,
  recordSignInAudit,
  SSO_REQUIRED_MESSAGE,
  stampSignIn,
} from "./sign-in-policy";

export {
  decideSignInMethod,
  mapEntraProfile,
  SSO_REQUIRED_MESSAGE,
  stampSignIn,
};

const NATIVE_APP_ORIGIN = "openbotmobile://";

export function createAuth(
  config: DeploymentConfig,
  database: Database,
  isRevoked?: (email: string) => Promise<boolean>,
  auditStore?: AuditStore,
  options: {
    signOutRecorders?: (userId: string, ending: string) => Promise<void>;
    vouchesForMicrosoftToken?: (token: string) => boolean;
  } = {},
) {
  const authConfig = config.auth;
  if (!authConfig) {
    throw new Error("No identity provider is configured.");
  }

  const scimDeps = {
    database,
    initialAdminEmails: authConfig.initialAdminEmails,
    ...(auditStore ? { auditStore } : {}),
  };
  const scimPluginOptions = scimOptions(scimDeps);
  const enterpriseStore = createEnterpriseStore(database);
  const nativeApp = Boolean(process.env.EXPO_PROJECT_ID?.trim());

  const plugins = [
    ...(nativeApp ? [expo()] : []),
    ...(scimPluginOptions ? [scim(scimPluginOptions)] : []),
    electron({ clientID: "openbot-desktop", codeExpiresIn: 120 }),
    ...(authConfig.okta
      ? [
          genericOAuth({
            config: [
              okta({
                clientId: authConfig.okta.clientId,
                clientSecret: authConfig.okta.clientSecret,
                issuer: authConfig.okta.issuer,
              }),
            ],
          }),
        ]
      : []),
    sso({
      provisionUser: async ({ user }) => {
        await seedRole(
          database,
          user.id,
          user.email,
          authConfig.initialAdminEmails,
        );
      },
    }),
  ];

  const endRecordersOrRefuse = async (userId: string, ending: string) => {
    if (!options.signOutRecorders) return;
    try {
      await options.signOutRecorders(userId, ending);
    } catch {
      throw new APIError("SERVICE_UNAVAILABLE", {
        message: SIGN_OUT_UNFINISHED,
      });
    }
  };

  return betterAuth({
    hooks: {
      before: createAuthMiddleware(async (context) => {
        if (context.path !== "/sign-out" || !options.signOutRecorders) return;
        const token = await context.getSignedCookie(
          context.context.authCookies.sessionToken.name,
          context.context.secret,
        );
        if (!token) return;
        const found = await context.context.internalAdapter.findSession(token);
        if (found) {
          await endRecordersOrRefuse(found.session.userId, "/sign-out");
        }
      }),
    },
    user: {
      additionalFields: {
        preferences: { type: "json", required: false, input: false },
        groups: { type: "string[]", required: false, input: false },
      },
      validateUserInfo: async ({ user, source }) => {
        const verdict = await decideSignInMethod({
          method: source.method,
          email: typeof user.email === "string" ? user.email : undefined,
          ssoRequired: async () =>
            (await enterpriseStore.settings()).ssoRequired,
          initialAdminEmails: authConfig.initialAdminEmails,
        });
        if (verdict === "allow") return;
        const provider = source.oauth?.providerId ?? source.method;
        if (verdict === "break_glass") {
          await recordSignInAudit(auditStore, {
            eventType: "session.break_glass",
            targetType: "person",
            payload: {
              email: user.email,
              provider,
              action: source.action,
              reason:
                "SSO is required, and this address is named in INITIAL_ADMIN_EMAILS, so it was let in another way",
            },
          });
          return;
        }
        await recordSignInAudit(auditStore, {
          eventType: "session.refused",
          targetType: "person",
          payload: {
            email: user.email,
            provider,
            reason: "SSO is required on this deployment",
          },
        });
        return {
          error: "sso_required",
          errorDescription: SSO_REQUIRED_MESSAGE,
        };
      },
    },
    baseURL: authConfig.baseUrl,
    secret: authConfig.secret,
    trustedOrigins: [
      ...authConfig.trustedOrigins,
      ...(nativeApp ? [NATIVE_APP_ORIGIN] : []),
    ],
    database: encryptSsoConfig(
      drizzleAdapter(database, {
        provider: "pg",
        usePlural: true,
        schema: {
          users,
          sessions,
          accounts,
          verifications,
          ssoProviders,
          scimConnectionBindings,
          scimIdentityTombstones,
          scimSubjects,
          scimUsers,
          scimProjectionGrants,
          scimGroups,
          scimGroupMembers,
        },
        transaction: Boolean(scimPluginOptions),
      }),
      config.keyEncryptionKey,
    ),
    account: { encryptOAuthTokens: true },
    plugins,
    socialProviders: {
      ...(authConfig.google ? { google: authConfig.google } : {}),
      ...(authConfig.microsoft
        ? {
            microsoft: {
              clientId: authConfig.microsoft.clientId,
              clientSecret: authConfig.microsoft.clientSecret,
              tenantId: authConfig.microsoft.tenantId,
              mapProfileToUser: mapEntraProfile,
              verifyIdToken: async (token: string) =>
                options.vouchesForMicrosoftToken?.(token) ?? false,
            },
          }
        : {}),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            await assertEmailAdmitted({
              email: user.email,
              authConfig,
              isRevoked,
              auditStore,
            });
            return { data: user };
          },
          after: async (user, context) => {
            await seedRole(
              database,
              user.id,
              user.email,
              authConfig.initialAdminEmails,
            );
            if (context?.path?.startsWith("/scim")) {
              await recordProvisioned(scimDeps, user);
            }
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const [user] = await database
              .select({ email: users.email })
              .from(users)
              .where(eq(users.id, session.userId))
              .limit(1);
            if (user) {
              await assertEmailAdmitted({
                email: user.email,
                userId: session.userId,
                authConfig,
                isRevoked,
                auditStore,
              });
            }
            return { data: session };
          },
          after: async (session) => {
            await stampSignIn(database, session.userId, session.createdAt);
            const promoted = await applyConfiguredAdmin(
              database,
              session.userId,
              authConfig.initialAdminEmails,
            );
            const [user] = await database
              .select({ email: users.email })
              .from(users)
              .where(eq(users.id, session.userId))
              .limit(1);

            if (promoted) {
              await recordSignInAudit(auditStore, {
                eventType: "person.admin_by_configuration",
                targetType: "person",
                targetId: session.userId,
                actorUserId: session.userId,
                payload: {
                  email: user?.email,
                  reason:
                    "this address is named in INITIAL_ADMIN_EMAILS, so the configuration granted it",
                },
              });
            }

            await recordSignInAudit(auditStore, {
              eventType: "session.signed_in",
              targetType: "person",
              targetId: session.userId,
              actorUserId: session.userId,
              payload: { email: user?.email },
            });
          },
        },
        delete: {
          before: async (session, context) => {
            if (context?.path === "/sign-out") return;
            if (new Date(session.expiresAt).getTime() <= Date.now()) return;
            await endRecordersOrRefuse(
              session.userId,
              context?.path ?? "sessions-ended",
            );
          },
        },
      },
    },
  });
}

export async function sessionLifetimeMs(
  auth: ReturnType<typeof createAuth>,
): Promise<number> {
  return (await auth.$context).sessionConfig.expiresIn * 1_000;
}
