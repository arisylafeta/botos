import type { PiProviderId } from "../../runtime/provider-auth";
import {
  canonicalModelId,
  effortRank,
  enrichEntry,
  middleModel,
  modelLabel,
  optionForEntry,
  qualifyModelId,
} from "./normalize";
import { sourceForProvider, sourceVendor } from "./providers";
import type {
  Allowlist,
  Capabilities,
  EFFORT_ORDER,
  ModelOption,
  ModelSource,
  RunChoice,
  Snapshot,
} from "./types";

/** Looks up an offered model by exact ID or canonical `provider/bareId` form. */
export function findOfferedModel(
  models: readonly ModelOption[],
  requestedId: string,
  primaryProvider: PiProviderId,
): ModelOption | undefined {
  const exact = models.find((model) => model.id === requestedId);
  if (exact) return exact;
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
 * Projects a raw snapshot into sorted, enriched {@link ModelOption} entries, picks the default
 * model, resolves M1 primary-gateway vs. direct-secondary ID collisions, and applies allowlists.
 */
export function buildOfferedCatalogue(input: {
  snapshot: Snapshot;
  provider: PiProviderId;
  primaryProvider: PiProviderId;
  source: ModelSource;
  vendor: string | undefined;
  defaultModel: string;
  pinned?: boolean;
  qualifyPrimary: boolean;
  capabilities: Capabilities | undefined;
  configuredOption: () => ModelOption;
  allowlist: Allowlist | undefined;
}): { models: ModelOption[]; default: string } {
  const {
    snapshot,
    provider,
    primaryProvider,
    source,
    vendor,
    defaultModel,
    pinned,
    qualifyPrimary,
    capabilities,
    configuredOption,
    allowlist,
  } = input;

  const usable = snapshot.entries
    .map((entry) => enrichEntry(entry, source, vendor, capabilities))
    .filter((entry) => entry.usable)
    .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
  let models = usable.map((entry) =>
    optionForEntry(entry, primaryProvider, vendor, qualifyPrimary),
  );
  const configuredId = qualifyPrimary
    ? qualifyModelId(primaryProvider, defaultModel)
    : defaultModel;
  const listed = models.some((model) => model.id === configuredId);
  const kept = listed && (pinned || source === "gateway");
  const middleRaw = kept ? undefined : middleModel(usable);
  const middle =
    middleRaw && qualifyPrimary
      ? qualifyModelId(primaryProvider, middleRaw)
      : middleRaw;
  let chosen = middle ?? (listed ? configuredId : undefined);
  if (!chosen) {
    const newest = models[0];
    if (newest && source !== "gateway") chosen = newest.id;
    else {
      models = [configuredOption(), ...models];
      chosen = configuredId;
    }
  }

  // M1: Build secondary options first so any ID collision with a primary gateway model is
  // resolved by qualifying the primary gateway model rather than dropping the direct provider.
  const secondaryModels: ModelOption[] = [];
  const secondaryIds = new Set<string>();
  for (const group of snapshot.secondary) {
    const groupSource = sourceForProvider(group.provider);
    const groupVendor = sourceVendor(groupSource);
    const groupUsable = group.entries
      .map((entry) =>
        enrichEntry(entry, groupSource, groupVendor, capabilities),
      )
      .filter((entry) => entry.usable)
      .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
    const seenInProvider = new Set<string>();
    for (const entry of groupUsable) {
      const opt = optionForEntry(entry, group.provider, groupVendor, true);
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

/** Resolves a saved model/effort preference against the offered catalogue. */
export function resolveRunChoice(input: {
  models: readonly ModelOption[];
  defaultId: string;
  primaryProvider: PiProviderId;
  listed: boolean;
  saved: { model?: string | null; effort?: string | null } | null | undefined;
  atLeast?: (typeof EFFORT_ORDER)[number];
}): RunChoice {
  const { models, defaultId, primaryProvider, listed, saved, atLeast } = input;
  const pick = saved?.model
    ? findOfferedModel(models, saved.model, primaryProvider)
    : undefined;
  const model = pick ?? models.find((entry) => entry.id === defaultId);
  const id = model?.id ?? defaultId;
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
