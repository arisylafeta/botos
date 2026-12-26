/**
 * Pi OAuth Relay Pipe session manager for device-code (`github-copilot`) and manual-code
 * (`openai-codex`, `anthropic`) flows, with TTL cleanup, admin-owner binding, and stale-port drain.
 */

import { OAUTH_REQUEST_TIMEOUT_MS } from "../timeouts";
import { createOpaqueToken } from "./oauth-kit";
import type { CredentialAdminService } from "./vault-crypto";
import {
  DEFAULT_ORG_ID,
  extractUserCode,
  type GetPiOAuthProviderFn,
  type PiRelayProviderId,
  type RelaySessionSnapshot,
  type RelaySessionStatus,
  type StoredWebOAuthSecret,
  sanitizeRelayError,
  validateEnterpriseDomain,
  validateHttpsAuthorizationUrl,
  WEB_OAUTH_PROVIDERS,
  type WebOAuthProviderId,
  WebProviderOAuthError,
} from "./web-types";

const RELAY_SESSION_TTL_MS = 10 * 60_000;
const MAX_ACTIVE_RELAY_SESSIONS = 10;

type RelaySessionInternal = {
  sessionId: string;
  provider: PiRelayProviderId;
  flow: "device" | "manual-code";
  actorId: string;
  organizationId: string;
  status: RelaySessionStatus;
  authorizationUrl?: string;
  instructions?: string;
  userCode?: string;
  progress?: string;
  error?: string;
  expiresAt: number;
  abortController: AbortController;
  timer: ReturnType<typeof setTimeout>;
  resolveManualCode?: (code: string) => void;
  rejectManualCode?: (err: Error) => void;
  pendingManualCode?: string;
  completionPromise: Promise<void>;
};

async function waitUpTo<T>(
  work: Promise<T>,
  ms: number,
  onTimeout: () => T | never,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve, reject) => {
        timer = setTimeout(() => {
          try {
            resolve(onTimeout());
          } catch (err) {
            reject(err);
          }
        }, ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createRelaySessionManager(deps: {
  resolvePiProvider: GetPiOAuthProviderFn;
  credentialService: CredentialAdminService;
  now: () => number;
  onCredentialChanged?: (provider: WebOAuthProviderId) => void;
}) {
  const relaySessions = new Map<string, RelaySessionInternal>();

  function cleanup(session: RelaySessionInternal): void {
    clearTimeout(session.timer);
    if (!session.abortController.signal.aborted) {
      session.abortController.abort();
    }
    if (session.rejectManualCode) {
      const reject = session.rejectManualCode;
      session.rejectManualCode = undefined;
      session.resolveManualCode = undefined;
      reject(new Error("OAuth session cancelled."));
    }
  }

  function prune(): void {
    const current = deps.now();
    for (const [id, session] of relaySessions) {
      if (session.expiresAt <= current) {
        if (session.status === "waiting") {
          session.status = "failed";
          session.error = "OAuth session expired. Please try again.";
        }
        cleanup(session);
        relaySessions.delete(id);
      }
    }
  }

  function snapshot(s: RelaySessionInternal): RelaySessionSnapshot {
    return {
      sessionId: s.sessionId,
      provider: s.provider,
      flow: s.flow,
      status: s.status,
      ...(s.authorizationUrl ? { authorizationUrl: s.authorizationUrl } : {}),
      ...(s.instructions ? { instructions: s.instructions } : {}),
      ...(s.userCode ? { userCode: s.userCode } : {}),
      ...(s.progress ? { progress: s.progress } : {}),
      ...(s.error ? { error: s.error } : {}),
    };
  }

  function requireOwned(input: {
    sessionId: string;
    actorId: string;
    organizationId?: string;
  }): RelaySessionInternal {
    prune();
    const session = relaySessions.get(input.sessionId);
    const orgId = input.organizationId ?? DEFAULT_ORG_ID;
    if (
      !session ||
      session.actorId !== input.actorId ||
      session.organizationId !== orgId
    ) {
      throw new WebProviderOAuthError("OAuth session was not found.", 404);
    }
    return session;
  }

  async function startRelay(input: {
    provider: PiRelayProviderId;
    actorId: string;
    organizationId: string;
    enterpriseDomain?: string;
  }) {
    const meta = WEB_OAUTH_PROVIDERS[input.provider];
    const piProvider = deps.resolvePiProvider(input.provider);
    if (!piProvider) {
      throw new WebProviderOAuthError(
        `${meta.displayName} OAuth provider is not available on this server.`,
        503,
      );
    }

    const enterpriseDomain =
      input.provider === "github-copilot" && input.enterpriseDomain
        ? validateEnterpriseDomain(input.enterpriseDomain)
        : "";

    prune();
    const stale: RelaySessionInternal[] = [];
    for (const [id, existing] of relaySessions) {
      if (
        existing.provider === input.provider &&
        existing.status === "waiting"
      ) {
        existing.status = "canceled";
        cleanup(existing);
        relaySessions.delete(id);
        stale.push(existing);
      }
    }
    if (stale.length > 0) {
      await waitUpTo(
        Promise.allSettled(stale.map((s) => s.completionPromise)).then(
          () => undefined,
        ),
        2_000,
        () => undefined,
      );
    }

    let activeCount = 0;
    for (const s of relaySessions.values()) {
      if (s.status === "waiting") activeCount += 1;
    }
    if (activeCount >= MAX_ACTIVE_RELAY_SESSIONS) {
      throw new WebProviderOAuthError(
        "Too many OAuth sign-in sessions are already in progress. Cancel one or wait a moment.",
        429,
      );
    }

    const sessionId = createOpaqueToken();
    const abortController = new AbortController();
    const flow = meta.flow as "device" | "manual-code";

    let resolveAuthReady!: (info: {
      url: string;
      instructions?: string;
    }) => void;
    let rejectAuthReady!: (error: Error) => void;
    let authSettled = false;
    const authReadyPromise = new Promise<{
      url: string;
      instructions?: string;
    }>((resolve, reject) => {
      resolveAuthReady = (info) => {
        if (!authSettled) {
          authSettled = true;
          resolve(info);
        }
      };
      rejectAuthReady = (err) => {
        if (!authSettled) {
          authSettled = true;
          reject(err);
        }
      };
    });

    const session: RelaySessionInternal = {
      sessionId,
      provider: input.provider,
      flow,
      actorId: input.actorId,
      organizationId: input.organizationId,
      status: "waiting",
      expiresAt: deps.now() + RELAY_SESSION_TTL_MS,
      abortController,
      timer: setTimeout(() => {
        if (session.status === "waiting") {
          session.status = "failed";
          session.error = "OAuth session timed out. Please try again.";
        }
        cleanup(session);
        relaySessions.delete(sessionId);
      }, RELAY_SESSION_TTL_MS),
      completionPromise: Promise.resolve(),
    };
    session.timer.unref?.();

    const waitForManualCode = (): Promise<string> => {
      if (session.pendingManualCode !== undefined) {
        const value = session.pendingManualCode;
        session.pendingManualCode = undefined;
        return Promise.resolve(value);
      }
      if (abortController.signal.aborted) {
        return Promise.reject(new Error("OAuth session cancelled."));
      }
      return new Promise<string>((resolve, reject) => {
        session.resolveManualCode = resolve;
        session.rejectManualCode = reject;
      });
    };

    session.completionPromise = (async () => {
      try {
        const credentials = await piProvider.login({
          onAuth: (info) => {
            try {
              const safeUrl = validateHttpsAuthorizationUrl(info.url);
              session.authorizationUrl = safeUrl;
              if (info.instructions) {
                session.instructions = info.instructions;
                const code = extractUserCode(info.instructions);
                if (code) session.userCode = code;
              }
              resolveAuthReady({
                url: safeUrl,
                ...(info.instructions
                  ? { instructions: info.instructions }
                  : {}),
              });
            } catch (urlError) {
              rejectAuthReady(
                urlError instanceof Error
                  ? urlError
                  : new WebProviderOAuthError(
                      "Provider returned an unsupported authorization URL.",
                      502,
                    ),
              );
            }
          },
          onPrompt: async (prompt) => {
            if (input.provider === "github-copilot") return enterpriseDomain;
            if (prompt.allowEmpty) return "";
            return waitForManualCode();
          },
          onProgress: (message) => {
            session.progress = message;
          },
          ...(flow === "manual-code"
            ? { onManualCodeInput: () => waitForManualCode() }
            : {}),
          signal: abortController.signal,
        });

        if (abortController.signal.aborted || session.status === "canceled") {
          return;
        }
        const stored: StoredWebOAuthSecret = {
          version: 2,
          kind: "pi_oauth",
          provider: input.provider,
          credentials,
          updatedAt: deps.now(),
        };
        const expiresAtIso =
          credentials.expires > 0
            ? new Date(credentials.expires).toISOString()
            : undefined;
        await deps.credentialService.create({
          kind: "model",
          provider: input.provider,
          keyId: meta.credentialKeyId,
          metadata: {
            source: "web_oauth",
            authType: "oauth",
            ...(expiresAtIso ? { expiresAt: expiresAtIso } : {}),
          },
          plaintext: JSON.stringify(stored),
          actorUserId: input.actorId,
        });
        session.status = "connected";
        session.progress = undefined;
        session.error = undefined;
        clearTimeout(session.timer);
        deps.onCredentialChanged?.(input.provider);
      } catch (error) {
        if (session.status !== "canceled") {
          session.status = "failed";
          session.error = sanitizeRelayError(error);
        }
        clearTimeout(session.timer);
        rejectAuthReady(
          error instanceof Error ? error : new Error("OAuth sign-in failed."),
        );
      }
    })();

    relaySessions.set(sessionId, session);
    try {
      const authInfo = await waitUpTo(
        authReadyPromise,
        OAUTH_REQUEST_TIMEOUT_MS,
        () => {
          throw new WebProviderOAuthError(
            `Timed out starting ${meta.displayName} OAuth sign-in.`,
            504,
          );
        },
      );
      return {
        flow,
        sessionId,
        authorizationUrl: authInfo.url,
        ...(authInfo.instructions
          ? { instructions: authInfo.instructions }
          : {}),
        ...(session.userCode ? { userCode: session.userCode } : {}),
      };
    } catch (error) {
      cleanup(session);
      relaySessions.delete(sessionId);
      if (error instanceof WebProviderOAuthError) throw error;
      throw new WebProviderOAuthError(sanitizeRelayError(error), 502);
    }
  }

  return {
    startRelay,
    getRelaySession(input: {
      sessionId: string;
      actorId: string;
      organizationId?: string;
    }): RelaySessionSnapshot {
      return snapshot(requireOwned(input));
    },
    async submitRelayCode(input: {
      sessionId: string;
      code: string;
      actorId: string;
      organizationId?: string;
    }): Promise<RelaySessionSnapshot> {
      const session = requireOwned(input);
      if (session.flow !== "manual-code") {
        throw new WebProviderOAuthError(
          "This OAuth session does not accept manual authorization codes.",
          400,
        );
      }
      if (session.status !== "waiting") return snapshot(session);
      const trimmed = input.code.trim();
      if (!trimmed) {
        throw new WebProviderOAuthError(
          "Paste the full redirect URL or authorization code.",
          400,
        );
      }
      if (session.resolveManualCode) {
        const resolve = session.resolveManualCode;
        session.resolveManualCode = undefined;
        session.rejectManualCode = undefined;
        resolve(trimmed);
      } else {
        session.pendingManualCode = trimmed;
      }
      await waitUpTo(
        session.completionPromise,
        OAUTH_REQUEST_TIMEOUT_MS,
        () => undefined,
      );
      return snapshot(session);
    },
    cancelRelaySession(input: {
      sessionId: string;
      actorId: string;
      organizationId?: string;
    }): { canceled: true; sessionId: string } {
      const session = requireOwned(input);
      session.status = "canceled";
      cleanup(session);
      relaySessions.delete(session.sessionId);
      return { canceled: true, sessionId: session.sessionId };
    },
    dispose(): void {
      for (const session of relaySessions.values()) cleanup(session);
      relaySessions.clear();
    },
  };
}
