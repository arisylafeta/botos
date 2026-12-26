import type { PiProviderId } from "../../runtime/provider-auth";
import {
  type Capabilities,
  EFFORT_ORDER,
  type Entry,
  type ModelOption,
  type ModelSource,
  providerLabelFor,
  type RunChoice,
} from "./types";

const CURRENT_LINE_SECONDS = 120 * 24 * 60 * 60;

/** Models no chat can run on, by any provider or gateway's naming. */
export const NEVER_CHAT =
  /(embed|tts|whisper|transcribe|dall-e|image|moderation|realtime|audio|sora|translate|video|lyria|imagen|veo-|(^|[-/])live([-.]|$))/i;

const OPENAI_NOT_FOR_BOTS =
  /(search|deep-research|computer-use|chat-latest|codex|instruct|^gpt-live|^gpt-(3\.5|4)(-|$)|^o1(-|$)|^(babbage|davinci))/i;

export const VENDOR_NOT_FOR_BOTS =
  /(deep-research|computer-use|robotics|antigravity|nano-banana|multi-agent|(^|-)aqa$)/i;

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

const VENDOR_ALIASES: Record<string, string> = {
  "x-ai": "xai",
  "meta-llama": "meta",
  mistralai: "mistral",
  "google-ai": "google",
};

/** Who makes a model, read from its namespaced prefix or bare family name. */
export function modelVendor(id: string): string | undefined {
  const slash = id.indexOf("/");
  if (slash > 0) {
    // OpenRouter marks a moving alias with a tilde: `~openai/gpt-sol-latest` is still OpenAI.
    const prefix = id.slice(0, slash).toLowerCase().replace(/^~/, "");
    return VENDOR_ALIASES[prefix] ?? prefix;
  }
  return VENDOR_FAMILIES.find(([family]) => family.test(id))?.[1];
}

/** Display label for a model ID. OpenAI ids are spelled out; gateway/other names stay as given. */
export function modelLabel(id: string): string {
  const match = /^gpt-([^-]+)((?:-[a-z0-9.]+)*)$/i.exec(id);
  if (!match) return id;
  const rest = (match[2] ?? "")
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return [`GPT-${match[1]}`, ...rest].join(" ");
}

/** Where an effort sits in {@link EFFORT_ORDER}; -1 for none or unknown. */
export function effortRank(effort: string | undefined): number {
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

export function seconds(value: unknown): number {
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

export const CAPABILITY_VENDORS = [
  "openai",
  "anthropic",
  "google",
  "xai",
] as const;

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

function firstString(...values: unknown[]): string | undefined {
  return values.find(
    (value): value is string => typeof value === "string" && !!value,
  );
}

/**
 * Reads a listing in any provider shape: top-level array (Together AI), `data[]` (OpenAI,
 * Anthropic, gateways, ChatGPT harness), or `models[]` (xAI, Google native).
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
    const named = firstString(item.id, item.name) ?? "";
    // Google names its models `models/gemini-…` in both its listings and takes the bare name.
    const id = named.replace(/^models\//, "");
    if (!id) continue;
    const label = firstString(item.display_name, item.displayName, item.label);
    const capabilities = item.capabilities as
      | Record<string, unknown>
      | undefined;
    const efforts = Array.isArray(item.efforts)
      ? orderEfforts(item.efforts)
      : Array.isArray(capabilities?.reasoning_effort)
        ? orderEfforts(capabilities.reasoning_effort as unknown[])
        : anthropicEfforts(capabilities);
    const defaultEffort = firstString(
      item.default_effort,
      capabilities?.default_reasoning_effort,
    )?.toLowerCase();
    const outputs = item.output_modalities;
    const methods = item.supportedGenerationMethods;
    const itemType =
      typeof item.type === "string" ? item.type.trim().toLowerCase() : "";
    const price =
      typeof item.prompt_text_token_price === "number"
        ? item.prompt_text_token_price / 10_000
        : undefined;
    const nonChat =
      (Array.isArray(outputs) && !outputs.includes("text")) ||
      (Array.isArray(methods) && !methods.includes("generateContent")) ||
      Boolean(itemType && NON_CHAT_MODEL_TYPES.has(itemType));
    const retired =
      pastDate(item.shutdown_date, now) ||
      pastDate(item.retires_at, now) ||
      item.lifecycle === "retired";
    entries.push({
      id,
      ...(label ? { label } : {}),
      created: seconds(item.created ?? item.created_at),
      ...(typeof item.line === "string" && item.line
        ? { family: `claude-${item.line}` }
        : {}),
      ...(price !== undefined ? { price } : {}),
      ...(efforts ? { efforts } : {}),
      ...(defaultEffort && efforts?.includes(defaultEffort)
        ? { defaultEffort }
        : {}),
      ...(nonChat ? { chat: false } : {}),
      ...(retired ? { retired: true } : {}),
    });
  }
  return entries;
}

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
 * The middle of a provider's current line: newest model of each current family ordered by price,
 * choosing the lower of two when even. Undefined when nothing carries both family and price.
 */
export function middleModel(
  entries: readonly Pick<Entry, "id" | "created" | "family" | "price">[],
): string | undefined {
  const heads = new Map<string, (typeof entries)[number]>();
  const alias = (id: string) => /(-latest|preview)/i.test(id);
  for (const entry of entries) {
    if (!entry.family || entry.price === undefined) continue;
    const head = heads.get(entry.family);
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

export function qualifyModelId(provider: PiProviderId, rawId: string): string {
  if (provider === "openrouter") {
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

/** Canonical `provider/model` identifier used across allowlist, usage tracking, and admin UI. */
export function canonicalModelId(
  choice: Pick<RunChoice, "model" | "provider">,
  defaultProvider: PiProviderId,
): string {
  return qualifyModelId(choice.provider ?? defaultProvider, choice.model);
}

/** Enriches a listing entry with models.dev capability metadata and determines Bot usability. */
export function enrichEntry(
  entry: Entry,
  entrySource: ModelSource,
  entryVendor: string | undefined,
  capabilities: Capabilities | undefined,
): Entry & { usable: boolean } {
  const bare = entry.id.split("/").at(-1) ?? entry.id;
  const namedVendor = entryVendor ?? modelVendor(entry.id);
  const known = namedVendor
    ? capabilities?.get(`${namedVendor}/${bare}`)
    : undefined;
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
  const family = entry.family ?? known?.family;
  const price = entry.price ?? known?.price;
  return {
    ...entry,
    ...(label ? { label } : {}),
    created,
    ...(family ? { family } : {}),
    ...(price !== undefined ? { price } : {}),
    ...(efforts && efforts.length > 0 ? { efforts } : { efforts: undefined }),
    usable,
  };
}

/** Converts an enriched entry into the picker-facing {@link ModelOption}. */
export function optionForEntry(
  entry: Pick<Entry, "id" | "label" | "efforts" | "defaultEffort">,
  entryProvider: PiProviderId,
  entryVendor: string | undefined,
  qualify: boolean,
): ModelOption {
  const madeBy = modelVendor(entry.id) ?? entryVendor;
  // M6: `@mariozechner/pi-ai` disables `reasoning_effort` for Grok/xAI; omit efforts on xAI.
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
