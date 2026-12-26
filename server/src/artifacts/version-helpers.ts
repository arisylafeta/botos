import { normalizeArtifactIconName } from "@openbot/shared/artifact-icons";
import type { Database } from "../db/client";
import { workspaceArtifacts } from "../db/schema";
import {
  ArtifactLimitError,
  ArtifactNotFoundError,
  type ArtifactScope,
  ArtifactValidationError,
  type CreateArtifactInput,
  MAX_COLLECTIONS_PER_ARTIFACT,
  MAX_SOURCE_BYTES,
  MAX_STATE_BYTES,
} from "./types";
import {
  artifactAccessWhere,
  assertByteCap,
  mergeStateSafe,
  toPlainJsonObject,
  validateKind,
  validatePlainJsonObject,
  validateSlug,
  validateTitle,
  validateVisibility,
} from "./validation";

export function parseArtifactIcon(
  icon: unknown,
  allowNullMessage: string,
): string | null {
  if (icon === undefined || icon === null) return null;
  if (typeof icon === "string") return normalizeArtifactIconName(icon);
  throw new ArtifactValidationError(allowNullMessage);
}

export async function lockArtifactForUpdate(
  tx: Pick<Database, "select">,
  scope: ArtifactScope,
  artifactId: string,
) {
  const [artifact] = await tx
    .select()
    .from(workspaceArtifacts)
    .where(artifactAccessWhere(scope, artifactId))
    .for("update")
    .limit(1);
  if (!artifact) {
    throw new ArtifactNotFoundError();
  }
  return artifact;
}

export function prepareCreateArtifactInput(input: CreateArtifactInput) {
  const kind = validateKind(input.kind);
  const title = validateTitle(input.title);
  const visibility =
    input.visibility === undefined
      ? "private"
      : validateVisibility(input.visibility);
  const icon = parseArtifactIcon(input.icon, "Icon must be a string.");

  if (typeof input.sourceText !== "string") {
    throw new ArtifactValidationError("sourceText must be a string.");
  }
  assertByteCap(input.sourceText, MAX_SOURCE_BYTES, "Artifact source");

  const initialState =
    input.state !== undefined
      ? toPlainJsonObject(mergeStateSafe({}, input.state, "state"))
      : {};
  assertByteCap(
    JSON.stringify(initialState),
    MAX_STATE_BYTES,
    "Artifact state",
  );

  const collectionsInput = input.collections ?? [];
  if (collectionsInput.length > MAX_COLLECTIONS_PER_ARTIFACT) {
    throw new ArtifactLimitError(
      `An artifact can have at most ${MAX_COLLECTIONS_PER_ARTIFACT} collections.`,
    );
  }

  const seenNames = new Set<string>();
  const preparedCollections = collectionsInput.map((col) => {
    const name = validateSlug(col.name, "Collection name");
    if (seenNames.has(name)) {
      throw new ArtifactValidationError(`Duplicate collection name "${name}".`);
    }
    seenNames.add(name);
    if (
      typeof col.label !== "string" ||
      !col.label.trim() ||
      col.label.trim().length > 120
    ) {
      throw new ArtifactValidationError(
        `Collection "${name}" label must be 1..120 characters.`,
      );
    }
    const schema =
      col.schema !== undefined
        ? toPlainJsonObject(
            validatePlainJsonObject(col.schema, `collections.${name}.schema`),
          )
        : {};
    return { name, label: col.label.trim(), schema };
  });

  return {
    kind,
    title,
    visibility,
    icon,
    initialState,
    preparedCollections,
  };
}
