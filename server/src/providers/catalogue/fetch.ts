import { getPiKeyProviderEntry } from "@openbot/shared/provider-registry";
import { sanitizeRunError } from "@openbot/shared/run-error";
import type { CredentialStatus } from "../../credentials";
import type {
  PiProviderId,
  ResolvedWebOAuthProviderToken,
} from "../../runtime/provider-auth";
import { parseCapabilities, parseListing } from "./normalize";
import {
  CONNECTED_PROVIDER_ORDER,
  envCredentialForProvider,
  isNonOfficialOpenAIBaseUrl,
  isWebOAuthRuntimeProvider,
  listingRequest,
  secondaryListingRequest,
  sendsHarnessTokenAway,
  sourceForProvider,
} from "./providers";
import type {
  Capabilities,
  CatalogueModelRef,
  Entry,
  ModelSource,
  SecondaryCredential,
  SecondaryListing,
} from "./types";

const MAX_ERROR_BODY_BYTES = 4_096;
const MAX_ERROR_DETAIL_CHARS = 240;
const MAX_ERROR_REASON_CHARS = 80;

export type PrimaryListingResult = {
  entries: Entry[];
  fromFallback: boolean;
};

export type SecondaryListingResult = SecondaryListing & {
  fromFallback?: boolean;
};

export type ListingFetchContext = {
  model: CatalogueModelRef;
  source: ModelSource;
  primaryProvider: PiProviderId;
  environment: Record<string, string | undefined>;
  request: typeof fetch;
  log: (line: string) => void;
  now: () => number;
  timeoutMs?: number;
  apiKey: () => Promise<string | null>;
  resolveWebOAuth: (
    target: PiProviderId,
  ) => Promise<ResolvedWebOAuthProviderToken | null>;
  listVaultCredentials?: () => Promise<readonly CredentialStatus[]>;
  providerApiKey?: (provider: PiProviderId) => Promise<string | null>;
  lastGoodSecondary: Map<PiProviderId, Entry[]>;
};

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/**
 * Reads a bounded, secret-redacted error summary from a failed `/models` response so logs capture
 * actionable diagnostics without buffering unbounded bodies or leaking tokens/headers.
 */
export async function readListingErrorSummary(
  response: Response,
): Promise<{ reason?: string; detail?: string }> {
  let rawText = "";
  try {
    if (!response.body) return {};
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < MAX_ERROR_BODY_BYTES) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        const remaining = MAX_ERROR_BODY_BYTES - total;
        chunks.push(
          value.byteLength > remaining ? value.subarray(0, remaining) : value,
        );
        total += Math.min(value.byteLength, remaining);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    rawText = new TextDecoder().decode(merged).trim();
  } catch {
    return {};
  }

  if (!rawText) return {};

  const cleanText = (value: string, maxChars: number): string | undefined => {
    const collapsed = sanitizeRunError(value).replace(/\s+/g, " ").trim();
    if (!collapsed || collapsed === "Unknown error") return undefined;
    return collapsed.length > maxChars
      ? `${collapsed.slice(0, maxChars - 1)}…`
      : collapsed;
  };

  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    const errObj =
      parsed.error && typeof parsed.error === "object"
        ? (parsed.error as Record<string, unknown>)
        : undefined;
    const details = Array.isArray(errObj?.details) ? errObj.details : [];
    const googleDetailReason = details.find(
      (item): item is { reason: string } =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as { reason?: unknown }).reason === "string" &&
        Boolean((item as { reason: string }).reason.trim()),
    )?.reason;

    const rawReason =
      googleDetailReason ??
      nonEmptyString(errObj?.status) ??
      nonEmptyString(errObj?.type) ??
      nonEmptyString(errObj?.code) ??
      nonEmptyString(parsed.error);
    const rawDetail =
      nonEmptyString(errObj?.message) ?? nonEmptyString(parsed.message);

    const reason = rawReason
      ? cleanText(rawReason, MAX_ERROR_REASON_CHARS)
      : undefined;
    const detail = rawDetail
      ? cleanText(rawDetail, MAX_ERROR_DETAIL_CHARS)
      : undefined;
    return {
      ...(reason ? { reason } : {}),
      ...(detail ? { detail } : {}),
    };
  } catch {
    if (rawText.startsWith("<")) return {};
    const detail = cleanText(rawText, MAX_ERROR_DETAIL_CHARS);
    return detail ? { detail } : {};
  }
}

export async function fetchPrimaryListing(
  ctx: ListingFetchContext,
): Promise<PrimaryListingResult | null> {
  const { model, source, primaryProvider, environment, request, log, now } =
    ctx;
  let usedWebOAuth = false;
  try {
    let asked: { url: string; headers: Record<string, string> } | null = null;
    if (isWebOAuthRuntimeProvider(primaryProvider)) {
      const oauth = await ctx.resolveWebOAuth(primaryProvider);
      if (oauth?.accessToken) {
        usedWebOAuth = true;
        asked = secondaryListingRequest(
          primaryProvider,
          {
            kind: "oauth",
            token: oauth.accessToken,
            quotaProject: oauth.quotaProject,
            baseUrl: oauth.baseUrl,
          },
          environment,
        );
        if (!asked) {
          return { entries: [], fromFallback: true };
        }
      }
    }
    let primaryKey: string | null = null;
    if (!asked) {
      primaryKey =
        source === "chatgpt" || source === "claude" ? null : await ctx.apiKey();
      asked = listingRequest(model, source, environment, primaryKey);
    }
    if (!asked) {
      const hasPrimaryPiKey =
        Boolean(getPiKeyProviderEntry(primaryProvider)) &&
        Boolean(
          primaryKey?.trim() ||
            envCredentialForProvider(primaryProvider, environment),
        );
      if (
        !model.plan &&
        (primaryProvider === "openai-codex" ||
          primaryProvider === "github-copilot" ||
          hasPrimaryPiKey)
      ) {
        return { entries: [], fromFallback: true };
      }
      return null;
    }
    if (sendsHarnessTokenAway(model, environment, asked)) {
      log(
        JSON.stringify({
          type: "model-list-unreadable",
          source,
          reason: "harness-token-elsewhere",
        }),
      );
      return null;
    }
    const response = await request(asked.url, {
      headers: asked.headers,
      redirect: "error",
      signal: AbortSignal.timeout(ctx.timeoutMs ?? 10_000),
    });
    if (!response.ok) {
      const errorSummary = await readListingErrorSummary(response);
      log(
        JSON.stringify({
          type: "model-list-unreadable",
          source,
          status: response.status,
          ...errorSummary,
        }),
      );
      // Treat 401 as invalid/revoked auth; 403 falls back for connected providers.
      const isAuthRejected = response.status === 401;
      if (
        !isAuthRejected &&
        (usedWebOAuth ||
          (primaryProvider !== "openai" && primaryProvider !== "anthropic"))
      ) {
        return { entries: [], fromFallback: true };
      }
      return null;
    }
    return {
      entries: parseListing(await response.json(), now()),
      fromFallback: false,
    };
  } catch (error) {
    log(
      JSON.stringify({
        type: "model-list-unreadable",
        source,
        reason: error instanceof Error ? error.name : "unknown",
      }),
    );
    if (
      usedWebOAuth ||
      (primaryProvider !== "openai" && primaryProvider !== "anthropic")
    ) {
      return { entries: [], fromFallback: true };
    }
    return null;
  }
}

/**
 * Discovers every connected provider beyond the primary provider (Web OAuth > Vault > env) and
 * resolves their listings in parallel with per-provider fault isolation.
 */
export async function fetchSecondaryListings(
  ctx: ListingFetchContext,
): Promise<SecondaryListingResult[]> {
  const { primaryProvider, environment, request, log, now, lastGoodSecondary } =
    ctx;
  const vaultCreds = ctx.listVaultCredentials
    ? await ctx.listVaultCredentials().catch(() => [])
    : [];
  const liveVaultProviders = new Set(
    vaultCreds
      .filter(
        (cred) =>
          cred.kind === "model" &&
          cred.revokedAt === null &&
          !cred.keyId.endsWith("-oauth"),
      )
      .map((cred) => cred.provider),
  );

  const candidates = CONNECTED_PROVIDER_ORDER.filter(
    (candidate) => candidate !== primaryProvider,
  );
  const secondaryTimeoutMs = Math.min(ctx.timeoutMs ?? 6_000, 6_000);

  const results = await Promise.all(
    candidates.map(
      async (candidate): Promise<SecondaryListingResult | null> => {
        let credential: SecondaryCredential | null = null;
        if (isWebOAuthRuntimeProvider(candidate)) {
          const oauth = await ctx.resolveWebOAuth(candidate);
          if (oauth?.accessToken) {
            credential = {
              kind: "oauth",
              token: oauth.accessToken,
              quotaProject: oauth.quotaProject,
              baseUrl: oauth.baseUrl,
            };
          }
        }
        if (
          !credential &&
          ctx.providerApiKey &&
          !(
            candidate === "openai" &&
            isNonOfficialOpenAIBaseUrl(environment) &&
            !liveVaultProviders.has("openai")
          ) &&
          (!ctx.listVaultCredentials || liveVaultProviders.has(candidate))
        ) {
          const key = await ctx.providerApiKey(candidate).catch(() => null);
          if (key?.trim()) {
            credential = { kind: "api_key", token: key.trim() };
          }
        }
        if (!credential) {
          credential = envCredentialForProvider(candidate, environment);
        }
        if (!credential) {
          // M5: Provider disconnected or credential revoked — drop cached entries immediately.
          lastGoodSecondary.delete(candidate);
          return null;
        }

        const asked = secondaryListingRequest(
          candidate,
          credential,
          environment,
        );
        if (asked) {
          try {
            const response = await request(asked.url, {
              headers: asked.headers,
              redirect: "error",
              signal: AbortSignal.timeout(secondaryTimeoutMs),
            });
            if (response.ok) {
              const parsed = parseListing(await response.json(), now());
              if (parsed.length > 0) {
                lastGoodSecondary.set(candidate, parsed);
                return { provider: candidate, entries: parsed };
              }
            } else {
              const errorSummary = await readListingErrorSummary(response);
              log(
                JSON.stringify({
                  type: "model-list-unreadable",
                  source: sourceForProvider(candidate),
                  status: response.status,
                  ...errorSummary,
                }),
              );
              if (response.status === 401) {
                lastGoodSecondary.delete(candidate);
                return null;
              }
            }
          } catch {
            // Fault-isolated: preserve last good listing or fall back to models.dev + pi-ai.
          }
        }

        const cached = lastGoodSecondary.get(candidate);
        if (cached && cached.length > 0) {
          return { provider: candidate, entries: cached };
        }
        return { provider: candidate, entries: [], fromFallback: true };
      },
    ),
  );

  return results.filter(
    (item): item is SecondaryListingResult =>
      item !== null && (item.fromFallback === true || item.entries.length > 0),
  );
}

export async function fetchCapabilities(options: {
  capabilitiesUrl: string;
  request: typeof fetch;
  timeoutMs?: number;
  log: (line: string) => void;
  now: () => number;
}): Promise<{ data: Capabilities; at: number } | null> {
  try {
    const response = await options.request(options.capabilitiesUrl, {
      redirect: "error",
      signal: AbortSignal.timeout(Math.max(options.timeoutMs ?? 0, 20_000)),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    const data = parseCapabilities(await response.json());
    if (data.size === 0) throw new Error("empty");
    return { data, at: options.now() };
  } catch (error) {
    options.log(
      JSON.stringify({
        type: "model-capabilities-unreadable",
        reason: error instanceof Error ? error.name : "unknown",
      }),
    );
    return null;
  }
}
