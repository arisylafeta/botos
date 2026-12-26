import type { Database } from "../db/client";
import { createArtifactCollectionsStore } from "./collections-store";
import { createArtifactStateStore } from "./state-store";
import type { ArtifactStore } from "./types";
import { createArtifactVersionsStore } from "./versions-store";

export {
  type ArtifactCollectionsStore,
  createArtifactCollectionsStore,
} from "./collections-store";
export {
  type ArtifactStateStore,
  createArtifactStateStore,
} from "./state-store";
export * from "./types";
export * from "./validation";
export {
  type ArtifactVersionsStore,
  createArtifactVersionsStore,
} from "./versions-store";

export function createArtifactStore(database: Database): ArtifactStore {
  return {
    ...createArtifactVersionsStore(database),
    ...createArtifactStateStore(database),
    ...createArtifactCollectionsStore(database),
  };
}
