import type { ArtifactKind } from "./types";

/** Human-readable singular label for an artifact kind. */
export function artifactKindLabel(kind: ArtifactKind): string {
  switch (kind) {
    case "doc":
      return "Doc";
    case "sheet":
      return "Sheet";
    default:
      return "Widget";
  }
}
