/**
 * Backwards-compatible barrel for the model catalogue.
 * Implementation lives in cohesive modules under `server/src/providers/catalogue/`.
 */
export {
  isModelUnavailableMessage,
  onModelRejected,
  reportModelRejected,
} from "./model-rejection";
export {
  createModelCatalogue,
  type ModelCatalogueOptions,
  type ModelCatalogueReader,
} from "./providers/catalogue/cache";
export { piAiFallbackEntries } from "./providers/catalogue/fallbacks";
export {
  canonicalModelId,
  chatModelIds,
  middleModel,
  modelLabel,
  modelVendor,
  orderEfforts,
  parseCapabilities,
  parseListing,
} from "./providers/catalogue/normalize";
export { modelSourceFor, modelsUrl } from "./providers/catalogue/providers";
export { createModelRoutes } from "./providers/catalogue/routes";
export {
  type AvailableModels,
  type Capabilities,
  type Capability,
  type CatalogueModelRef,
  EFFORT_ORDER,
  type ModelCatalogue,
  type ModelExposure,
  type ModelOption,
  type ModelSource,
  PROVIDER_LABELS,
  providerLabelFor,
  REFRESH_MS,
  type RunChoice,
} from "./providers/catalogue/types";
