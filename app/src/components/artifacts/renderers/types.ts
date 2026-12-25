import type { ArtifactSnapshot } from "@/lib/artifacts";

export type ArtifactFormat =
  | "markdown"
  | "html"
  | "sheet"
  | "slides"
  | "docx"
  | "pdf"
  | "source";

export type ArtifactViewMode = "preview" | "source";

export interface ArtifactRendererProps {
  snapshot: ArtifactSnapshot;
  reloadKey?: number;
}
