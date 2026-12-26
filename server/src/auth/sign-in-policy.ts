import { APIError } from "better-auth/api";
import { eq, sql } from "drizzle-orm";
import type { AuditEventInput, AuditStore } from "../audit";
import { recordAuditEvent } from "../audit";
import type { AuthConfig } from "../config";
import type { Database } from "../db/client";
import { users } from "../db/schema";
import {
  DOMAIN_REFUSAL_MESSAGE,
  EMAIL_REFUSAL_MESSAGE,
  emailAddressAllowed,
  emailDomainAllowed,
} from "./email-domain";
import { isConfiguredAdmin } from "./roles";

export const SSO_REQUIRED_MESSAGE =
  "This deployment requires signing in through your company's identity provider. Enter your work email to continue.";

/**
 * Decides whether a sign-in method is allowed under SSO-required mode,
 * with break-glass fallback for addresses in `INITIAL_ADMIN_EMAILS`.
 */
export async function decideSignInMethod(input: {
  method: string;
  email: string | undefined;
  ssoRequired: () => Promise<boolean>;
  initialAdminEmails: readonly string[];
}): Promise<"allow" | "break_glass" | "refuse"> {
  if (["sso-oidc", "sso-saml", "scim"].includes(input.method)) return "allow";
  let required: boolean;
  try {
    required = await input.ssoRequired();
  } catch {
    required = true;
  }
  if (!required) return "allow";
  if (input.email && isConfiguredAdmin(input.email, input.initialAdminEmails)) {
    return "break_glass";
  }
  return "refuse";
}

/** Tolerant sign-in audit writer — never blocks sign-in on audit store outages. */
export async function recordSignInAudit(
  auditStore: AuditStore | undefined,
  event: AuditEventInput,
): Promise<void> {
  if (!auditStore) return;
  try {
    await recordAuditEvent(auditStore, event);
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "sign-in-audit-write-failed",
        eventType: event.eventType,
        error: String(error),
      }),
    );
  }
}

export async function stampSignIn(
  database: Database,
  userId: string,
  at: Date,
): Promise<void> {
  try {
    await database
      .update(users)
      .set({
        lastSignedInAt: sql`greatest(coalesce(${users.lastSignedInAt}, ${at}), ${at})`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "sign-in-stamp-write-failed",
        userId,
        error: String(error),
      }),
    );
  }
}

/** Extracts an email address from Entra claims (`email`, `upn`, or `preferred_username`). */
export function mapEntraProfile(profile: Record<string, unknown>) {
  const claim = (name: string) => {
    const value = profile[name];
    return typeof value === "string" && value.includes("@") ? value : undefined;
  };

  const email = claim("email") ?? claim("upn") ?? claim("preferred_username");
  if (!email) {
    console.error(
      JSON.stringify({
        type: "entra-profile-missing-email",
        note: "Entra returned no email, upn or preferred_username claim, so this person cannot be identified. Add `email` as an optional claim on the app registration, or use a single-tenant MICROSOFT_OAUTH_TENANT_ID.",
        claims: Object.keys(profile),
      }),
    );
    return {};
  }

  return { email };
}

/** Enforces email allowlist, domain allowlist, and admin revocation before user/session creation. */
export async function assertEmailAdmitted(input: {
  email: string;
  userId?: string;
  authConfig: AuthConfig;
  isRevoked?: (email: string) => Promise<boolean>;
  auditStore?: AuditStore;
}): Promise<void> {
  const { email, userId, authConfig, isRevoked, auditStore } = input;
  const actorFields = userId ? { targetId: userId, actorUserId: userId } : {};

  if (!emailAddressAllowed(email, authConfig.allowedEmails ?? [])) {
    await recordSignInAudit(auditStore, {
      eventType: "session.refused",
      targetType: "person",
      ...actorFields,
      payload: {
        email,
        reason: "email address not admitted by this deployment",
      },
    });
    throw new APIError("FORBIDDEN", { message: EMAIL_REFUSAL_MESSAGE });
  }
  if (!emailDomainAllowed(email, authConfig.allowedEmailDomains)) {
    await recordSignInAudit(auditStore, {
      eventType: "session.refused",
      targetType: "person",
      ...actorFields,
      payload: {
        email,
        reason: "email domain not admitted by this deployment",
      },
    });
    throw new APIError("FORBIDDEN", { message: DOMAIN_REFUSAL_MESSAGE });
  }
  if (await isRevoked?.(email)) {
    await recordSignInAudit(auditStore, {
      eventType: "session.refused",
      targetType: "person",
      ...actorFields,
      payload: {
        email,
        reason: "access removed by an administrator",
      },
    });
    throw new APIError("FORBIDDEN", {
      message: "Your access to Supabots has been removed.",
    });
  }
}
