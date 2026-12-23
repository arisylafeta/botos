export const ARTIFACT_ICON_NAMES = [
  "code",
  "layout-dashboard",
  "chart-line",
  "chart-bar",
  "table",
  "checklist",
  "calendar",
  "users",
  "wallet",
  "database",
  "file-text",
  "world",
  "terminal",
  "clock",
  "mail",
  "briefcase",
  "calculator",
  "kanban",
  "map",
  "photo",
  "sparkles",
  "bulb",
  "shopping-cart",
  "settings",
] as const;

export type ArtifactIconName = (typeof ARTIFACT_ICON_NAMES)[number];

export type ArtifactIconKind = "widget" | "doc" | "sheet";

const ARTIFACT_ICON_NAME_SET: ReadonlySet<string> = new Set(
  ARTIFACT_ICON_NAMES,
);

/**
 * Type guard checking whether a value is one of the curated flat artifact icon slugs.
 */
export function isArtifactIconName(value: unknown): value is ArtifactIconName {
  return typeof value === "string" && ARTIFACT_ICON_NAME_SET.has(value);
}

/**
 * Normalizes a candidate icon input into a curated flat icon slug, or `null` for
 * empty strings, legacy emojis, or unknown names.
 */
export function normalizeArtifactIconName(
  value: unknown,
): ArtifactIconName | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized || !ARTIFACT_ICON_NAME_SET.has(normalized)) return null;
  return normalized as ArtifactIconName;
}

/**
 * Resolves an artifact's flat icon slug, falling back cleanly by `kind` when `icon`
 * is absent, an unknown string, or a legacy emoji.
 */
export function resolveArtifactIconName(
  icon: unknown,
  kind: ArtifactIconKind = "widget",
): ArtifactIconName {
  const normalized = normalizeArtifactIconName(icon);
  if (normalized) return normalized;
  if (kind === "doc") return "file-text";
  if (kind === "sheet") return "table";
  return "code";
}
