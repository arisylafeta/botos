import { withClientName } from "@/lib/client";
import type { AuthProviderId } from "./queries";

/** What a sign-in or sign-out call came back with, matching the shape callers expect. */
type AuthResult<T = Record<string, unknown>> = {
  data?: T | null;
  error?: { message?: string; status?: number; statusText?: string } | null;
};

function isSafeRedirectUrl(url: string): boolean {
  if (typeof window === "undefined" || !window.location) return false;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

async function postAuth(
  path: string,
  body: Record<string, unknown>,
): Promise<AuthResult> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      credentials: "include",
      headers: withClientName({ "content-type": "application/json" }),
      body: JSON.stringify(body),
    });
  } catch (error) {
    return {
      data: null,
      error: {
        message: error instanceof Error ? error.message : "Network error",
      },
    };
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    const raw = (await response.json()) as unknown;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      parsed = raw as Record<string, unknown>;
    }
  } catch {
    // Non-JSON or empty response body.
  }

  if (!response.ok) {
    const nestedError = parsed?.error;
    const message =
      typeof parsed?.message === "string"
        ? parsed.message
        : typeof nestedError === "string"
          ? nestedError
          : nestedError &&
              typeof nestedError === "object" &&
              typeof (nestedError as { message?: unknown }).message === "string"
            ? (nestedError as { message: string }).message
            : response.statusText || undefined;
    return {
      data: null,
      error: {
        ...(message ? { message } : {}),
        status: response.status,
        statusText: response.statusText,
      },
    };
  }

  if (
    parsed?.redirect === true &&
    typeof parsed.url === "string" &&
    isSafeRedirectUrl(parsed.url)
  ) {
    try {
      window.location.href = parsed.url;
    } catch {
      // Non-navigable test environments.
    }
  }

  return { data: parsed, error: null };
}

/**
 * Lightweight browser client for Better Auth's sign-in, SSO, and sign-out HTTP endpoints.
 * Uses the page's current `fetch` with `withClientName` headers and follows safe redirect replies.
 */
export const authClient = {
  signIn: {
    social: (input: { provider: string; callbackURL: string }) =>
      postAuth("/api/auth/sign-in/social", input),
    sso: (input: { email: string; callbackURL: string }) =>
      postAuth("/api/auth/sign-in/sso", input),
  },
  signOut: (input: Record<string, unknown> = {}) =>
    postAuth("/api/auth/sign-out", input),
};

/** What each provider is called on the button, since none of them are called by their id. */
const PROVIDER_NAMES: Record<AuthProviderId, string> = {
  google: "Google",
  microsoft: "Microsoft",
  okta: "Okta",
};

export function providerName(provider: AuthProviderId): string {
  return PROVIDER_NAMES[provider];
}

/** What a sign-in attempt came back with, which is either nothing or a reason. */
type SocialResult = { error?: { message?: string } | null };

/**
 * Start sign-in with one provider.
 *
 * One call for all three, including Okta. Okta is served by the generic OAuth plugin rather than as
 * a named provider, but the plugin registers under a provider id like any other, so the browser does
 * not need to know which kind it is asking for. Keeping that distinction on the server is the point:
 * a deployment can gain a provider without the app being rebuilt.
 */
export async function signInWith(
  provider: AuthProviderId,
  start: (input: {
    provider: string;
    callbackURL: string;
  }) => Promise<SocialResult> = (input) => authClient.signIn.social(input),
  // Where the browser returns to. Defaults to the origin, which is what every caller without
  // somewhere particular to resume has always got. Same origin as the app, so Better Auth's
  // trusted-origin check treats it as it treated the bare origin.
  callbackURL: string = window.location.origin,
) {
  const result = await start({ provider, callbackURL });

  if (result.error) {
    // Naming the provider matters more with three buttons than it did with one: "Could not start
    // sign-in" leaves somebody looking at three of them with no idea which one refused.
    throw new Error(
      result.error.message ||
        `Could not start ${providerName(provider)} sign-in.`,
    );
  }
}

/**
 * Start sign-in through whichever identity provider covers this address.
 *
 * The email is not a credential here and no password is asked for: only the part after the @ is
 * used, to decide which registered provider to hand somebody to. A company with two IdPs mid-merger
 * has two domains, and this is how somebody reaches theirs without being asked which one they are.
 */
export async function signInWithEmailDomain(
  email: string,
  start: (input: {
    email: string;
    callbackURL: string;
  }) => Promise<SocialResult> = (input) => authClient.signIn.sso(input),
  callbackURL: string = window.location.origin,
) {
  const result = await start({ email, callbackURL });

  if (result.error) {
    throw new Error(
      result.error.message ||
        "No identity provider is registered for that address.",
    );
  }
}
