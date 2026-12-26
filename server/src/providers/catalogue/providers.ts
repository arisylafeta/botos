import {
  getPiKeyProviderEntry,
  PI_KEY_PROVIDER_IDS,
} from "@openbot/shared/provider-registry";
import { botosModel } from "../../config";
import type {
  PiProviderId,
  WebOAuthRuntimeProviderId,
} from "../../runtime/provider-auth";
import { modelVendor } from "./normalize";
import type {
  CatalogueModelRef,
  ModelSource,
  SecondaryCredential,
} from "./types";

const OPENAI_API = "https://api.openai.com";
const ANTHROPIC_API = "https://api.anthropic.com";
const XAI_API = "https://api.x.ai";
const OPENROUTER_MODELS_API = "https://openrouter.ai/api/v1/models";
const OPENCODE_MODELS_API = "https://opencode.ai/zen/v1/models";
const OPENCODE_GO_MODELS_API = "https://opencode.ai/zen/go/v1/models";
const GOOGLE_NATIVE_MODELS_API =
  "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000";
const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434/v1";
const ANTHROPIC_VERSION = "2023-06-01";
const ANTHROPIC_OAUTH_BETA = "oauth-2025-04-20";
const ANTHROPIC_OAUTH_PREFIX = "sk-ant-oat";

export const CONNECTED_PROVIDER_ORDER: readonly PiProviderId[] = [
  "anthropic",
  "google",
  "openai",
  "openai-codex",
  "openrouter",
  "github-copilot",
  "opencode",
  "opencode-go",
  "xai",
  ...PI_KEY_PROVIDER_IDS.filter(
    (id) => id !== "openrouter" && id !== "opencode" && id !== "opencode-go",
  ),
  "ollama",
];

const WEB_OAUTH_RUNTIME_PROVIDERS: ReadonlySet<PiProviderId> = new Set([
  "google",
  "openrouter",
  "github-copilot",
  "openai-codex",
  "anthropic",
]);

const GATEWAY_PROVIDERS: ReadonlySet<PiProviderId> = new Set([
  "openrouter",
  "github-copilot",
  "opencode",
  "opencode-go",
  "ollama",
]);

const SOURCE_VENDORS: Partial<Record<ModelSource, string>> = {
  openai: "openai",
  chatgpt: "openai",
  anthropic: "anthropic",
  claude: "anthropic",
  google: "google",
  xai: "xai",
};

const PROVIDER_SOURCES: Partial<Record<PiProviderId, ModelSource>> = {
  anthropic: "anthropic",
  google: "google",
  openai: "openai",
  "openai-codex": "chatgpt",
  xai: "xai",
};

const OAUTH_ENV_VARS: Partial<Record<PiProviderId, readonly string[]>> = {
  "openai-codex": [
    "OPENAI_CODEX_OAUTH_TOKEN",
    "CHATGPT_OAUTH_TOKEN",
    "OPENAI_OAUTH_TOKEN",
  ],
  "github-copilot": ["GITHUB_COPILOT_OAUTH_TOKEN", "COPILOT_GITHUB_TOKEN"],
};

const API_KEY_ENV_VARS: Partial<Record<PiProviderId, readonly string[]>> = {
  openrouter: ["OPENROUTER_API_KEY"],
  opencode: ["OPENCODE_API_KEY"],
  "opencode-go": ["OPENCODE_GO_API_KEY"],
  xai: ["XAI_API_KEY"],
};

export function isWebOAuthRuntimeProvider(
  provider: PiProviderId,
): provider is WebOAuthRuntimeProviderId {
  return WEB_OAUTH_RUNTIME_PROVIDERS.has(provider);
}

function base(value: string | undefined, fallback: string): string {
  return (value?.trim() || fallback).replace(/\/+$/, "");
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

function bearerHeaders(token: string | null): Record<string, string> {
  return token ? { authorization: `Bearer ${token}` } : {};
}

function anthropicOAuthHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    "anthropic-version": ANTHROPIC_VERSION,
    "anthropic-beta": ANTHROPIC_OAUTH_BETA,
  };
}

function ollamaModelsUrl(rawBase: string): string {
  const trimmed = rawBase.replace(/\/+$/, "");
  const versioned = /\/v\d+$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
  return `${versioned}/models`;
}

function staticProviderModelsUrl(provider: PiProviderId): string | null {
  switch (provider) {
    case "openrouter":
      return OPENROUTER_MODELS_API;
    case "opencode":
      return OPENCODE_MODELS_API;
    case "opencode-go":
      return OPENCODE_GO_MODELS_API;
    case "xai":
      return `${XAI_API}/v1/language-models`;
    default:
      return getPiKeyProviderEntry(provider)?.modelsUrl ?? null;
  }
}

/** OpenBot's own sign-in proxy for Google and xAI, which the Desktop points `OPENAI_BASE_URL` at. */
export function signedInThroughProxy(
  environment: Record<string, string | undefined>,
): boolean {
  return /\/api\/model-provider\/v1\/?$/.test(
    environment.OPENAI_BASE_URL?.trim() ?? "",
  );
}

export function isNonOfficialOpenAIBaseUrl(
  environment: Record<string, string | undefined>,
): boolean {
  const configured = environment.OPENAI_BASE_URL?.trim();
  if (!configured) return false;
  return hostOf(configured) !== hostOf(OPENAI_API);
}

function anthropicOAuthToken(
  key: string | null,
  environment: Record<string, string | undefined>,
): string | null {
  const resolved = key?.trim();
  if (resolved)
    return resolved.includes(ANTHROPIC_OAUTH_PREFIX) ? resolved : null;
  return (
    environment.CLAUDE_CODE_OAUTH_TOKEN?.trim() ||
    environment.ANTHROPIC_OAUTH_TOKEN?.trim() ||
    null
  );
}

/** Who is behind the endpoint the Bots call, for listing and thinking rules. */
export function modelSourceFor(
  model: Pick<CatalogueModelRef, "provider" | "plan">,
  environment: Record<string, string | undefined>,
): ModelSource {
  if (model.plan)
    return model.plan.provider === "claude" ? "claude" : "chatgpt";
  if (model.provider !== "openai") {
    const direct = PROVIDER_SOURCES[model.provider];
    if (direct) return direct;
    if (
      GATEWAY_PROVIDERS.has(model.provider) ||
      getPiKeyProviderEntry(model.provider)
    ) {
      return "gateway";
    }
  }
  const selectedProvider = (
    environment.SUPABOTS_PROVIDER ?? environment.BOT_PROVIDER
  )
    ?.trim()
    .toLowerCase();
  if (
    selectedProvider === "google" ||
    selectedProvider === "gemini" ||
    selectedProvider === "google-gemini"
  ) {
    return "google";
  }
  const configured = environment.OPENAI_BASE_URL?.trim();
  if (!configured) return "openai";
  const host = hostOf(configured);
  if (host === hostOf(OPENAI_API)) return "openai";
  if (host === "generativelanguage.googleapis.com") return "google";
  if (host === "api.x.ai") return "xai";
  if (signedInThroughProxy(environment)) {
    const vendor = modelVendor(botosModel(environment) ?? "");
    if (vendor === "google" || vendor === "xai") return vendor;
  }
  return "gateway";
}

/** The vendor whose models a source lists, for reading their capabilities. */
export function sourceVendor(source: ModelSource): string | undefined {
  return SOURCE_VENDORS[source];
}

export function sourceForProvider(provider: PiProviderId): ModelSource {
  return PROVIDER_SOURCES[provider] ?? "gateway";
}

/** The listing endpoint under the base URL the Bots call, which may or may not end in its version. */
export function modelsUrl(
  provider: PiProviderId,
  environment: Record<string, string | undefined>,
): string {
  const root =
    provider === "anthropic"
      ? base(environment.ANTHROPIC_BASE_URL, ANTHROPIC_API)
      : base(environment.OPENAI_BASE_URL, OPENAI_API);
  const versioned = /\/v\d+(beta)?(\/openai)?$/.test(root)
    ? root
    : `${root}/v1`;
  return provider === "anthropic"
    ? `${versioned}/models?limit=1000`
    : `${versioned}/models`;
}

/** Builds the primary provider's model-listing HTTP request, or null when none applies. */
export function listingRequest(
  model: CatalogueModelRef,
  source: ModelSource,
  environment: Record<string, string | undefined>,
  key: string | null,
): { url: string; headers: Record<string, string> } | null {
  if (source === "chatgpt") {
    const plan = model.plan;
    if (!plan) return null;
    return {
      url: `${plan.endpoint.href.replace(/\/+$/, "")}/models`,
      headers: { "x-openbot-agent-token": plan.token },
    };
  }
  if (source === "claude") {
    // Use the plan's OAuth token (`CLAUDE_CODE_OAUTH_TOKEN`), never `plan.token` (MANAGED_AGENT_TOKEN).
    const oauth = environment.CLAUDE_CODE_OAUTH_TOKEN?.trim();
    if (!model.plan || !oauth) return null;
    return {
      url: modelsUrl("anthropic", environment),
      headers: anthropicOAuthHeaders(oauth),
    };
  }
  if (source === "anthropic") {
    const oauth = anthropicOAuthToken(key, environment);
    return {
      url: modelsUrl("anthropic", environment),
      headers: oauth
        ? anthropicOAuthHeaders(oauth)
        : {
            ...(key ? { "x-api-key": key } : {}),
            "anthropic-version": ANTHROPIC_VERSION,
          },
    };
  }
  if (model.provider === "google" && !environment.OPENAI_BASE_URL?.trim()) {
    const googleOAuth =
      environment.GOOGLE_OAUTH_TOKEN?.trim() ||
      environment.GEMINI_OAUTH_TOKEN?.trim();
    if (googleOAuth) {
      return {
        url: GOOGLE_NATIVE_MODELS_API,
        headers: { authorization: `Bearer ${googleOAuth}` },
      };
    }
    return key
      ? { url: GOOGLE_NATIVE_MODELS_API, headers: { "x-goog-api-key": key } }
      : null;
  }
  if (model.provider === "github-copilot") return null;
  const staticUrl = staticProviderModelsUrl(model.provider);
  if (staticUrl) return { url: staticUrl, headers: bearerHeaders(key) };
  if (getPiKeyProviderEntry(model.provider)) return null;
  if (model.provider === "ollama") {
    const raw =
      environment.OLLAMA_BASE_URL?.trim() ||
      environment.OLLAMA_HOST?.trim() ||
      environment.OPENAI_BASE_URL?.trim() ||
      DEFAULT_OLLAMA_BASE_URL;
    return { url: ollamaModelsUrl(raw), headers: bearerHeaders(key) };
  }
  const url = modelsUrl("openai", environment);
  return {
    url:
      source === "xai" && hostOf(url) === "api.x.ai"
        ? url.replace(/\/models$/, "/language-models")
        : url,
    headers: bearerHeaders(key),
  };
}

/** Builds a secondary connected provider's listing request, or null when built-in catalogs apply. */
export function secondaryListingRequest(
  provider: PiProviderId,
  credential: SecondaryCredential,
  environment: Record<string, string | undefined>,
): { url: string; headers: Record<string, string> } | null {
  if (provider === "ollama") {
    if (credential.kind !== "local") return null;
    return {
      url: ollamaModelsUrl(credential.baseUrl),
      headers: bearerHeaders(credential.token),
    };
  }
  if (credential.kind === "local") return null;
  if (provider === "anthropic") {
    const isOAuth =
      credential.kind === "oauth" ||
      credential.token.includes(ANTHROPIC_OAUTH_PREFIX);
    return {
      url: modelsUrl("anthropic", environment),
      headers: isOAuth
        ? anthropicOAuthHeaders(credential.token)
        : {
            "x-api-key": credential.token,
            "anthropic-version": ANTHROPIC_VERSION,
          },
    };
  }
  if (provider === "google") {
    return credential.kind === "oauth"
      ? {
          url: GOOGLE_NATIVE_MODELS_API,
          headers: {
            authorization: `Bearer ${credential.token}`,
            ...(credential.quotaProject
              ? { "x-goog-user-project": credential.quotaProject }
              : {}),
          },
        }
      : {
          url: GOOGLE_NATIVE_MODELS_API,
          headers: { "x-goog-api-key": credential.token },
        };
  }
  if (provider === "openai") {
    return {
      url: `${OPENAI_API}/v1/models`,
      headers: bearerHeaders(credential.token),
    };
  }
  const staticUrl = staticProviderModelsUrl(provider);
  return staticUrl
    ? { url: staticUrl, headers: bearerHeaders(credential.token) }
    : null;
}

/** Resolves an environment credential for a secondary provider, or null if none is set. */
export function envCredentialForProvider(
  provider: PiProviderId,
  environment: Record<string, string | undefined>,
): SecondaryCredential | null {
  const firstEnv = (...names: string[]): string | null => {
    for (const name of names) {
      const val = environment[name]?.trim();
      if (val) return val;
    }
    return null;
  };
  if (provider === "anthropic") {
    const oauth = firstEnv("CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN");
    if (oauth) return { kind: "oauth", token: oauth };
    const key = firstEnv("ANTHROPIC_API_KEY");
    return key ? { kind: "api_key", token: key } : null;
  }
  if (provider === "google") {
    const oauth = firstEnv("GOOGLE_OAUTH_TOKEN", "GEMINI_OAUTH_TOKEN");
    if (oauth) return { kind: "oauth", token: oauth };
    const key = firstEnv("GOOGLE_API_KEY", "GEMINI_API_KEY");
    return key ? { kind: "api_key", token: key } : null;
  }
  if (provider === "openai") {
    // B4: When OPENAI_BASE_URL points to a non-OpenAI host, never send OPENAI_API_KEY to api.openai.com.
    if (isNonOfficialOpenAIBaseUrl(environment)) return null;
    const key = firstEnv("OPENAI_API_KEY");
    return key ? { kind: "api_key", token: key } : null;
  }
  if (provider === "ollama") {
    const baseUrl = firstEnv("OLLAMA_BASE_URL", "OLLAMA_HOST");
    if (!baseUrl) return null;
    return { kind: "local", baseUrl, token: firstEnv("OLLAMA_API_KEY") };
  }
  const oauthVars = OAUTH_ENV_VARS[provider];
  if (oauthVars) {
    const oauth = firstEnv(...oauthVars);
    return oauth ? { kind: "oauth", token: oauth } : null;
  }
  const apiKeyVars =
    API_KEY_ENV_VARS[provider] ?? getPiKeyProviderEntry(provider)?.envVars;
  if (!apiKeyVars) return null;
  const key = firstEnv(...apiKeyVars);
  return key ? { kind: "api_key", token: key } : null;
}

/**
 * Guards against ever sending OpenBot's harness token (`MANAGED_AGENT_TOKEN`) anywhere other than
 * the plan's own harness endpoint origin.
 */
export function sendsHarnessTokenAway(
  model: CatalogueModelRef,
  _environment: Record<string, string | undefined>,
  asked: { url: string; headers: Record<string, string> },
): boolean {
  const tokens = [model.plan?.token]
    .map((token) => token?.trim())
    .filter((token): token is string => !!token);
  const carried = Object.values(asked.headers).some((value) =>
    tokens.some((token) => value.includes(token)),
  );
  if (!carried) return false;
  return (
    !model.plan || new URL(asked.url).origin !== model.plan.endpoint.origin
  );
}
