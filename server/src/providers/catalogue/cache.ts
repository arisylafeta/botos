import type { CredentialStatus } from "../../credentials";
import { onModelRejected } from "../../model-rejection";
import type {
  PiProviderId,
  ResolvedWebOAuthProviderToken,
  ResolveWebOAuthTokenFn,
} from "../../runtime/provider-auth";
import { piAiFallbackEntries, signInFallback } from "./fallbacks";
import {
  fetchCapabilities,
  fetchPrimaryListing,
  fetchSecondaryListings,
  type ListingFetchContext,
} from "./fetch";
import { enrichEntry, optionForEntry } from "./normalize";
import {
  isWebOAuthRuntimeProvider,
  modelSourceFor,
  sourceVendor,
} from "./providers";
import {
  buildOfferedCatalogue,
  findOfferedModel,
  resolveRunChoice,
} from "./selection";
import {
  type Allowlist,
  type AvailableModels,
  type Capabilities,
  type CatalogueModelRef,
  type EFFORT_ORDER,
  type Entry,
  type ModelCatalogue,
  type ModelExposure,
  type ModelOption,
  REFRESH_MS,
  type RunChoice,
  type SecondaryListing,
  type Snapshot,
} from "./types";

const MODELS_DEV = "https://models.dev/api.json";
/** A refresh that failed is tried again sooner, while the last good answer keeps serving. */
const RETRY_MS = 5 * 60_000;
/** At most one early refresh a minute, however many runs a retired model fails at once. */
const EARLY_REFRESH_MS = 60_000;

export type ModelCatalogueOptions = {
  model: CatalogueModelRef;
  /** The deployment's model key, resolved per read so a rotated credential is used next time. */
  apiKey: () => Promise<string | null>;
  /** Optional Google Web OAuth bearer token resolver (auto-refreshes expiring tokens). */
  googleOAuthToken?: () => Promise<{
    accessToken: string;
    quotaProject?: string;
  } | null>;
  /**
   * Optional Web OAuth token resolver across all OAuth-capable providers.
   * Supersedes `googleOAuthToken` when provided.
   */
  webOAuthToken?: ResolveWebOAuthTokenFn;
  /** Optional Vault credential status list (`credentialStore.list`). */
  listVaultCredentials?: () => Promise<readonly CredentialStatus[]>;
  /** Optional API key resolver for any connected provider beyond the active default provider. */
  providerApiKey?: (provider: PiProviderId) => Promise<string | null>;
  /** Models an admin allowed people to pick, read on every call so changes apply immediately. */
  allowlist?: () => Allowlist | undefined;
  environment?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  log?: (line: string) => void;
  now?: () => number;
  /** How often the listing and capability data are read again. See {@link REFRESH_MS}. */
  refreshMs?: number;
  timeoutMs?: number;
  /** Capability metadata URL (`models.dev` by default; `off` or `null` disables it). */
  capabilitiesUrl?: string | null;
};

export function createModelCatalogue(options: ModelCatalogueOptions) {
  const environment = options.environment ?? process.env;
  const request = options.fetch ?? fetch;
  const log = options.log ?? ((line: string) => console.warn(line));
  const now = options.now ?? Date.now;
  const refreshMs = options.refreshMs ?? REFRESH_MS;
  const { provider, defaultModel } = options.model;
  const source = modelSourceFor(options.model, environment);
  const primaryProvider: PiProviderId =
    provider === "openai" && source === "google"
      ? "google"
      : provider === "openai" && source === "xai"
        ? "xai"
        : provider;
  const vendor = sourceVendor(source);
  const fallback = signInFallback(source, environment);
  const capabilitiesUrl = (() => {
    const configured =
      options.capabilitiesUrl === undefined
        ? environment.SUPABOTS_MODEL_CAPABILITIES_URL?.trim() || MODELS_DEV
        : options.capabilitiesUrl;
    return !configured || configured === "off" ? null : configured;
  })();

  let snapshot: Snapshot | undefined;
  let primaryListed = false;
  let attemptedAt: number | undefined;
  let capabilities: { data: Capabilities; at: number } | undefined;
  let inFlight: Promise<void> | undefined;
  /** Set when `invalidate()` runs after a credential save/remove so the next read waits for it. */
  let pendingCredentialRefresh: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  /** Last successful live listing per secondary provider, preserved across transient 5xx/network faults. */
  const lastGoodSecondary = new Map<PiProviderId, Entry[]>();

  async function resolveWebOAuth(
    target: PiProviderId,
  ): Promise<ResolvedWebOAuthProviderToken | null> {
    if (!isWebOAuthRuntimeProvider(target)) return null;
    if (options.webOAuthToken) {
      return options.webOAuthToken(target).catch(() => null);
    }
    if (target === "google" && options.googleOAuthToken) {
      return options.googleOAuthToken().catch(() => null);
    }
    return null;
  }

  const fetchCtx: ListingFetchContext = {
    model: options.model,
    source,
    primaryProvider,
    environment,
    request,
    log,
    now,
    timeoutMs: options.timeoutMs,
    apiKey: options.apiKey,
    resolveWebOAuth,
    listVaultCredentials: options.listVaultCredentials,
    providerApiKey: options.providerApiKey,
    lastGoodSecondary,
  };

  async function readCapabilities(): Promise<void> {
    if (!capabilitiesUrl) return;
    if (capabilities && now() - capabilities.at < refreshMs) return;
    const loaded = await fetchCapabilities({
      capabilitiesUrl,
      request,
      timeoutMs: options.timeoutMs,
      log,
      now,
    });
    if (loaded) capabilities = loaded;
  }

  /** Read all connected providers and capability data again. Single flight; failures keep last good answer. */
  function refresh(): Promise<void> {
    inFlight ??= (async () => {
      attemptedAt = now();
      const [primaryResult, secondaryRaw] = await Promise.all([
        fetchPrimaryListing(fetchCtx),
        fetchSecondaryListings(fetchCtx),
        readCapabilities(),
      ]);
      const entries = primaryResult
        ? primaryResult.fromFallback
          ? (() => {
              const builtIn = piAiFallbackEntries(
                primaryProvider,
                capabilities?.data,
              );
              return builtIn.length > 0 ? builtIn : null;
            })()
          : primaryResult.entries
        : null;
      const secondary: SecondaryListing[] = secondaryRaw
        .map((item) =>
          item.fromFallback
            ? {
                provider: item.provider,
                entries: piAiFallbackEntries(item.provider, capabilities?.data),
              }
            : { provider: item.provider, entries: item.entries },
        )
        .filter((item) => item.entries.length > 0);
      if (entries) {
        primaryListed = true;
        snapshot = { entries, secondary, at: now() };
      } else if (!snapshot && fallback) {
        primaryListed = true;
        snapshot = { entries: fallback, secondary, at: now() };
        log(JSON.stringify({ type: "model-list-fallback", source }));
      } else if (snapshot) {
        // M5: Keep last good primary entries WITHOUT advancing `snapshot.at`, so RETRY_MS still fires.
        snapshot = { ...snapshot, secondary };
      } else if (secondary.length > 0) {
        snapshot = { entries: [], secondary, at: 0 };
      }
    })().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  }

  /**
   * Trigger a post-mutation refresh after a provider key or OAuth credential is saved/removed.
   * Chains after any in-flight refresh and makes the next `read()` / `available()` await it.
   */
  function invalidate(): Promise<void> {
    const work = (
      inFlight ? inFlight.then(() => refresh()) : refresh()
    ).finally(() => {
      if (pendingCredentialRefresh === work) {
        pendingCredentialRefresh = undefined;
      }
    });
    pendingCredentialRefresh = work;
    return work;
  }

  async function current(): Promise<Snapshot | undefined> {
    if (pendingCredentialRefresh) {
      await pendingCredentialRefresh;
    }
    if (!snapshot) {
      if (inFlight) await inFlight;
      else if (attemptedAt === undefined || now() - attemptedAt >= RETRY_MS)
        await refresh();
      return snapshot;
    }
    if (
      now() - snapshot.at >= refreshMs &&
      !inFlight &&
      (attemptedAt === undefined || now() - attemptedAt >= RETRY_MS)
    )
      void refresh();
    return snapshot;
  }

  const qualifyPrimary = primaryProvider === "openrouter";

  function configured(): ModelOption {
    return optionForEntry(
      enrichEntry(
        { id: defaultModel, created: 0 },
        source,
        vendor,
        capabilities?.data,
      ),
      primaryProvider,
      vendor,
      qualifyPrimary,
    );
  }

  function enforced(): Allowlist | undefined {
    const allowlist = options.allowlist?.();
    return allowlist?.enabled ? allowlist : undefined;
  }

  async function offered(
    everything: boolean,
  ): Promise<{ models: ModelOption[]; default: string } | null> {
    const found = await current();
    if (!found) return null;
    return buildOfferedCatalogue({
      snapshot: found,
      provider,
      primaryProvider,
      source,
      vendor,
      defaultModel,
      pinned: options.model.pinned,
      qualifyPrimary,
      capabilities: capabilities?.data,
      configuredOption: configured,
      allowlist: everything ? undefined : enforced(),
    });
  }

  async function read(): Promise<ModelCatalogue> {
    const exposure: ModelExposure = enforced() ? "allowed" : "all";
    const found = await offered(false);
    if (!found)
      return {
        provider,
        source,
        exposure,
        default: defaultModel,
        models: [configured()],
        choosable: false,
      };
    return {
      provider,
      source,
      exposure,
      default: found.default,
      models: found.models,
      choosable: found.models.length > 1,
    };
  }

  async function available(): Promise<AvailableModels> {
    const exposure: ModelExposure = options.allowlist ? "allowed" : "all";
    const found = await offered(true);
    return {
      provider,
      source,
      exposure,
      default: found?.default ?? defaultModel,
      models: found?.models ?? [configured()],
      listed:
        found !== null &&
        (primaryListed || (snapshot?.secondary.length ?? 0) > 0),
    };
  }

  async function choose(
    saved: { model?: string | null; effort?: string | null } | null | undefined,
    atLeast?: (typeof EFFORT_ORDER)[number],
  ): Promise<RunChoice> {
    const catalogue = await read();
    return resolveRunChoice({
      models: catalogue.models,
      defaultId: catalogue.default,
      primaryProvider,
      listed: snapshot !== undefined,
      saved,
      atLeast,
    });
  }

  let lastEarly = Number.NEGATIVE_INFINITY;
  const unsubscribe = onModelRejected(() => {
    if (now() - lastEarly < EARLY_REFRESH_MS) return;
    lastEarly = now();
    log(JSON.stringify({ type: "model-list-refresh-early", source }));
    void refresh();
  });

  return {
    source,
    read,
    available,
    choose,
    refresh,
    invalidate,
    async allows(id: string): Promise<boolean> {
      const catalogue = await read();
      return Boolean(findOfferedModel(catalogue.models, id, primaryProvider));
    },
    async effortsFor(id: string): Promise<string[]> {
      const catalogue = await read();
      return (
        findOfferedModel(catalogue.models, id, primaryProvider)?.efforts ?? []
      );
    },
    start(): () => void {
      void refresh();
      timer ??= setInterval(() => void refresh(), refreshMs);
      timer.unref?.();
      return () => {
        if (timer) clearInterval(timer);
        timer = undefined;
        unsubscribe();
      };
    },
  };
}

export type ModelCatalogueReader = ReturnType<typeof createModelCatalogue>;
