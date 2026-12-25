/**
 * The models a person may pick for a Bot's run, read from whatever serves this deployment's model,
 * with how hard each one can think.
 *
 * ONE SOURCE, WHATEVER IS IN FRONT. The listing is asked of the endpoint the Bots already call: the
 * provider's own API (OpenAI, Anthropic, Google, xAI), the OpenAI-compatible endpoint in
 * `OPENAI_BASE_URL`, or, for a signed-in plan, the plan's own listing. A gateway or router in front
 * (switchback, OpenRouter, a company proxy) answers `GET /v1/models` with the models it routes, under
 * its own names, so putting one in front later changes what this lists without changing how. The ids
 * it returns are exactly what a run sends upstream.
 *
 * NOTHING HERE IS A TABLE OF MODELS. Which models exist comes from the provider's listing. How hard
 * each can think comes from the provider's own listing where it says (Anthropic, xAI and the ChatGPT
 * plan do), and otherwise from models.dev, the open catalogue opencode and others maintain, read at
 * runtime. Which one is the default comes from the same data: the middle of the provider's current
 * line by price. A model released tomorrow shows up at the next refresh; one with no capability data
 * yet is still listed, on its own default effort. Without models.dev (offline, or turned off) the
 * provider's own data still applies, and the default falls back to the deployment's configured model.
 *
 * REFRESHED IN THE BACKGROUND, NEVER PER MESSAGE. The listing and the capability data are read at
 * boot and then every few hours (`REFRESH_MS`), because providers ship and retire models on a scale of
 * weeks and announce retirements months ahead. A run reads the last good answer from memory. A
 * refresh that fails keeps the last good answer. A provider refusing a model as unknown or
 * unsupported triggers an early refresh (`reportModelRejected`), so a retired model drops out
 * without waiting for the schedule.
 *
 * Never throws: a listing that cannot be read leaves the deployment's own model and nothing to pick.
 */
import { getModels, type KnownProvider } from "@mariozechner/pi-ai";
import {
  getPiKeyProviderEntry,
  PI_KEY_PROVIDER_IDS,
  PI_KEY_PROVIDER_REGISTRY,
} from "@openbot/shared/provider-registry";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { Hono, type MiddlewareHandler } from "hono";
import type { RuntimeModel } from "./agent-builder";
import { type AppVariables, requireAdmin } from "./auth/guards";
import { botosModel } from "./config";
import type { CredentialStatus } from "./credentials";
import { onModelRejected } from "./model-rejection";
import type {
  PiProviderId,
  ResolvedWebOAuthProviderToken,
  ResolveWebOAuthTokenFn,
  WebOAuthRuntimeProviderId,
} from "./runtime/provider-auth";

export {
  isModelUnavailableMessage,
  onModelRejected,
  reportModelRejected,
} from "./model-rejection";

export type ModelOption = {
  id: string;
  label: string;
  /**
   * Canonical provider ID that serves this model (`anthropic`, `google`, `openai`, `openai-codex`,
   * `openrouter`, `github-copilot`, `opencode`, `opencode-go`, `xai`, `ollama`).
   */
  provider?: PiProviderId;
  /**
   * Human-readable provider section label shown in the model switcher (e.g. `"Anthropic"`,
   * `"Google Gemini"`, `"OpenAI"`, `"OpenRouter"`, `"GitHub Copilot"`, `"OpenCode"`, `"xAI"`).
   */
  providerLabel?: string;
  /**
   * Who makes the model, as a brand id (`openai`, `anthropic`, `google`…), so the picker can show
   * its mark. Absent where the name does not say: a gateway's own alias, such as `fast`.
   */
  vendor?: string;
  /**
   * How hard this model can be asked to think, weakest first, in the wire spelling every provider
   * shares (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`). Absent when the model takes
   * no effort, or nothing says which it takes: then none is ever sent and it thinks on its own
   * default.
   */
  efforts?: string[];
  /** The effort the model uses when none is sent, when its provider says. Absent: unknown. */
  defaultEffort?: string;
};

export const PROVIDER_LABELS: Readonly<Record<PiProviderId, string>> = {
  anthropic: "Anthropic",
  google: "Google Gemini",
  openai: "OpenAI",
  "openai-codex": "ChatGPT",
  openrouter: PI_KEY_PROVIDER_REGISTRY.openrouter.displayName,
  "github-copilot": "GitHub Copilot",
  opencode: PI_KEY_PROVIDER_REGISTRY.opencode.displayName,
  "opencode-go": PI_KEY_PROVIDER_REGISTRY["opencode-go"].displayName,
  xai: "xAI",
  groq: PI_KEY_PROVIDER_REGISTRY.groq.displayName,
  deepseek: PI_KEY_PROVIDER_REGISTRY.deepseek.displayName,
  mistral: PI_KEY_PROVIDER_REGISTRY.mistral.displayName,
  fireworks: PI_KEY_PROVIDER_REGISTRY.fireworks.displayName,
  cerebras: PI_KEY_PROVIDER_REGISTRY.cerebras.displayName,
  together: PI_KEY_PROVIDER_REGISTRY.together.displayName,
  minimax: PI_KEY_PROVIDER_REGISTRY.minimax.displayName,
  moonshotai: PI_KEY_PROVIDER_REGISTRY.moonshotai.displayName,
  "kimi-coding": PI_KEY_PROVIDER_REGISTRY["kimi-coding"].displayName,
  zai: PI_KEY_PROVIDER_REGISTRY.zai.displayName,
  huggingface: PI_KEY_PROVIDER_REGISTRY.huggingface.displayName,
  "vercel-ai-gateway":
    PI_KEY_PROVIDER_REGISTRY["vercel-ai-gateway"].displayName,
  "amazon-bedrock": PI_KEY_PROVIDER_REGISTRY["amazon-bedrock"].displayName,
  "azure-openai-responses":
    PI_KEY_PROVIDER_REGISTRY["azure-openai-responses"].displayName,
  xiaomi: PI_KEY_PROVIDER_REGISTRY.xiaomi.displayName,
  ollama: "Ollama",
};

/** Human-readable provider label for a canonical Pi provider ID. */
export function providerLabelFor(provider: PiProviderId): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

const CONNECTED_PROVIDER_ORDER: readonly PiProviderId[] = [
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

function isWebOAuthRuntimeProvider(
  provider: PiProviderId,
): provider is WebOAuthRuntimeProviderId {
  return WEB_OAUTH_RUNTIME_PROVIDERS.has(provider);
}

/**
 * What serves the models, as far as listing and thinking go. `provider` on the catalogue stays the
 * wire provider (`openai` or `anthropic`), because that is the prefix the allowlist and the usage
 * view already share; this says who is actually behind it.
 */
export type ModelSource =
  | "openai"
  | "anthropic"
  | "google"
  | "xai"
  | "gateway"
  | "chatgpt"
  | "claude";

/**
 * Who decides which models people may pick. `all`: everything the credential lists, for one person
 * on their own machine or a team whose admin enforces no allowlist. `allowed`: a team whose admin
 * turned on "Only allowed models" (Admin, Providers), where people pick among those.
 */
export type ModelExposure = "all" | "allowed";

export type ModelCatalogue = {
  provider: RuntimeModel["provider"];
  source: ModelSource;
  exposure: ModelExposure;
  /**
   * What a run uses when nobody picked anything: the operator's model when they named one the
   * credential lists, otherwise the middle of the provider's current line.
   */
  default: string;
  /** Newest first. Always holds the default. */
  models: ModelOption[];
  /**
   * Whether there is anything to pick: false while an enforced allowlist leaves only the default,
   * or when the listing could not be read.
   */
  choosable: boolean;
};

/** What an admin picks the model allowlist from: the whole listing, before the allowlist. */
export type AvailableModels = {
  provider: RuntimeModel["provider"];
  source: ModelSource;
  exposure: ModelExposure;
  default: string;
  /** Newest first. Always holds the default. */
  models: ModelOption[];
  /** False when the listing could not be read, so only the default is known. */
  listed: boolean;
};

/** What one run answers on: the model, and the effort to send, if any. */
export type RunChoice = {
  model: string;
  /**
   * Canonical provider ID when the chosen model runs on a different connected provider than the
   * deployment's default provider.
   */
  provider?: PiProviderId;
  /**
   * The model's name as the composer's model picker shows it ("GPT-6.1 Terra"), read from the same
   * catalogue entry, so the Bot names its model the way the person sees it named. `choose` always
   * says it; absent, the Bot is told no model name.
   */
  label?: string;
  /** Only ever one the model takes. Absent: send none, so the model thinks on its own default. */
  effort?: string;
  /** Whether the model came from a listing that was read, rather than the configured fallback. */
  listed: boolean;
};

/** One model as the listing and the capability data together describe it. */
type Entry = {
  id: string;
  label?: string;
  /** Seconds since the epoch. 0 when nothing says. */
  created: number;
  /** The provider's line or family (`claude-sonnet`, `gpt-terra`), for finding the middle. */
  family?: string;
  /** Dollars per million input tokens, for ordering a line. */
  price?: number;
  efforts?: string[];
  defaultEffort?: string;
  /** True when pi-ai's static fallback says the model reasons, used if models.dev has no data. */
  reasoningFallback?: boolean;
  /** False when the provider or the catalogue says this model cannot chat with tools. */
  chat?: boolean;
  /** True when the provider says it is past its shutdown date. */
  retired?: boolean;
};

type Allowlist = { enabled: boolean; models: readonly string[] };

/** Every effort spelling the providers use, weakest first. Unknown ones sort last, kept as given. */
export const EFFORT_ORDER = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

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
/** What a Claude plan's OAuth token is accepted under, as Claude Code itself sends it. */
const ANTHROPIC_OAUTH_BETA = "oauth-2025-04-20";
const MODELS_DEV = "https://models.dev/api.json";

/**
 * Six hours. Providers ship models weeks apart and publish shutdown dates months ahead (OpenAI's
 * listing carries `shutdown_date`, Anthropic's `retires_at`), and models.dev is edited a few times a
 * day, so a new model shows up the same day without the listing being asked more than four times
 * a day. A model a provider refuses is refreshed early instead (`reportModelRejected`).
 */
export const REFRESH_MS = 6 * 60 * 60_000;
/** A refresh that failed is tried again sooner, while the last good answer keeps serving. */
const RETRY_MS = 5 * 60_000;
/** At most one early refresh a minute, however many runs a retired model fails at once. */
const EARLY_REFRESH_MS = 60_000;

/**
 * How far behind the provider's newest model a line's newest may be and still count as current.
 * A line nobody has updated in four months is an older generation the provider still serves for
 * compatibility (GPT-5.5 next to GPT-6.1), and is never the middle of anything.
 */
const CURRENT_LINE_SECONDS = 120 * 24 * 60 * 60;

/** Models no chat can run on, by any provider or gateway's naming. */
const NEVER_CHAT =
  /(embed|tts|whisper|transcribe|dall-e|image|moderation|realtime|audio|sora|translate|video|lyria|imagen|veo-|(^|[-/])live([-.]|$))/i;

/**
 * Chat models in OpenAI's own listing that a Bot should still not be put on: search and research
 * models that take no tools, ChatGPT's aliases, coding-harness models, the computer-use preview,
 * live voice, and the generations before tools worked well.
 */
const OPENAI_NOT_FOR_BOTS =
  /(search|deep-research|computer-use|chat-latest|codex|instruct|^gpt-live|^gpt-(3\.5|4)(-|$)|^o1(-|$)|^(babbage|davinci))/i;

/** The same, for the other providers a deployment names directly: agents, research and robots. */
const VENDOR_NOT_FOR_BOTS =
  /(deep-research|computer-use|robotics|antigravity|nano-banana|multi-agent|(^|-)aqa$)/i;

/** OpenAI's dated snapshots, which repeat a model already listed under its own name. */
const DATED_SNAPSHOT = /-(\d{4}-\d{2}-\d{2}|\d{4})$/;

/** The chat models in a listing, in the order given. */
export function chatModelIds(
  ids: readonly string[],
  options: { officialOpenAI: boolean },
): string[] {
  return ids.filter((id) => {
    if (NEVER_CHAT.test(id)) return false;
    if (!options.officialOpenAI) return true;
    return (
      /^(gpt-|o\d)/i.test(id) &&
      !OPENAI_NOT_FOR_BOTS.test(id) &&
      !DATED_SNAPSHOT.test(id)
    );
  });
}

/**
 * Who makes a model, read from its name. A gateway's namespaced name (`anthropic/claude-…`) says so
 * outright; a bare name is matched on the families each vendor publishes. A gateway alias that
 * names no family (`fast`, `smart`) has no vendor, and that is the honest answer.
 */
const VENDOR_FAMILIES: readonly [RegExp, string][] = [
  [/^(gpt-|o\d|chatgpt-)/i, "openai"],
  [/^claude/i, "anthropic"],
  [/^(gemini|gemma)/i, "google"],
  [/^grok/i, "xai"],
  [/^(llama|meta-llama)/i, "meta"],
  [/^(mistral|mixtral|codestral|magistral|ministral|devstral)/i, "mistral"],
  [/^deepseek/i, "deepseek"],
  [/^qwen/i, "qwen"],
];

/** Gateways' own spellings of a vendor in a namespaced name, mapped to the brand id. */
const VENDOR_ALIASES: Record<string, string> = {
  "x-ai": "xai",
  "meta-llama": "meta",
  mistralai: "mistral",
  "google-ai": "google",
};

export function modelVendor(id: string): string | undefined {
  const slash = id.indexOf("/");
  if (slash > 0) {
    // OpenRouter marks a moving alias with a tilde: `~openai/gpt-sol-latest` is still OpenAI.
    const prefix = id.slice(0, slash).toLowerCase().replace(/^~/, "");
    return VENDOR_ALIASES[prefix] ?? prefix;
  }
  return VENDOR_FAMILIES.find(([family]) => family.test(id))?.[1];
}

/**
 * What a model is called where a person picks it. OpenAI publishes no display names, so its ids are
 * spelled out (`gpt-5.4-mini` is GPT-5.4 Mini); anything else, including a gateway's own namespaced
 * names, is shown as it is, because that is the name its operator chose.
 */
export function modelLabel(id: string): string {
  const match = /^gpt-([^-]+)((?:-[a-z0-9.]+)*)$/i.exec(id);
  if (!match) return id;
  const rest = (match[2] ?? "")
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return [`GPT-${match[1]}`, ...rest].join(" ");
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

/**
 * Who is behind the endpoint the Bots call. A plan is its own source; otherwise the base URL's host
 * says, and OpenBot's own sign-in proxy (Google or xAI, signed in to on the desktop) is told apart by
 * the model it was set up with, which is the only thing the environment says about it.
 */
export function modelSourceFor(
  model: Pick<RuntimeModel, "provider" | "plan">,
  environment: Record<string, string | undefined>,
): ModelSource {
  if (model.plan)
    return model.plan.provider === "claude" ? "claude" : "chatgpt";
  if (model.provider === "anthropic") return "anthropic";
  if (model.provider === "google") return "google";
  if (model.provider === "xai") return "xai";
  if (model.provider === "openai-codex") return "chatgpt";
  if (
    model.provider === "openrouter" ||
    model.provider === "github-copilot" ||
    model.provider === "opencode" ||
    model.provider === "opencode-go" ||
    model.provider === "ollama" ||
    getPiKeyProviderEntry(model.provider)
  ) {
    return "gateway";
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
function sourceVendor(source: ModelSource): string | undefined {
  switch (source) {
    case "openai":
    case "chatgpt":
      return "openai";
    case "anthropic":
    case "claude":
      return "anthropic";
    case "google":
      return "google";
    case "xai":
      return "xai";
    default:
      return undefined;
  }
}

/** The listing endpoint under the base URL the Bots call, which may or may not end in its version. */
export function modelsUrl(
  provider: RuntimeModel["provider"],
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

/**
 * Where a source's listing is read, and how. xAI is asked for `/language-models`, its own richer
 * listing, which carries each model's efforts, default effort, modalities and price; everything else
 * answers on `/models`. A ChatGPT plan is asked of the harness that holds its credential; a Claude
 * plan's harness has no listing, so Anthropic is asked with the plan's own OAuth token.
 */
function listingRequest(
  model: RuntimeModel,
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
    /*
     * The plan's own OAuth token, the one `claude setup-token` minted and the harness runs on. Not
     * `plan.token`: that is MANAGED_AGENT_TOKEN, which proves the server to its harness, and sent
     * here Anthropic answered 401, nothing was listed, and no Claude plan had a model picker.
     */
    const oauth = environment.CLAUDE_CODE_OAUTH_TOKEN?.trim();
    if (!model.plan || !oauth) return null;
    return {
      url: modelsUrl("anthropic", environment),
      headers: {
        authorization: `Bearer ${oauth}`,
        "anthropic-version": ANTHROPIC_VERSION,
        "anthropic-beta": ANTHROPIC_OAUTH_BETA,
      },
    };
  }
  if (source === "anthropic") {
    /*
     * A Claude sign-in on the built-in runtime, with no harness: the Bots run on the OAuth token,
     * which Anthropic refuses as `x-api-key` (401, nothing listed, no picker). It goes as a bearer
     * under the OAuth beta, exactly as a Claude plan's does. An API key still goes as `x-api-key`.
     */
    const oauth = anthropicOAuthToken(key, environment);
    return {
      url: modelsUrl("anthropic", environment),
      headers: oauth
        ? {
            authorization: `Bearer ${oauth}`,
            "anthropic-version": ANTHROPIC_VERSION,
            "anthropic-beta": ANTHROPIC_OAUTH_BETA,
          }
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
      ? {
          url: GOOGLE_NATIVE_MODELS_API,
          headers: { "x-goog-api-key": key },
        }
      : null;
  }
  if (model.provider === "openrouter") {
    return {
      url: OPENROUTER_MODELS_API,
      headers: key ? { authorization: `Bearer ${key}` } : {},
    };
  }
  if (model.provider === "opencode") {
    return {
      url: OPENCODE_MODELS_API,
      headers: key ? { authorization: `Bearer ${key}` } : {},
    };
  }
  if (model.provider === "opencode-go") {
    return {
      url: OPENCODE_GO_MODELS_API,
      headers: key ? { authorization: `Bearer ${key}` } : {},
    };
  }
  if (model.provider === "xai") {
    return {
      url: `${XAI_API}/v1/language-models`,
      headers: key ? { authorization: `Bearer ${key}` } : {},
    };
  }
  if (model.provider === "github-copilot") {
    return null;
  }
  const primaryPiEntry = getPiKeyProviderEntry(model.provider);
  if (primaryPiEntry) {
    if (!primaryPiEntry.modelsUrl) return null;
    return {
      url: primaryPiEntry.modelsUrl,
      headers: key ? { authorization: `Bearer ${key}` } : {},
    };
  }
  if (model.provider === "ollama") {
    const raw =
      environment.OLLAMA_BASE_URL?.trim() ||
      environment.OLLAMA_HOST?.trim() ||
      environment.OPENAI_BASE_URL?.trim() ||
      DEFAULT_OLLAMA_BASE_URL;
    const trimmed = raw.replace(/\/+$/, "");
    const versioned = /\/v\d+$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
    return {
      url: `${versioned}/models`,
      headers: key ? { authorization: `Bearer ${key}` } : {},
    };
  }
  const url = modelsUrl("openai", environment);
  return {
    url:
      source === "xai" && hostOf(url) === "api.x.ai"
        ? url.replace(/\/models$/, "/language-models")
        : url,
    headers: key ? { authorization: `Bearer ${key}` } : {},
  };
}

/** Anthropic's OAuth access tokens (`claude setup-token`, a Claude sign-in), never API keys. */
const ANTHROPIC_OAUTH_PREFIX = "sk-ant-oat";

/**
 * The Claude OAuth token Anthropic's direct provider runs on, if that is its credential: the resolved
 * key when it is one, otherwise the environment's, which the runtime falls back to the same way when
 * no key is stored (`resolvePiProviderAuth`). Null for an API key.
 */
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

/** OpenBot's own sign-in proxy for Google and xAI, which the Desktop points `OPENAI_BASE_URL` at. */
function signedInThroughProxy(
  environment: Record<string, string | undefined>,
): boolean {
  return /\/api\/model-provider\/v1\/?$/.test(
    environment.OPENAI_BASE_URL?.trim() ?? "",
  );
}

const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/**
 * THE MODELS A SIGN-IN CAN USE WHEN NOTHING WILL LIST THEM. A sign-in whose credential may not be
 * allowed to read the provider's listing still runs on the provider's models, and the person still
 * picks among them. Without these, a listing that could not be read left one model and no picker.
 *
 * A Claude plan: Claude Code's own `/model` picker is a set of built-in rows, not a listing (Opus,
 * Sonnet, Haiku, and Fable billed to usage credits; code.claude.com/docs/en/model-config), and
 * Anthropic documents `/v1/models` with an API key: with a plan's OAuth token it is asked, and may
 * refuse. The three every plan includes are offered, as Anthropic's own listing names and describes
 * them. Fable is left out: it is never a
 * plan's default, and on many plans it draws on usage credits rather than the plan.
 *
 * xAI through OpenBot's sign-in: xAI documents `/v1/language-models` for API keys, not for the
 * Grok sign-in's token. The Desktop's own model for that sign-in, and the model third-party Grok
 * sign-ins default to.
 *
 * Used only while nothing better has been read: the first listing that answers replaces them, and a
 * refresh that fails afterwards keeps that listing. The deployment's own model of the same vendor is
 * always among them, so the model somebody named stays theirs.
 */
function signInFallback(
  source: ModelSource,
  environment: Record<string, string | undefined>,
): Entry[] | undefined {
  /*
   * A Claude sign-in on the built-in runtime, with no harness (no `plan`), is the same credential as
   * a Claude plan and gets the same models when the listing refuses it.
   */
  const claudeSignIn =
    source === "anthropic" &&
    !!(
      environment.CLAUDE_CODE_OAUTH_TOKEN?.trim() ||
      environment.ANTHROPIC_OAUTH_TOKEN?.trim()
    );
  if (source === "claude" || claudeSignIn)
    return [
      {
        id: "claude-haiku-5-5",
        label: "Claude Haiku 5.5",
        created: seconds("2026-10-07T18:00:00Z"),
        family: "claude-haiku",
        price: 0.1,
        efforts: CLAUDE_EFFORTS,
      },
      {
        id: "claude-sonnet-5-5",
        label: "Claude Sonnet 5.5",
        created: seconds("2026-09-28T00:00:00Z"),
        family: "claude-sonnet",
        price: 2,
        efforts: CLAUDE_EFFORTS,
      },
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        created: seconds("2026-09-21T16:24:00Z"),
        family: "claude-opus",
        price: 4,
        efforts: CLAUDE_EFFORTS,
      },
    ];
  if (source === "xai" && signedInThroughProxy(environment)) {
    const entries: Entry[] = [
      {
        id: "grok-4.7",
        label: "Grok 4.7",
        created: seconds("2026-09-21T00:00:00Z"),
        family: "grok",
        price: 2,
        efforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "high",
      },
      {
        id: "grok-4.3",
        label: "Grok 4.3",
        created: seconds("2026-04-17T00:00:00Z"),
        family: "grok",
        price: 1.25,
        efforts: ["none", "low", "medium", "high", "xhigh"],
        defaultEffort: "low",
      },
    ];
    const named = botosModel(environment);
    if (
      named &&
      modelVendor(named) === "xai" &&
      !entries.some((entry) => entry.id === named)
    )
      entries.unshift({ id: named, created: 0, family: "grok" });
    return entries;
  }
  return undefined;
}

/**
 * Whether a listing request would carry OpenBot's own harness token anywhere but the plan's harness.
 * `MANAGED_AGENT_TOKEN` (a plan's `token`) is what the server proves itself to the harness it
 * started with, and no provider, gateway or catalogue is ever sent it, whatever a listing asks for.
 */
function sendsHarnessTokenAway(
  model: RuntimeModel,
  environment: Record<string, string | undefined>,
  asked: { url: string; headers: Record<string, string> },
): boolean {
  const tokens = [model.plan?.token, environment.MANAGED_AGENT_TOKEN]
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

/** Where an effort sits in {@link EFFORT_ORDER}; -1 for none or one nothing says, the weakest. */
function effortRank(effort: string | undefined): number {
  return effort ? (EFFORT_ORDER as readonly string[]).indexOf(effort) : -1;
}

/** Efforts in the order every provider documents them, duplicates and blanks dropped. */
export function orderEfforts(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  for (const value of values)
    if (typeof value === "string" && value.trim())
      seen.add(value.trim().toLowerCase());
  const rank = (effort: string) => {
    const at = (EFFORT_ORDER as readonly string[]).indexOf(effort);
    return at === -1 ? EFFORT_ORDER.length : at;
  };
  return [...seen].sort((a, b) => rank(a) - rank(b));
}

function seconds(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed / 1000 : 0;
  }
  return 0;
}

function pastDate(value: unknown, now: number): boolean {
  if (typeof value !== "string" || !value) return false;
  const at = Date.parse(value);
  return Number.isFinite(at) && at <= now;
}

/** Anthropic's `capabilities.effort`: an object of levels, each `{ supported }`. */
function anthropicEfforts(capabilities: unknown): string[] | undefined {
  if (!capabilities || typeof capabilities !== "object") return undefined;
  const effort = (capabilities as Record<string, unknown>).effort;
  if (!effort || typeof effort !== "object") return undefined;
  const levels = effort as Record<string, unknown>;
  if (levels.supported === false) return [];
  return orderEfforts(
    Object.entries(levels)
      .filter(
        ([name, level]) =>
          name !== "supported" &&
          !!level &&
          typeof level === "object" &&
          (level as { supported?: unknown }).supported === true,
      )
      .map(([name]) => name),
  );
}

/**
 * Reads a listing in any of the shapes the sources answer with: a top-level array (Together AI),
 * `data[]` (OpenAI, Anthropic, any gateway, the ChatGPT plan's harness) or `models[]` (xAI's
 * language models, Google's native list), keeping whatever each says about thinking, price and
 * retirement. Skips anything without an id.
 */
export function parseListing(body: unknown, now: number): Entry[] {
  const record =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const data = Array.isArray(body)
    ? body
    : Array.isArray(record.data)
      ? record.data
      : Array.isArray(record.models)
        ? record.models
        : [];
  const entries: Entry[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const named =
      typeof item.id === "string"
        ? item.id
        : typeof item.name === "string"
          ? item.name
          : "";
    // Google names its models `models/gemini-…` in both its listings and takes the bare name.
    const id = named.replace(/^models\//, "");
    if (!id) continue;
    const label = [item.display_name, item.displayName, item.label].find(
      (value): value is string => typeof value === "string" && !!value,
    );
    const capabilities = item.capabilities as
      | Record<string, unknown>
      | undefined;
    const efforts = Array.isArray(item.efforts)
      ? orderEfforts(item.efforts)
      : Array.isArray(capabilities?.reasoning_effort)
        ? orderEfforts(capabilities.reasoning_effort as unknown[])
        : anthropicEfforts(capabilities);
    const defaultEffort = [
      item.default_effort,
      capabilities?.default_reasoning_effort,
    ].find((value): value is string => typeof value === "string" && !!value);
    const outputs = item.output_modalities;
    const methods = item.supportedGenerationMethods;
    const itemType =
      typeof item.type === "string" ? item.type.trim().toLowerCase() : "";
    const price =
      typeof item.prompt_text_token_price === "number"
        ? // xAI prices in ten-thousandths of a dollar per million tokens.
          item.prompt_text_token_price / 10_000
        : undefined;
    entries.push({
      id,
      ...(label ? { label } : {}),
      created: seconds(item.created ?? item.created_at),
      // Anthropic's own name for a line (`sonnet`), spelt as models.dev spells the family.
      ...(typeof item.line === "string" && item.line
        ? { family: `claude-${item.line}` }
        : {}),
      ...(price !== undefined ? { price } : {}),
      ...(efforts ? { efforts } : {}),
      ...(defaultEffort && efforts?.includes(defaultEffort.toLowerCase())
        ? { defaultEffort: defaultEffort.toLowerCase() }
        : {}),
      ...((Array.isArray(outputs) && !outputs.includes("text")) ||
      (Array.isArray(methods) && !methods.includes("generateContent")) ||
      (itemType && NON_CHAT_MODEL_TYPES.has(itemType))
        ? { chat: false }
        : {}),
      ...(pastDate(item.shutdown_date, now) ||
      pastDate(item.retires_at, now) ||
      item.lifecycle === "retired"
        ? { retired: true }
        : {}),
    });
  }
  return entries;
}

/** What models.dev says about one model: only the fields this file reads. */
export type Capability = {
  name?: string;
  family?: string;
  price?: number;
  efforts?: string[];
  tools?: boolean;
  text?: boolean;
  nonChat?: boolean;
  released?: number;
};

/** models.dev's catalogue, by `vendor/id`, for the four vendors a deployment can name directly. */
export type Capabilities = Map<string, Capability>;

const CAPABILITY_VENDORS = ["openai", "anthropic", "google", "xai"] as const;

const NON_CHAT_MODEL_TYPES = new Set([
  "embedding",
  "image",
  "speech",
  "audio",
  "video",
  "realtime",
  "rerank",
  "moderation",
]);

/** Reads models.dev's `api.json`. Anything malformed is skipped, never thrown. */
export function parseCapabilities(body: unknown): Capabilities {
  const found: Capabilities = new Map();
  if (!body || typeof body !== "object") return found;
  for (const vendor of CAPABILITY_VENDORS) {
    const models = (body as Record<string, { models?: unknown }>)[vendor]
      ?.models;
    if (!models || typeof models !== "object") continue;
    for (const [id, raw] of Object.entries(models as Record<string, unknown>)) {
      if (!raw || typeof raw !== "object") continue;
      const model = raw as Record<string, unknown>;
      const options = Array.isArray(model.reasoning_options)
        ? (model.reasoning_options as Record<string, unknown>[])
        : [];
      const effort = options.find((option) => option?.type === "effort");
      const outputs = (model.modalities as { output?: unknown } | undefined)
        ?.output;
      const cost = model.cost as { input?: unknown } | undefined;
      const nonChat =
        typeof model.type === "string" &&
        NON_CHAT_MODEL_TYPES.has(model.type.toLowerCase());
      found.set(`${vendor}/${id}`, {
        ...(typeof model.name === "string" ? { name: model.name } : {}),
        ...(typeof model.family === "string" ? { family: model.family } : {}),
        ...(typeof cost?.input === "number" ? { price: cost.input } : {}),
        ...(effort && Array.isArray(effort.values)
          ? { efforts: orderEfforts(effort.values) }
          : model.reasoning === false
            ? { efforts: [] }
            : {}),
        ...(typeof model.tool_call === "boolean"
          ? { tools: model.tool_call }
          : {}),
        ...(Array.isArray(outputs) ? { text: outputs.includes("text") } : {}),
        ...(nonChat ? { nonChat: true } : {}),
        ...(typeof model.release_date === "string"
          ? { released: seconds(model.release_date) }
          : {}),
      });
    }
  }
  return found;
}

/**
 * The middle of a provider's current line: the newest model of each line (family) that is still
 * current, ordered by price, and the one in the middle, the lower of the two when there are even.
 * GPT-6.1 Terra between Luna and Sol, Sonnet between Haiku and Opus, Flash between Flash-Lite and
 * Pro. Undefined when nothing carries a family and a price, which is when the caller falls back to
 * the configured model.
 */
export function middleModel(
  entries: readonly Pick<Entry, "id" | "created" | "family" | "price">[],
): string | undefined {
  const heads = new Map<string, (typeof entries)[number]>();
  const alias = (id: string) => /(-latest|preview)/i.test(id);
  for (const entry of entries) {
    if (!entry.family || entry.price === undefined) continue;
    const head = heads.get(entry.family);
    // A dated or numbered model over a moving alias or a preview of the same line.
    const better =
      !head ||
      (alias(head.id) && !alias(entry.id)) ||
      (alias(head.id) === alias(entry.id) &&
        (entry.created > head.created ||
          (entry.created === head.created && entry.id < head.id)));
    if (better) heads.set(entry.family, entry);
  }
  if (heads.size === 0) return undefined;
  const newest = Math.max(...[...heads.values()].map((head) => head.created));
  const current = [...heads.values()]
    .filter((head) => newest - head.created <= CURRENT_LINE_SECONDS)
    .sort(
      (a, b) =>
        (a.price ?? 0) - (b.price ?? 0) ||
        b.created - a.created ||
        a.id.localeCompare(b.id),
    );
  return current[Math.floor((current.length - 1) / 2)]?.id;
}

type SecondaryCredential =
  | {
      kind: "oauth";
      token: string;
      quotaProject?: string;
      baseUrl?: string;
    }
  | {
      kind: "api_key";
      token: string;
    }
  | {
      kind: "local";
      token: string | null;
      baseUrl: string;
    };

type SecondaryListing = {
  provider: PiProviderId;
  entries: Entry[];
};

type Snapshot = {
  entries: Entry[];
  /** Additional connected providers' listings (beyond the active default provider). */
  secondary: SecondaryListing[];
  /** When the listing was read, in ms. */
  at: number;
};

/**
 * Offline safety net for the latest Google Gemini chat models that postdate
 * `@mariozechner/pi-ai`'s static catalog. When `models.dev` is reachable its live
 * entries take precedence; when both Google's `/v1beta/models` listing and
 * `models.dev` are unavailable, these keep the current Gemini lineup choosable.
 */
const GOOGLE_LATEST_FALLBACK_ENTRIES: readonly Entry[] = [
  {
    id: "gemini-helium",
    label: "Gemini Helium",
    created: seconds("2026-12-18"),
    family: "gemini",
    price: 1.5,
    efforts: ["minimal", "low", "medium", "high", "xhigh"],
  },
  {
    id: "gemini-4-neon",
    label: "Gemini 4 Neon",
    created: seconds("2026-11-18"),
    family: "gemini",
    price: 3,
    efforts: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    created: seconds("2026-11-12"),
    family: "gemini",
    price: 1.5,
    efforts: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gemini-4-carbon",
    label: "Gemini 4 Carbon",
    created: seconds("2026-11-10"),
    family: "gemini",
    price: 4,
    efforts: ["low", "medium", "high"],
  },
  {
    id: "gemini-4-argon",
    label: "Gemini 4 Argon",
    created: seconds("2026-10-13"),
    family: "gemini",
    price: 4,
    efforts: ["low", "medium", "high"],
  },
  {
    id: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    created: seconds("2026-09-02"),
    family: "gemini-flash",
    price: 1.5,
    efforts: ["low", "medium", "high"],
  },
  {
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash Lite",
    created: seconds("2026-07-21"),
    family: "gemini-flash-lite",
    price: 0.3,
    efforts: ["minimal", "low", "medium", "high"],
  },
  {
    id: "gemini-3.5-flash",
    label: "Gemini 3.5 Flash",
    created: seconds("2026-05-19"),
    family: "gemini-flash",
    price: 1.5,
    efforts: ["minimal", "low", "medium", "high"],
  },
];

const TOGETHER_FALLBACK_ENTRIES: readonly Entry[] = [
  {
    id: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    label: "Llama 3.3 70B Instruct Turbo",
    created: 0,
  },
  {
    id: "deepseek-ai/DeepSeek-V3",
    label: "DeepSeek V3",
    created: 0,
  },
  {
    id: "deepseek-ai/DeepSeek-R1",
    label: "DeepSeek R1",
    created: 0,
    reasoningFallback: true,
  },
  {
    id: "Qwen/Qwen2.5-72B-Instruct-Turbo",
    label: "Qwen 2.5 72B Instruct Turbo",
    created: 0,
  },
];

function isCapabilityVendor(
  provider: PiProviderId,
): provider is (typeof CAPABILITY_VENDORS)[number] {
  return (CAPABILITY_VENDORS as readonly string[]).includes(provider);
}

/**
 * Built-in chat model fallback for a provider whose live `/models` endpoint is unavailable or does
 * not exist (e.g. Google OAuth 403 `SERVICE_DISABLED`, ChatGPT Codex OAuth, GitHub Copilot, or
 * transient network outage on a secondary provider).
 *
 * Merges live chat-capable entries from `models.dev` (when fetched) first, followed by the offline
 * Google safety net and `@mariozechner/pi-ai`'s static catalog, deduplicated by model ID.
 */
export function piAiFallbackEntries(
  provider: PiProviderId,
  capabilities?: Capabilities,
): Entry[] {
  if (provider === "ollama") return [];

  const seen = new Set<string>();
  const entries: Entry[] = [];
  const allowedId = (id: string): boolean => {
    if (NEVER_CHAT.test(id)) return false;
    if (provider === "openai") {
      return chatModelIds([id], { officialOpenAI: true }).length === 1;
    }
    return !VENDOR_NOT_FOR_BOTS.test(id);
  };

  if (capabilities && isCapabilityVendor(provider)) {
    const prefix = `${provider}/`;
    for (const [key, cap] of capabilities) {
      if (!key.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      if (!id || seen.has(id)) continue;
      if (cap.nonChat === true || cap.tools === false || cap.text === false) {
        continue;
      }
      if (!allowedId(id)) continue;
      seen.add(id);
      entries.push({
        id,
        ...(cap.name ? { label: cap.name } : {}),
        created: cap.released ?? 0,
        ...(cap.family ? { family: cap.family } : {}),
        ...(cap.price !== undefined ? { price: cap.price } : {}),
        ...(cap.efforts ? { efforts: cap.efforts } : {}),
      });
    }
  }

  if (provider === "google") {
    for (const entry of GOOGLE_LATEST_FALLBACK_ENTRIES) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      entries.push({ ...entry });
    }
  }

  if (provider === "together") {
    for (const entry of TOGETHER_FALLBACK_ENTRIES) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      entries.push({ ...entry });
    }
  }

  try {
    const raw = getModels(provider as KnownProvider) ?? [];
    for (const model of raw) {
      if (!model.id || seen.has(model.id)) continue;
      if (Array.isArray(model.input) && !model.input.includes("text")) continue;
      if (!allowedId(model.id)) continue;
      const known =
        capabilities && isCapabilityVendor(provider)
          ? capabilities.get(`${provider}/${model.id}`)
          : undefined;
      if (
        known?.nonChat === true ||
        known?.tools === false ||
        known?.text === false
      ) {
        continue;
      }
      seen.add(model.id);
      entries.push({
        id: model.id,
        ...(model.name ? { label: model.name } : {}),
        created: 0,
        ...(typeof model.cost?.input === "number"
          ? { price: model.cost.input }
          : {}),
        ...(model.reasoning ? { reasoningFallback: true } : {}),
      });
    }
  } catch {
    // Keep any models.dev or static safety-net entries collected above.
  }

  return entries;
}

function sourceForProvider(provider: PiProviderId): ModelSource {
  switch (provider) {
    case "anthropic":
      return "anthropic";
    case "google":
      return "google";
    case "openai":
      return "openai";
    case "openai-codex":
      return "chatgpt";
    case "xai":
      return "xai";
    default:
      return "gateway";
  }
}

function qualifyModelId(provider: PiProviderId, rawId: string): string {
  if (provider === "openrouter") {
    // OpenRouter natively serves models prefixed with `openrouter/` (e.g. `openrouter/auto`,
    // `openrouter/free`). Qualify once unconditionally unless already transport-qualified
    // (`openrouter/<vendor>/<model>` or `openrouter/openrouter/<alias>`).
    if (
      rawId.startsWith("openrouter/") &&
      rawId.slice("openrouter/".length).includes("/")
    ) {
      return rawId;
    }
    return `openrouter/${rawId}`;
  }
  const prefix = `${provider}/`;
  return rawId.startsWith(prefix) ? rawId : `${prefix}${rawId}`;
}

/**
 * Canonical `provider/model` identifier used uniformly across the allowlist gate, usage tracking,
 * and admin UI without double-prepending the default provider.
 */
export function canonicalModelId(
  choice: Pick<RunChoice, "model" | "provider">,
  defaultProvider: PiProviderId,
): string {
  const effectiveProvider = choice.provider ?? defaultProvider;
  return qualifyModelId(effectiveProvider, choice.model);
}

function isNonOfficialOpenAIBaseUrl(
  environment: Record<string, string | undefined>,
): boolean {
  const configured = environment.OPENAI_BASE_URL?.trim();
  if (!configured) return false;
  return hostOf(configured) !== hostOf(OPENAI_API);
}

function secondaryListingRequest(
  provider: PiProviderId,
  credential: SecondaryCredential,
  environment: Record<string, string | undefined>,
): { url: string; headers: Record<string, string> } | null {
  if (provider === "ollama") {
    if (credential.kind !== "local") return null;
    const trimmed = credential.baseUrl.replace(/\/+$/, "");
    const versioned = /\/v\d+$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
    return {
      url: `${versioned}/models`,
      headers: credential.token
        ? { authorization: `Bearer ${credential.token}` }
        : {},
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
        ? {
            authorization: `Bearer ${credential.token}`,
            "anthropic-version": ANTHROPIC_VERSION,
            "anthropic-beta": ANTHROPIC_OAUTH_BETA,
          }
        : {
            "x-api-key": credential.token,
            "anthropic-version": ANTHROPIC_VERSION,
          },
    };
  }
  if (provider === "google") {
    if (credential.kind === "oauth") {
      return {
        url: GOOGLE_NATIVE_MODELS_API,
        headers: {
          authorization: `Bearer ${credential.token}`,
          ...(credential.quotaProject
            ? { "x-goog-user-project": credential.quotaProject }
            : {}),
        },
      };
    }
    return {
      url: GOOGLE_NATIVE_MODELS_API,
      headers: { "x-goog-api-key": credential.token },
    };
  }
  if (provider === "openai") {
    return {
      url: `${OPENAI_API}/v1/models`,
      headers: { authorization: `Bearer ${credential.token}` },
    };
  }
  if (provider === "openrouter") {
    return {
      url: OPENROUTER_MODELS_API,
      headers: { authorization: `Bearer ${credential.token}` },
    };
  }
  if (provider === "opencode") {
    return {
      url: OPENCODE_MODELS_API,
      headers: { authorization: `Bearer ${credential.token}` },
    };
  }
  if (provider === "opencode-go") {
    return {
      url: OPENCODE_GO_MODELS_API,
      headers: { authorization: `Bearer ${credential.token}` },
    };
  }
  if (provider === "xai") {
    return {
      url: `${XAI_API}/v1/language-models`,
      headers: { authorization: `Bearer ${credential.token}` },
    };
  }
  const piEntry = getPiKeyProviderEntry(provider);
  if (piEntry?.modelsUrl) {
    return {
      url: piEntry.modelsUrl,
      headers: { authorization: `Bearer ${credential.token}` },
    };
  }
  // `openai-codex`, `github-copilot`, and native Pi providers without a `/models` endpoint use
  // `@mariozechner/pi-ai`'s built-in catalog directly.
  return null;
}

function envCredentialForProvider(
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
  switch (provider) {
    case "anthropic": {
      const oauth = firstEnv(
        "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_OAUTH_TOKEN",
      );
      if (oauth) return { kind: "oauth", token: oauth };
      const key = firstEnv("ANTHROPIC_API_KEY");
      return key ? { kind: "api_key", token: key } : null;
    }
    case "google": {
      const oauth = firstEnv("GOOGLE_OAUTH_TOKEN", "GEMINI_OAUTH_TOKEN");
      if (oauth) return { kind: "oauth", token: oauth };
      const key = firstEnv("GOOGLE_API_KEY", "GEMINI_API_KEY");
      return key ? { kind: "api_key", token: key } : null;
    }
    case "openai": {
      // B4: When OPENAI_BASE_URL points to a non-OpenAI host (Google, xAI, custom proxy),
      // OPENAI_API_KEY belongs to that custom endpoint — never send it to api.openai.com.
      if (isNonOfficialOpenAIBaseUrl(environment)) return null;
      const key = firstEnv("OPENAI_API_KEY");
      return key ? { kind: "api_key", token: key } : null;
    }
    case "openai-codex": {
      const oauth = firstEnv(
        "OPENAI_CODEX_OAUTH_TOKEN",
        "CHATGPT_OAUTH_TOKEN",
        "OPENAI_OAUTH_TOKEN",
      );
      return oauth ? { kind: "oauth", token: oauth } : null;
    }
    case "github-copilot": {
      const oauth = firstEnv(
        "GITHUB_COPILOT_OAUTH_TOKEN",
        "COPILOT_GITHUB_TOKEN",
      );
      return oauth ? { kind: "oauth", token: oauth } : null;
    }
    case "openrouter": {
      const key = firstEnv("OPENROUTER_API_KEY");
      return key ? { kind: "api_key", token: key } : null;
    }
    case "opencode": {
      const key = firstEnv("OPENCODE_API_KEY");
      return key ? { kind: "api_key", token: key } : null;
    }
    case "opencode-go": {
      const key = firstEnv("OPENCODE_GO_API_KEY");
      return key ? { kind: "api_key", token: key } : null;
    }
    case "xai": {
      const key = firstEnv("XAI_API_KEY");
      return key ? { kind: "api_key", token: key } : null;
    }
    case "ollama": {
      const baseUrl = firstEnv("OLLAMA_BASE_URL", "OLLAMA_HOST");
      if (!baseUrl) return null;
      return {
        kind: "local",
        baseUrl,
        token: firstEnv("OLLAMA_API_KEY"),
      };
    }
    default: {
      const piEntry = getPiKeyProviderEntry(provider);
      if (!piEntry) return null;
      const key = firstEnv(...piEntry.envVars);
      return key ? { kind: "api_key", token: key } : null;
    }
  }
}

const MAX_ERROR_BODY_BYTES = 4_096;
const MAX_ERROR_DETAIL_CHARS = 240;
const MAX_ERROR_REASON_CHARS = 80;

/**
 * Reads a bounded, secret-redacted error summary from a failed `/models` response so logs capture
 * actionable diagnostics (such as Google's `SERVICE_DISABLED` or `ACCESS_TOKEN_SCOPE_INSUFFICIENT`)
 * without ever buffering unbounded bodies or leaking tokens/headers.
 */
async function readListingErrorSummary(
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
      (typeof errObj?.status === "string" && errObj.status.trim()
        ? errObj.status
        : undefined) ??
      (typeof errObj?.type === "string" && errObj.type.trim()
        ? errObj.type
        : undefined) ??
      (typeof errObj?.code === "string" && errObj.code.trim()
        ? errObj.code
        : undefined) ??
      (typeof parsed.error === "string" && parsed.error.trim()
        ? parsed.error
        : undefined);
    const rawDetail =
      (typeof errObj?.message === "string" && errObj.message.trim()
        ? errObj.message
        : undefined) ??
      (typeof parsed.message === "string" && parsed.message.trim()
        ? parsed.message
        : undefined);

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
    // Skip raw HTML error pages; log concise plain-text provider messages safely.
    if (rawText.startsWith("<")) return {};
    const detail = cleanText(rawText, MAX_ERROR_DETAIL_CHARS);
    return detail ? { detail } : {};
  }
}

export function createModelCatalogue(options: {
  model: RuntimeModel;
  /** The deployment's model key, resolved per read so a rotated credential is used next time. */
  apiKey: () => Promise<string | null>;
  /** Optional Google Web OAuth bearer token resolver (auto-refreshes expiring tokens). */
  googleOAuthToken?: () => Promise<{
    accessToken: string;
    quotaProject?: string;
  } | null>;
  /**
   * Optional Web OAuth token resolver across all OAuth-capable providers (`google`, `anthropic`,
   * `openrouter`, `github-copilot`, `openai-codex`). Supersedes `googleOAuthToken` when provided.
   */
  webOAuthToken?: ResolveWebOAuthTokenFn;
  /**
   * Optional Vault credential status list (`credentialStore.list`), used to detect every provider
   * that holds a live Vault API key or OAuth grant.
   */
  listVaultCredentials?: () => Promise<readonly CredentialStatus[]>;
  /**
   * Optional API key resolver for any connected provider (Vault + env). Used to list models for
   * connected providers beyond the single active default provider.
   */
  providerApiKey?: (provider: PiProviderId) => Promise<string | null>;
  /**
   * The models an admin allowed people to pick, read on every call so a change applies at once.
   * Given for a team: while it is enabled people pick among these (the default only until there
   * are any); while it is off they pick from everything the credential lists, as one person on
   * their own machine (no allowlist at all) does.
   */
  allowlist?: () => Allowlist | undefined;
  environment?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  log?: (line: string) => void;
  now?: () => number;
  /** How often the listing and capability data are read again. See {@link REFRESH_MS}. */
  refreshMs?: number;
  timeoutMs?: number;
  /**
   * Where capability data is read: models.dev unless `SUPABOTS_MODEL_CAPABILITIES_URL` says
   * otherwise. `off` (or null here) reads none, which leaves each provider's own data.
   */
  capabilitiesUrl?: string | null;
}) {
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

  type PrimaryListingResult = {
    entries: Entry[];
    fromFallback: boolean;
  };

  async function readListing(): Promise<PrimaryListingResult | null> {
    let usedWebOAuth = false;
    try {
      let asked: { url: string; headers: Record<string, string> } | null = null;
      if (isWebOAuthRuntimeProvider(primaryProvider)) {
        // Prefer connected Web OAuth over fallback API keys for model listing too.
        const oauth = await resolveWebOAuth(primaryProvider);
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
          source === "chatgpt" || source === "claude"
            ? null
            : await options.apiKey();
        asked = listingRequest(options.model, source, environment, primaryKey);
      }
      if (!asked) {
        const hasPrimaryPiKey =
          Boolean(getPiKeyProviderEntry(primaryProvider)) &&
          Boolean(
            primaryKey?.trim() ||
              envCredentialForProvider(primaryProvider, environment),
          );
        if (
          !options.model.plan &&
          (primaryProvider === "openai-codex" ||
            primaryProvider === "github-copilot" ||
            hasPrimaryPiKey)
        ) {
          return { entries: [], fromFallback: true };
        }
        return null;
      }
      if (sendsHarnessTokenAway(options.model, environment, asked)) {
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
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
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
        // Treat 401 as invalid/revoked auth rather than falling back to static models.
        // A 403 means the credential is authenticated but forbidden from listing `/models`
        // (e.g. Google OAuth quota-project/API restriction or scoped token), so connected
        // providers still fall back to models.dev + pi-ai's curated catalog.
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
          // The name only: a fetch error can carry the URL, and an SDK error can carry headers.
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

  type SecondaryListingResult = SecondaryListing & {
    fromFallback?: boolean;
  };

  /**
   * Discovers every connected provider beyond the single active default provider (via Web OAuth,
   * encrypted Vault API keys, or environment variables) and resolves their listings in parallel.
   * Each provider is fault-isolated and falls back cleanly to `models.dev` + `@mariozechner/pi-ai`
   * when its live `/models` call fails or is not available.
   */
  async function readSecondaryListings(): Promise<SecondaryListingResult[]> {
    const vaultCreds = options.listVaultCredentials
      ? await options.listVaultCredentials().catch(() => [])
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
    const secondaryTimeoutMs = Math.min(options.timeoutMs ?? 6_000, 6_000);

    const results = await Promise.all(
      candidates.map(
        async (candidate): Promise<SecondaryListingResult | null> => {
          // 1. Resolve credential (Web OAuth > Vault API key > Env variable)
          let credential: SecondaryCredential | null = null;
          if (isWebOAuthRuntimeProvider(candidate)) {
            const oauth = await resolveWebOAuth(candidate);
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
            options.providerApiKey &&
            !(
              candidate === "openai" &&
              isNonOfficialOpenAIBaseUrl(environment) &&
              !liveVaultProviders.has("openai")
            ) &&
            (!options.listVaultCredentials || liveVaultProviders.has(candidate))
          ) {
            const key = await options
              .providerApiKey(candidate)
              .catch(() => null);
            if (key?.trim()) {
              credential = { kind: "api_key", token: key.trim() };
            }
          }
          if (!credential) {
            credential = envCredentialForProvider(candidate, environment);
          }
          if (!credential) {
            // M5: Provider disconnected or credential revoked — drop any cached entries immediately.
            lastGoodSecondary.delete(candidate);
            return null;
          }

          // 2. Fetch live `/models` when supported; treat 401 as disconnected/revoked, and preserve
          //    last good entries (or fall back to models.dev + pi-ai) on 403 listing restrictions
          //    or transient 5xx/network faults.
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
        item !== null &&
        (item.fromFallback === true || item.entries.length > 0),
    );
  }

  async function readCapabilities(): Promise<void> {
    if (!capabilitiesUrl) return;
    if (capabilities && now() - capabilities.at < refreshMs) return;
    try {
      const response = await request(capabilitiesUrl, {
        redirect: "error",
        signal: AbortSignal.timeout(Math.max(options.timeoutMs ?? 0, 20_000)),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`HTTP ${response.status}`);
      }
      const data = parseCapabilities(await response.json());
      // An answer that names none of the four vendors is a broken mirror, not news.
      if (data.size === 0) throw new Error("empty");
      capabilities = { data, at: now() };
    } catch (error) {
      // The last good copy keeps serving; without one, each provider's own data still applies.
      log(
        JSON.stringify({
          type: "model-capabilities-unreadable",
          reason: error instanceof Error ? error.name : "unknown",
        }),
      );
    }
  }

  /** Read all connected providers and capability data again. Single flight; a failure keeps the last good answer. */
  function refresh(): Promise<void> {
    inFlight ??= (async () => {
      attemptedAt = now();
      const [primaryResult, secondaryRaw] = await Promise.all([
        readListing(),
        readSecondaryListings(),
        readCapabilities(),
      ]);
      // Resolve fallback catalogs after `readCapabilities()` settles so providers whose live
      // `/models` endpoint is unavailable immediately inherit the latest chat models from
      // `models.dev` alongside `@mariozechner/pi-ai` and the offline safety net.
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
        // Nothing listed yet, and this sign-in may never be allowed to: its own models stand in,
        // and the listing is asked again on the schedule.
        primaryListed = true;
        snapshot = { entries: fallback, secondary, at: now() };
        log(JSON.stringify({ type: "model-list-fallback", source }));
      } else if (snapshot) {
        // M5: Keep the last good primary entries WITHOUT advancing `snapshot.at`, so the 5-minute
        // retry (`RETRY_MS`) still fires instead of suppressing retries for 6 hours.
        snapshot = { ...snapshot, secondary };
      } else if (secondary.length > 0) {
        // Primary listing failed, but other connected providers succeeded — keep them choosable
        // while keeping `at: 0` so primary retries on `RETRY_MS`.
        snapshot = { entries: [], secondary, at: 0 };
      }
    })().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  }

  /**
   * Trigger a post-mutation refresh after a provider key or OAuth credential is saved/removed.
   * Chains after any already-running refresh so newly written Vault rows are never missed, and
   * makes the next `read()` / `available()` await completion so the picker updates immediately.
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

  /**
   * The last good listing, read once at the start and otherwise only behind the schedule. A run or a
   * picker opening never waits on a provider, except the very first read after boot or right after
   * a credential change invalidation.
   */
  async function current(): Promise<Snapshot | undefined> {
    if (pendingCredentialRefresh) {
      await pendingCredentialRefresh;
    }
    if (!snapshot) {
      // The first read is under way (the one `start` begins at boot): wait for it rather than
      // answer with nothing, which hid the picker and ran the configured model.
      if (inFlight) await inFlight;
      // Never read, or every read so far failed: ask again, but not on every message.
      else if (attemptedAt === undefined || now() - attemptedAt >= RETRY_MS)
        await refresh();
      return snapshot;
    }
    // Without the timer (a test, or a timer the process never started), stale still refreshes in
    // the background while the stale answer is served.
    if (
      now() - snapshot.at >= refreshMs &&
      !inFlight &&
      (attemptedAt === undefined || now() - attemptedAt >= RETRY_MS)
    )
      void refresh();
    return snapshot;
  }

  /** One entry with what the capability catalogue adds, and whether a Bot can chat on it. */
  function enrichFor(
    entry: Entry,
    entrySource: ModelSource,
    entryVendor: string | undefined,
  ): Entry & { usable: boolean } {
    const bare = entry.id.split("/").at(-1) ?? entry.id;
    const namedVendor = entryVendor ?? modelVendor(entry.id);
    const known = namedVendor
      ? capabilities?.data.get(`${namedVendor}/${bare}`)
      : undefined;
    // A gateway's names are its operator's, shown as they are; a provider named directly is named
    // as the catalogue names it where the provider's own listing does not.
    const label =
      entry.label ??
      (entrySource === "gateway" || /^gpt-/i.test(bare)
        ? modelLabel(entry.id)
        : (known?.name ?? undefined));
    const efforts =
      entry.efforts ??
      known?.efforts ??
      (entry.reasoningFallback ? ["low", "medium", "high"] : undefined);
    const created = entry.created || known?.released || 0;
    const chat =
      entry.chat !== false &&
      known?.nonChat !== true &&
      known?.tools !== false &&
      known?.text !== false;
    const usable =
      !entry.retired &&
      chat &&
      (entrySource === "openai"
        ? chatModelIds([entry.id], { officialOpenAI: true }).length === 1
        : entrySource === "gateway"
          ? chatModelIds([entry.id], { officialOpenAI: false }).length === 1
          : !NEVER_CHAT.test(entry.id) && !VENDOR_NOT_FOR_BOTS.test(entry.id));
    return {
      ...entry,
      ...(label ? { label } : {}),
      created,
      ...((entry.family ?? known?.family)
        ? { family: entry.family ?? known?.family }
        : {}),
      ...((entry.price ?? known?.price) !== undefined
        ? { price: entry.price ?? known?.price }
        : {}),
      ...(efforts && efforts.length > 0 ? { efforts } : { efforts: undefined }),
      usable,
    };
  }

  function optionFor(
    entry: Pick<Entry, "id" | "label" | "efforts" | "defaultEffort">,
    entryProvider: PiProviderId,
    entryVendor: string | undefined,
    qualify: boolean,
  ): ModelOption {
    const madeBy = modelVendor(entry.id) ?? entryVendor;
    // M6: `@mariozechner/pi-ai` 0.73.1 disables `reasoning_effort` for Grok/xAI
    // (`supportsReasoningEffort: false`), so omit efforts on xAI options instead of advertising
    // controls that would be silently ignored at runtime.
    const includeEfforts = entryProvider !== "xai";
    return {
      id: qualify ? qualifyModelId(entryProvider, entry.id) : entry.id,
      label: entry.label ?? modelLabel(entry.id),
      provider: entryProvider,
      providerLabel: providerLabelFor(entryProvider),
      ...(madeBy ? { vendor: madeBy } : {}),
      ...(includeEfforts && entry.efforts && entry.efforts.length > 0
        ? { efforts: entry.efforts }
        : {}),
      ...(includeEfforts &&
      entry.defaultEffort &&
      entry.efforts?.includes(entry.defaultEffort)
        ? { defaultEffort: entry.defaultEffort }
        : {}),
    };
  }

  const qualifyPrimary = primaryProvider === "openrouter";

  /** The configured model, as an option, with whatever the capability data knows about it. */
  function configured(): ModelOption {
    return optionFor(
      enrichFor({ id: defaultModel, created: 0 }, source, vendor),
      primaryProvider,
      vendor,
      qualifyPrimary,
    );
  }

  /**
   * The admin's allowlist when one is enforced ("Only allowed models" on), read per call. Off, a
   * team picks from everything the credential lists, as one person on their own machine does: the
   * default setting is off, and narrowing on it left every new team with the default alone.
   */
  function enforced(): Allowlist | undefined {
    const allowlist = options.allowlist?.();
    return allowlist?.enabled ? allowlist : undefined;
  }

  /**
   * The listing, newest first, and its default. Primary provider models come first, followed by
   * all other connected providers (each tagged with `provider` and `providerLabel` and using
   * provider-qualified IDs). In a team, narrowed to the models an admin allowed unless `everything`,
   * which is what the admin allows them from. The default is the same either way and always offered.
   * Null when nothing was ever read.
   */
  async function offered(
    everything: boolean,
  ): Promise<{ models: ModelOption[]; default: string } | null> {
    const found = await current();
    if (!found) return null;

    const usable = found.entries
      .map((entry) => enrichFor(entry, source, vendor))
      .filter((entry) => entry.usable)
      .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
    let models = usable.map((entry) =>
      optionFor(entry, primaryProvider, vendor, qualifyPrimary),
    );
    const configuredId = qualifyPrimary
      ? qualifyModelId(primaryProvider, defaultModel)
      : defaultModel;
    const listed = models.some((model) => model.id === configuredId);
    /*
     * THE OPERATOR'S MODEL WINS. A model somebody named (`BOT_MODEL`, the Desktop setup screen) is
     * the default while the credential lists it; so is a gateway's, whose list mixes every vendor
     * it routes, where one vendor's middle means nothing. Only a model nobody named, or one the
     * credential does not list (a ChatGPT plan given gpt-5.5), gives way to the middle of the
     * provider's current line.
     */
    const kept = listed && (options.model.pinned || source === "gateway");
    const middleRaw = kept ? undefined : middleModel(usable);
    const middle =
      middleRaw && qualifyPrimary
        ? qualifyModelId(primaryProvider, middleRaw)
        : middleRaw;
    let chosen = middle ?? (listed ? configuredId : undefined);
    if (!chosen) {
      // Nothing says where the middle is and the configured model is not listed. For a plan or a
      // provider named directly, the configured model is the stale one this exists to replace, so
      // the newest listed model stands in; a gateway's operator named theirs on purpose.
      const newest = models[0];
      if (newest && source !== "gateway") chosen = newest.id;
      else {
        models = [configured(), ...models];
        chosen = configuredId;
      }
    }

    // M1: Build secondary provider options first so any ID collision between a primary gateway's
    // vendor-prefixed names (e.g. `openai/gpt-5`) and a directly connected secondary provider is
    // resolved by qualifying the colliding primary gateway model rather than dropping the direct one.
    const secondaryModels: ModelOption[] = [];
    const secondaryIds = new Set<string>();
    for (const group of found.secondary) {
      const groupSource = sourceForProvider(group.provider);
      const groupVendor = sourceVendor(groupSource);
      const groupUsable = group.entries
        .map((entry) => enrichFor(entry, groupSource, groupVendor))
        .filter((entry) => entry.usable)
        .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
      const seenInProvider = new Set<string>();
      for (const entry of groupUsable) {
        const opt = optionFor(entry, group.provider, groupVendor, true);
        if (seenInProvider.has(opt.id)) continue;
        seenInProvider.add(opt.id);
        secondaryIds.add(opt.id);
        secondaryModels.push(opt);
      }
    }

    if (secondaryIds.size > 0) {
      models = models.map((model) => {
        if (!secondaryIds.has(model.id)) return model;
        const qualified = qualifyModelId(primaryProvider, model.id);
        if (model.id === chosen) chosen = qualified;
        return { ...model, id: qualified };
      });
    }
    models.push(...secondaryModels);

    /*
     * A team picks among what an admin allowed, and the default. A model the provider no longer
     * lists drops out of what is offered on its own, whatever the allowed list still says, and a
     * pick saved on it runs on the default.
     */
    const allowlist = everything ? undefined : enforced();
    if (allowlist) {
      const allowed = new Set(allowlist.models);
      const keptDefault = chosen;
      models = models.filter((model) => {
        if (model.id === keptDefault) return true;
        const canonical = canonicalModelId(
          { model: model.id, provider: model.provider },
          primaryProvider,
        );
        return (
          allowed.has(canonical) ||
          allowed.has(model.id) ||
          allowed.has(`${provider}/${model.id}`)
        );
      });
    }
    return { models, default: chosen };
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

  /**
   * Every model the listing offers, whatever an admin allowed, for an admin to allow them from. Only the deployment's own model when the listing cannot be read.
   */
  async function available(): Promise<AvailableModels> {
    // A team, enforced or not: the admin's Providers page shows the allowlist's controls on it.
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

  function findOfferedModel(
    models: readonly ModelOption[],
    requestedId: string,
  ): ModelOption | undefined {
    const exact = models.find((model) => model.id === requestedId);
    if (exact) return exact;
    // Also match canonical `<provider>/<bareId>` (e.g. `anthropic/claude-sonnet-5-5` against
    // primary `claude-sonnet-5-5`, or `openrouter/openrouter/auto` against `openrouter/auto`).
    return models.find((model) => {
      const canonical = canonicalModelId(
        { model: model.id, provider: model.provider },
        primaryProvider,
      );
      return (
        canonical === requestedId ||
        (model.provider === "openrouter" &&
          qualifyModelId("openrouter", requestedId) === model.id)
      );
    });
  }

  /**
   * What a run answers on, given what the person saved: their model when it is still offered,
   * otherwise the default, and their effort only when that model takes it. Never a model the
   * catalogue does not offer, never an effort the model does not take.
   */
  async function choose(
    saved: { model?: string | null; effort?: string | null } | null | undefined,
    /**
     * The effort to use when the person picked none: sent only when the model takes it and thinks
     * less than that on its own default. A routine runs at `high`, because nobody is watching it
     * and models stop early more often at `low` and `medium`.
     */
    atLeast?: (typeof EFFORT_ORDER)[number],
  ): Promise<RunChoice> {
    const catalogue = await read();
    const listed = snapshot !== undefined;
    const pick = saved?.model
      ? findOfferedModel(catalogue.models, saved.model)
      : undefined;
    const model =
      pick ?? catalogue.models.find((entry) => entry.id === catalogue.default);
    const id = model?.id ?? catalogue.default;
    const effort =
      saved?.effort && model?.efforts?.includes(saved.effort)
        ? saved.effort
        : atLeast &&
            model?.efforts?.includes(atLeast) &&
            effortRank(model.defaultEffort) < effortRank(atLeast)
          ? atLeast
          : undefined;
    const crossProvider =
      model?.provider && model.provider !== primaryProvider
        ? model.provider
        : undefined;
    return {
      model: id,
      ...(crossProvider ? { provider: crossProvider } : {}),
      label: model?.label ?? modelLabel(id),
      ...(effort ? { effort } : {}),
      listed,
    };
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
    /** Read the listing and capability data again now. Resolves once both have been tried. */
    refresh,
    /** Force a fresh post-credential-change refresh that the next `read()` / `available()` awaits. */
    invalidate,
    /** Whether a run may use this model: only ever one this catalogue would offer. */
    async allows(id: string): Promise<boolean> {
      const catalogue = await read();
      return Boolean(findOfferedModel(catalogue.models, id));
    },
    /** The efforts one offered model takes, or none. */
    async effortsFor(id: string): Promise<string[]> {
      const catalogue = await read();
      return findOfferedModel(catalogue.models, id)?.efforts ?? [];
    },
    /**
     * Read at once, then every `refreshMs`, in the background. The timer never holds the process
     * open. Returns a stop for tests and shutdown.
     */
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

/**
 * `GET /api/models`: what the composer's model picker offers. Signed in, like every other read of
 * this deployment's configuration. Never fails: the catalogue already falls back to the default.
 * `GET /api/models/available`: the whole listing for an admin choosing the model allowlist.
 */
export function createModelRoutes(
  catalogue: ModelCatalogueReader,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  routes.get("/", async (context) => context.json(await catalogue.read()));
  // The whole listing, for the admin's model allowlist; `/` is already narrowed to it.
  routes.get("/available", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    return context.json(await catalogue.available());
  });
  return routes;
}
