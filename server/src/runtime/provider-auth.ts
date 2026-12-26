import type * as Pi from "@mariozechner/pi-ai";
import { getModels } from "@mariozechner/pi-ai";
import { getOAuthApiKey, getOAuthProvider } from "@mariozechner/pi-ai/oauth";
import * as Reg from "@openbot/shared/provider-registry";
import { attachGoogleOAuthTokenResolver } from "./providers/google-oauth.provider";

export type PiProviderId =
  | "anthropic"
  | "google"
  | "openai"
  | "openai-codex"
  | "github-copilot"
  | "xai"
  | "ollama"
  | Reg.PiKeyProviderId;
export type PiAuthMethod = "api_key" | "oauth" | "local";
export type ResolveOAuthApiKeyFn = typeof getOAuthApiKey;
export type WebOAuthRuntimeProviderId =
  | "google"
  | "openrouter"
  | "github-copilot"
  | "openai-codex"
  | "anthropic";
export type ResolvedWebOAuthProviderToken = {
  accessToken: string;
  quotaProject?: string;
  baseUrl?: string;
};
export type ResolveWebOAuthTokenFn = (
  p: WebOAuthRuntimeProviderId,
) => Promise<ResolvedWebOAuthProviderToken | null>;
export interface PiProviderAuthInput {
  provider?: string;
  model?: string;
  apiKey?: string | null;
  baseUrl?: string;
  oauthCredentials?: Record<string, Pi.OAuthCredentials>;
  env?: Record<string, string | undefined>;
  resolveOAuthApiKey?: ResolveOAuthApiKeyFn;
  resolveWebOAuthToken?: ResolveWebOAuthTokenFn;
  preferApiKey?: boolean;
}
export interface ResolvedPiRuntimeConfig {
  provider: PiProviderId;
  modelId: string;
  model: Pi.Model<Pi.Api>;
  apiKey: string | undefined;
  authMethod: PiAuthMethod;
  authSource: string;
  baseUrl?: string;
  updatedOAuthCredentials?: Pi.OAuthCredentials;
  webOAuthProvider?: WebOAuthRuntimeProviderId;
}
export class PiProviderAuthError extends Error {
  readonly code = "PI_PROVIDER_AUTH_MISSING";
  readonly provider: PiProviderId;
  constructor(provider: PiProviderId, message: string) {
    super(message);
    this.name = "PiProviderAuthError";
    this.provider = provider;
  }
}

type Env = Record<string, string | undefined>;
type M = Pi.Model<Pi.Api>;
const ZERO = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const NX = /^gemini-(?:[4-9]\b|helium\b|(?:pro|flash(?:-lite)?)-latest\b)/i;
const sp = (s?: string) => (s ? s.split(" ") : []);
const normOai = (s: string) => {
  const t = s.trim().replace(/\/+$/, "");
  return /\/v\d+$/.test(t) ? t : `${t}/v1`;
};
const normAnt = (s: string) =>
  s.trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
function readEnv(env: Env, ks: readonly string[]) {
  for (const key of ks) {
    const value = env[key]?.trim();
    if (value) return { key, value };
  }
  return undefined;
}

export function omitDisabledThinking(payload: unknown, model: M): unknown {
  if (!payload || typeof payload !== "object") return undefined;
  const r = payload as Record<string, unknown>;
  if (model.api === "anthropic-messages") {
    if ((r.thinking as { type?: string } | undefined)?.type === "disabled") {
      const { thinking: _, ...rest } = r;
      return rest;
    }
    return undefined;
  }
  if (model.api === "google-generative-ai" && NX.test(model.id)) {
    const cfg = r.config as Record<string, unknown> | undefined;
    const tc = cfg?.thinkingConfig as
      | { thinkingBudget?: unknown; includeThoughts?: unknown }
      | undefined;
    if (cfg && tc?.thinkingBudget === 0 && tc.includeThoughts !== true) {
      const { thinkingConfig: _, ...next } = cfg;
      return { ...r, config: next };
    }
  }
  return undefined;
}

const CORE = `
anthropic|claude claude-code anthropic-oauth|claude-sonnet-4-5|anthropic-messages|https://api.anthropic.com|200000|16384|anthropic|anthropic|CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_OAUTH_TOKEN|ANTHROPIC_API_KEY|ant|Anthropic credentials are not configured. Set ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN.
google|gemini google-gemini google-generative-ai|gemini-2.5-flash|google-generative-ai|https://generativelanguage.googleapis.com/v1beta|1048576|65536|google|google google-gemini|GOOGLE_OAUTH_TOKEN GEMINI_OAUTH_TOKEN|GOOGLE_API_KEY GEMINI_API_KEY||Google Gemini credentials are not configured. Set GOOGLE_API_KEY, GEMINI_API_KEY, or GOOGLE_OAUTH_TOKEN.
openai-codex|codex chatgpt-oauth|gpt-5.2-codex|openai-codex-responses|https://chatgpt.com/backend-api|272000|128000|openai-codex|openai-codex|OPENAI_CODEX_OAUTH_TOKEN CHATGPT_OAUTH_TOKEN OPENAI_OAUTH_TOKEN||all|ChatGPT / OpenAI Codex OAuth credentials are not configured. Set OPENAI_CODEX_OAUTH_TOKEN or connect ChatGPT OAuth.
github-copilot|copilot|claude-sonnet-4|openai-completions|https://api.individual.githubcopilot.com|128000|16384|github-copilot|github-copilot|GITHUB_COPILOT_OAUTH_TOKEN COPILOT_GITHUB_TOKEN||all|GitHub Copilot OAuth credentials are not configured.
openai|chatgpt|gpt-4.1|openai-responses|https://api.openai.com/v1|128000|16384||||OPENAI_API_KEY||OpenAI credentials are not configured. Set OPENAI_API_KEY, OPENAI_CODEX_OAUTH_TOKEN, or OPENAI_BASE_URL.
xai|x-ai grok|grok-4|openai-completions|https://api.x.ai/v1|131072|16384||||XAI_API_KEY||xAI credentials are not configured. Set XAI_API_KEY.
ollama|local openai-compatible|llama3.2|openai-completions|http://127.0.0.1:11434/v1|128000|8192||||||
`
  .trim()
  .split("\n");

const ROWS = new Map<PiProviderId, string[]>();
const ALIAS: Record<string, PiProviderId> = {};
for (const ln of CORE) {
  const c = ln.split("|");
  const id = c[0] as PiProviderId;
  ROWS.set(id, c);
  for (const a of [id, ...sp(c[1])]) ALIAS[a] = id;
}
for (const id of Reg.PI_KEY_PROVIDER_IDS)
  for (const a of [id, ...(Reg.PI_KEY_PROVIDER_REGISTRY[id].aliases ?? [])])
    ALIAS[a] = id;

const ORDER: PiProviderId[] = [
  "anthropic",
  "google",
  "openai-codex",
  "github-copilot",
  "openai",
  "openrouter",
  "opencode",
  "opencode-go",
  "xai",
  ...Reg.PI_KEY_PROVIDER_IDS.filter(
    (k) => !["openrouter", "opencode", "opencode-go", "xai"].includes(k),
  ),
];
const SLASH = new Set<PiProviderId>(
  Reg.PI_KEY_PROVIDER_IDS.filter(
    (id) => Reg.PI_KEY_PROVIDER_REGISTRY[id].slashModelIds,
  ),
);

export const normalizePiProvider = (raw?: string): PiProviderId | undefined =>
  raw?.trim() ? ALIAS[raw.trim().toLowerCase()] : undefined;
export const defaultPiModelFor = (p: PiProviderId): string =>
  Reg.getPiKeyProviderEntry(p)?.defaultModel ?? ROWS.get(p)?.[2] ?? "gpt-4.1";

export function parseProviderAndModel(
  spec: string | undefined,
  expRaw?: string,
) {
  const t = spec?.trim();
  const exp = normalizePiProvider(expRaw);
  if (!t) return { provider: exp };
  const i = t.indexOf("/");
  if (i > 0) {
    const pre = normalizePiProvider(t.slice(0, i));
    const rest = t.slice(i + 1).trim();
    if (pre && rest) {
      if (exp === "openrouter" || (!exp && pre === "openrouter"))
        return {
          provider: "openrouter" as PiProviderId,
          modelId: pre === "openrouter" && rest.includes("/") ? rest : t,
        };
      if (exp && SLASH.has(exp))
        return { provider: exp, modelId: pre === exp ? rest : t };
      return { provider: exp ?? pre, modelId: rest };
    }
  }
  return { provider: exp, modelId: t };
}

function inferProvider(
  env: Env,
  creds?: Record<string, Pi.OAuthCredentials>,
): PiProviderId {
  for (const id of ORDER) {
    const r = ROWS.get(id);
    const ke = Reg.getPiKeyProviderEntry(id);
    const ks = [...sp(r?.[9]), ...(r ? sp(r[10]) : (ke?.envVars ?? []))];
    if (sp(r?.[8]).some((k) => creds?.[k]) || readEnv(env, ks)) return id;
  }
  if (readEnv(env, ["OLLAMA_BASE_URL", "OLLAMA_HOST"])) return "ollama";
  return readEnv(env, ["OPENAI_BASE_URL"]) ? "openai" : "anthropic";
}

export function resolvePiModel(
  p: PiProviderId,
  id: string,
  o?: { baseUrl?: string; env?: Env },
): M {
  const env = o?.env ?? process.env;
  const resp =
    readEnv(env, [
      "SUPABOTS_OPENAI_API",
      "COPILOTKIT_OPENAI_API",
    ])?.value.toLowerCase() === "responses";
  const envB =
    p === "ollama"
      ? readEnv(env, ["OLLAMA_BASE_URL", "OLLAMA_HOST", "OPENAI_BASE_URL"])
          ?.value
      : p === "openai"
        ? readEnv(env, ["OPENAI_BASE_URL"])?.value
        : p === "anthropic"
          ? readEnv(env, ["ANTHROPIC_BASE_URL"])?.value
          : undefined;
  const rawBase = o?.baseUrl ?? envB;
  if (p !== "ollama") {
    let cat: M | undefined;
    try {
      const ms = (getModels(p as Pi.KnownProvider) as M[]) ?? [];
      cat =
        ms.find((m) => m.id === id) ??
        ms.find((m) => m.id.toLowerCase() === id.toLowerCase());
    } catch {}
    if (cat) {
      if (p === "openai" && rawBase)
        return {
          ...cat,
          baseUrl: normOai(rawBase),
          api: resp ? "openai-responses" : "openai-completions",
        };
      if (p === "anthropic" && rawBase)
        return { ...cat, baseUrl: normAnt(rawBase) };
      return o?.baseUrl
        ? { ...cat, baseUrl: o.baseUrl.trim().replace(/\/+$/, "") }
        : cat;
    }
  }
  const r = ROWS.get(p);
  const ke = Reg.getPiKeyProviderEntry(p);
  const api = (
    p === "openai" && rawBase && !resp
      ? "openai-completions"
      : (r?.[3] ?? ke?.api ?? "openai-responses")
  ) as Pi.Api;
  const raw = rawBase ?? r?.[4] ?? ke?.baseUrl ?? "";
  const isOai =
    p === "openai" ||
    p === "ollama" ||
    p === "xai" ||
    (Boolean(ke && !r) && api === "openai-completions");
  const baseUrl = !raw
    ? ""
    : api === "anthropic-messages"
      ? normAnt(raw)
      : isOai
        ? normOai(raw)
        : raw.trim().replace(/\/+$/, "");
  const reasoning =
    p === "google"
      ? !(
          /^gemini-(?:1\.|2\.0)\b|^gemma-[123]\b/i.test(id) &&
          !/thinking/i.test(id)
        )
      : p === "ollama"
        ? /r1|qwq|deepseek/.test(id)
        : p === "openai"
          ? /^(?:o[134]|gpt-5)/.test(id)
          : true;
  return {
    id,
    name: id,
    api,
    provider: p,
    baseUrl,
    reasoning,
    input: p === "ollama" ? ["text"] : ["text", "image"],
    cost: ZERO,
    contextWindow: Number(r?.[5]) || 128_000,
    maxTokens: Number(r?.[6]) || 16_384,
  };
}

export async function resolvePiProviderAuth(
  input: PiProviderAuthInput = {},
): Promise<ResolvedPiRuntimeConfig> {
  const env = input.env ?? process.env;
  const resolveOAuth = input.resolveOAuthApiKey ?? getOAuthApiKey;
  const parsed = parseProviderAndModel(
    input.model ?? readEnv(env, ["SUPABOTS_MODEL", "BOT_MODEL"])?.value,
    input.provider ??
      readEnv(env, ["SUPABOTS_PROVIDER", "BOT_PROVIDER"])?.value,
  );
  const provider: PiProviderId =
    parsed.provider ?? inferProvider(env, input.oauthCredentials);
  const exp = input.apiKey?.trim() || undefined;
  let baseUrl = input.baseUrl?.trim() || undefined;

  const done = (
    p: PiProviderId,
    apiKey: string | undefined,
    authMethod: PiAuthMethod,
    authSource: string,
    x?: {
      gB?: string;
      gP?: string;
      upd?: Pi.OAuthCredentials;
      web?: WebOAuthRuntimeProviderId;
      url?: string;
    },
  ): ResolvedPiRuntimeConfig => {
    let model = resolvePiModel(p, parsed.modelId || defaultPiModelFor(p), {
      baseUrl: x?.url ?? baseUrl,
      env,
    });
    if (x?.gB) {
      const hdr: Record<string, string> = {
        ...model.headers,
        Authorization: `Bearer ${x.gB}`,
      };
      if (x.gP) hdr["x-goog-user-project"] = x.gP;
      model = { ...model, headers: hdr };
      if (x.web === "google" && input.resolveWebOAuthToken) {
        const rw = input.resolveWebOAuthToken;
        attachGoogleOAuthTokenResolver(model, () => rw("google"));
      }
    }
    const out: ResolvedPiRuntimeConfig = {
      provider: p,
      modelId: model.id,
      model,
      apiKey,
      authMethod,
      authSource,
    };
    if (model.baseUrl) out.baseUrl = model.baseUrl;
    if (x?.upd) out.updatedOAuthCredentials = x.upd;
    if (x?.web) out.webOAuthProvider = x.web;
    return out;
  };

  if (provider === "ollama") {
    const def = readEnv(env, [
      "OLLAMA_BASE_URL",
      "OLLAMA_HOST",
      "OPENAI_BASE_URL",
    ])?.value;
    const ke = readEnv(env, ["OLLAMA_API_KEY"]);
    return done(
      "ollama",
      exp ?? ke?.value ?? "ollama",
      "local",
      exp ? "explicit" : (ke?.key ?? "ollama:local"),
      {
        url: normOai(baseUrl ?? def ?? "http://127.0.0.1:11434/v1"),
      },
    );
  }
  if (provider === "openai") {
    const cb = baseUrl ?? readEnv(env, ["OPENAI_BASE_URL"])?.value;
    if (cb) baseUrl = normOai(cb);
  } else if (provider === "azure-openai-responses" && !baseUrl) {
    const rn = readEnv(env, ["AZURE_OPENAI_RESOURCE_NAME"])?.value;
    baseUrl =
      readEnv(env, ["AZURE_OPENAI_BASE_URL"])?.value ??
      (rn ? `https://${rn}.openai.azure.com/openai/v1` : undefined);
  }

  const r = ROWS.get(provider);
  const ke = Reg.getPiKeyProviderEntry(provider);
  const isG = provider === "google";
  const oaiKeep =
    provider === "openai" &&
    Boolean(
      (exp || readEnv(env, ["OPENAI_API_KEY"])) &&
        (input.preferApiKey || parsed.modelId),
    );
  const webId = (
    provider === "openai"
      ? !baseUrl && !oaiKeep
        ? "openai-codex"
        : undefined
      : provider === "openrouter"
        ? "openrouter"
        : r?.[7]
  ) as WebOAuthRuntimeProviderId | undefined;
  if (webId) {
    const web = await input.resolveWebOAuthToken?.(webId);
    if (web?.accessToken) {
      const p = provider === "openai" ? "openai-codex" : provider;
      return done(
        p,
        isG ? undefined : web.accessToken,
        "oauth",
        `web_oauth:${webId}`,
        {
          gB: isG ? web.accessToken : undefined,
          gP: web.quotaProject,
          web: webId,
          url: baseUrl ?? web.baseUrl,
        },
      );
    }
  }
  if (exp) {
    const isO =
      r?.[11] === "all" || (r?.[11] === "ant" && exp.includes("sk-ant-oat"));
    return done(provider, exp, isO ? "oauth" : "api_key", "explicit");
  }
  if (provider !== "openai" && r?.[8] && input.oauthCredentials) {
    const ck = sp(r[8]).find((k) => input.oauthCredentials?.[k]);
    if (ck) {
      if (isG && !input.resolveOAuthApiKey && !getOAuthProvider(ck))
        throw new PiProviderAuthError(
          "google",
          `Google OAuth provider "${ck}" is not registered in pi-ai.`,
        );
      const o = await resolveOAuth(ck, input.oauthCredentials);
      if (o)
        return done(
          provider,
          isG ? undefined : o.apiKey,
          "oauth",
          `oauth:${ck}`,
          { gB: isG ? o.apiKey : undefined, upd: o.newCredentials },
        );
    }
  }
  if (provider !== "openai" && r?.[9]) {
    const oe = readEnv(env, sp(r[9]));
    if (oe)
      return done(provider, isG ? undefined : oe.value, "oauth", oe.key, {
        gB: isG ? oe.value : undefined,
      });
  }
  const vars = r
    ? sp(r[10])
    : [...(ke?.envVars ?? []), ...(ke?.runtimeFallbackEnvVars ?? [])];
  const kv = readEnv(env, vars);
  if (kv) return done(provider, kv.value, "api_key", kv.key);
  if (provider === "openai") {
    if (baseUrl) return done("openai", "local", "local", "OPENAI_BASE_URL");
    const o = input.oauthCredentials?.["openai-codex"]
      ? await resolveOAuth("openai-codex", input.oauthCredentials)
      : null;
    if (o)
      return done("openai-codex", o.apiKey, "oauth", "oauth:openai-codex", {
        upd: o.newCredentials,
      });
    const oe = readEnv(env, sp(ROWS.get("openai-codex")?.[9]));
    if (oe) return done("openai-codex", oe.value, "oauth", oe.key);
  }
  const fb = ke
    ? `${ke.displayName} credentials are not configured. Set ${ke.envVars.join(" or ")}.`
    : `${provider} credentials are not configured.`;
  throw new PiProviderAuthError(provider, r?.[12] || fb);
}

export const isModelObject = (v: unknown): v is M =>
  Boolean(
    v && typeof v === "object" && "id" in v && "api" in v && "provider" in v,
  );

export async function resolveRuntimeAuth(
  o: Omit<PiProviderAuthInput, "model"> & {
    model?: string | M;
    resolveAuth?: (i: PiProviderAuthInput) => Promise<ResolvedPiRuntimeConfig>;
  },
) {
  const fn = o.resolveAuth ?? resolvePiProviderAuth;
  const r = isModelObject(o.model)
    ? {
        model: o.model,
        apiKey: o.apiKey ?? undefined,
        webOAuthProvider: undefined,
      }
    : await fn({ ...o, model: o.model });
  const getApiKey = async () => {
    const wp = r.webOAuthProvider;
    if (wp && wp !== "google" && o.resolveWebOAuthToken) {
      const f = await o.resolveWebOAuthToken(wp);
      if (f?.accessToken) return f.accessToken;
    }
    return r.apiKey;
  };
  return { model: r.model, getApiKey };
}
