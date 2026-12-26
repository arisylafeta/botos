import { getModels, type KnownProvider } from "@mariozechner/pi-ai";
import { botosModel } from "../../config";
import type { PiProviderId } from "../../runtime/provider-auth";
import {
  CAPABILITY_VENDORS,
  chatModelIds,
  modelVendor,
  NEVER_CHAT,
  seconds,
  VENDOR_NOT_FOR_BOTS,
} from "./normalize";
import { signedInThroughProxy } from "./providers";
import type { Capabilities, Entry, ModelSource } from "./types";

const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/**
 * Fallback model list for sign-in credentials whose listing endpoints may refuse queries
 * (Claude plan/OAuth sign-in, xAI via OpenBot desktop sign-in proxy). Replaced by the first
 * successful live listing.
 */
export function signInFallback(
  source: ModelSource,
  environment: Record<string, string | undefined>,
): Entry[] | undefined {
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
 * Offline safety net for the latest Google Gemini chat models that postdate
 * `@mariozechner/pi-ai`'s static catalog when both Google's listing and `models.dev` are offline.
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
 * not exist. Merges `models.dev` entries first, followed by offline safety nets and `pi-ai`.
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

  const staticSafetyNet =
    provider === "google"
      ? GOOGLE_LATEST_FALLBACK_ENTRIES
      : provider === "together"
        ? TOGETHER_FALLBACK_ENTRIES
        : [];
  for (const entry of staticSafetyNet) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push({ ...entry });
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
