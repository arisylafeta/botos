/**
 * Leaf security trust types and pure single-user opt-in check.
 *
 * Kept dependency-free (zero imports from `config.ts`, `auth/`, or `request-trust.ts`)
 * to prevent circular dependencies across the composition root and request-trust boundary.
 */

export type SingleUserAccess = {
  thisMachineOnly: boolean;
  hosts: string[];
};

export type TrustOriginConfig = {
  browserOrigins: string[];
  recorder?: { extraExtensionIds?: string[] };
};

export type OwnOriginConfig = {
  singleUser: boolean;
  singleUserAccess?: SingleUserAccess;
};

/**
 * Whether this deployment admits everybody as one administrator.
 *
 * Only ever true when no identity provider is configured: a provider always wins, so a deployment
 * cannot half sign people in.
 */
export function singleUserEnabled(
  environment: Record<string, string | undefined>,
  hasProvider: boolean,
): boolean {
  if (hasProvider) return false;
  const asked = environment.SUPABOTS_SINGLE_USER?.trim() === "true";
  if (asked) return true;
  throw new Error(
    "[No identity provider is configured] — Refusing to start rather than serving a deployment where every visitor is an administrator — Fix: set GOOGLE_OAUTH_*, MICROSOFT_OAUTH_* or OKTA_OAUTH_* with BETTER_AUTH_SECRET and BETTER_AUTH_URL, or set SUPABOTS_SINGLE_USER=true on a machine only you reach.",
  );
}
