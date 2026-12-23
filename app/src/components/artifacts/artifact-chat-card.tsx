import {
  IconAlertCircle,
  IconLayoutSidebarRightExpand,
} from "@tabler/icons-react";
import { SecondaryGlassButton } from "@/components/liquid";
import type { ArtifactKind } from "@/lib/artifacts";
import { ArtifactIcon } from "./artifact-icon";

export type ArtifactToolPartLike = {
  type: string;
  toolName?: string;
  toolCallId: string;
  state:
    | "input-streaming"
    | "input-available"
    | "output-available"
    | "output-error"
    | "output-denied";
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Unwraps tool output from direct objects, JSON strings, `{ raw }` wrappers, or
 * MCP/Pi `{ content: [{ type: "text", text }] }` envelopes into a plain object.
 */
export function parseArtifactToolOutput(
  value: unknown,
): Record<string, unknown> {
  if (typeof value === "string") {
    return parseJsonObject(value) ?? {};
  }
  const obj = asObject(value);
  if (Object.keys(obj).length === 0) return {};

  if ("ok" in obj || "artifact" in obj || "artifactId" in obj) {
    return obj;
  }

  if (typeof obj.raw === "string") {
    const parsed = parseJsonObject(obj.raw);
    if (parsed) return parsed;
  }

  if (Array.isArray(obj.content)) {
    for (const item of obj.content) {
      const entry = asObject(item);
      if (entry.type === "text" && typeof entry.text === "string") {
        const parsed = parseJsonObject(entry.text);
        if (parsed) return parsed;
      }
    }
  }

  return obj;
}

function artifactToolName(part: {
  type: string;
  toolName?: unknown;
}): "artifact_create" | "artifact_edit" | null {
  if (part.type === "tool-artifact_create") return "artifact_create";
  if (part.type === "tool-artifact_edit") return "artifact_edit";
  if (part.type === "dynamic-tool") {
    if (part.toolName === "artifact_create") return "artifact_create";
    if (part.toolName === "artifact_edit") return "artifact_edit";
  }
  return null;
}

function normalizeKind(value: unknown): ArtifactKind {
  if (value === "doc" || value === "sheet" || value === "widget") {
    return value;
  }
  return "widget";
}

export function artifactKindLabel(kind: ArtifactKind): string {
  if (kind === "doc") return "Doc";
  if (kind === "sheet") return "Sheet";
  return "Widget";
}

export function ArtifactKindIcon({
  kind,
  className = "size-4",
}: {
  kind: ArtifactKind;
  className?: string;
}) {
  return <ArtifactIcon className={className} kind={kind} stroke={1.75} />;
}

/**
 * Extracts a successfully created artifact's summary from a completed `tool-artifact_create` part.
 */
export function createdArtifactFromToolPart(part: {
  type: string;
  toolName?: unknown;
  state?: string;
  output?: unknown;
}): {
  id: string;
  title: string;
  kind: ArtifactKind;
  version: number;
} | null {
  if (artifactToolName(part) !== "artifact_create") return null;
  if (part.state !== "output-available") return null;
  const output = parseArtifactToolOutput(part.output);
  if (output.ok !== true) return null;
  const artifact = asObject(output.artifact);
  const id = asString(artifact.id);
  if (!id) return null;
  const title = asString(artifact.title) || "Untitled artifact";
  const kind = normalizeKind(artifact.kind);
  const version =
    typeof artifact.version === "number" && Number.isInteger(artifact.version)
      ? artifact.version
      : 1;
  return { id, title, kind, version };
}

/**
 * Extracts a successfully edited artifact's ID & new version from a completed `tool-artifact_edit` part.
 */
export function editedArtifactFromToolPart(part: {
  type: string;
  toolName?: unknown;
  state?: string;
  output?: unknown;
}): {
  artifactId: string;
  version: number;
} | null {
  if (artifactToolName(part) !== "artifact_edit") return null;
  if (part.state !== "output-available") return null;
  const output = parseArtifactToolOutput(part.output);
  if (output.ok !== true) return null;
  const artifactId = asString(output.artifactId);
  if (!artifactId) return null;
  const version =
    typeof output.version === "number" && Number.isInteger(output.version)
      ? output.version
      : 1;
  return { artifactId, version };
}

/**
 * Crisp inline chat card for `tool-artifact_create`: displays title, kind (`Widget` / `Doc` / `Sheet`),
 * tabular version badge, and a 1-click "Open in Artifact Pane" button.
 */
export function ArtifactCreateCard({
  part,
  onOpenArtifact,
}: {
  part: ArtifactToolPartLike;
  onOpenArtifact?: (artifactId: string) => void;
}) {
  const input = asObject(part.input);
  const output = parseArtifactToolOutput(part.output);
  const outputArtifact = asObject(output.artifact);

  const running =
    part.state === "input-streaming" || part.state === "input-available";
  const failed =
    part.state === "output-error" ||
    part.state === "output-denied" ||
    (part.state === "output-available" && output.ok === false);

  const artifactId = asString(outputArtifact.id);
  const kind = normalizeKind(outputArtifact.kind ?? input.kind);
  const icon = asString(outputArtifact.icon) || asString(input.icon) || null;
  const title =
    asString(outputArtifact.title) ||
    asString(input.title) ||
    `New ${artifactKindLabel(kind)}`;
  const version =
    typeof outputArtifact.version === "number" ? outputArtifact.version : 1;
  const collectionsCount = Array.isArray(outputArtifact.collections)
    ? outputArtifact.collections.length
    : 0;
  const errorMessage =
    asString(output.error) ||
    asString(part.errorText) ||
    "Couldn't create this artifact.";

  return (
    <div
      className="liquid-card my-2 flex w-full max-w-2xl items-center justify-between gap-3 rounded-card px-3.5 py-3"
      data-artifact-id={artifactId || undefined}
      data-slot="artifact-create-card"
    >
      <div className="flex min-w-0 items-center gap-3">
        <div
          className={`flex size-9 shrink-0 items-center justify-center rounded-full ${
            failed
              ? "bg-destructive/10 text-destructive"
              : "bg-foreground/[0.06] text-foreground"
          }`}
        >
          {failed ? (
            <IconAlertCircle aria-hidden="true" className="size-4" />
          ) : (
            <ArtifactIcon
              className="size-4"
              icon={icon}
              kind={kind}
              stroke={1.75}
            />
          )}
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate font-medium text-foreground text-sm">
              {title}
            </span>
            <span className="inline-flex items-center rounded-full bg-foreground/[0.06] px-2 py-0.5 font-medium text-[11px] text-muted-foreground">
              {artifactKindLabel(kind)}
            </span>
            {!running && !failed ? (
              <span className="inline-flex items-center rounded-full bg-foreground/[0.06] px-2 py-0.5 font-medium text-[11px] text-muted-foreground tabular-nums">
                v{version}
              </span>
            ) : null}
          </div>
          {running ? (
            <p className="tool-line-running mt-0.5 text-muted-foreground text-xs">
              Creating {artifactKindLabel(kind).toLowerCase()}…
            </p>
          ) : failed ? (
            <p className="mt-0.5 text-destructive text-xs" role="alert">
              {errorMessage}
            </p>
          ) : collectionsCount > 0 ? (
            <p className="mt-0.5 text-muted-foreground text-xs tabular-nums">
              {collectionsCount} {collectionsCount === 1 ? "table" : "tables"}{" "}
              ready
            </p>
          ) : null}
        </div>
      </div>

      {!running && !failed && artifactId && onOpenArtifact ? (
        <SecondaryGlassButton
          className="shrink-0"
          onClick={() => onOpenArtifact(artifactId)}
          size="sm"
        >
          <IconLayoutSidebarRightExpand
            aria-hidden="true"
            className="size-3.5"
            stroke={1.75}
          />
          Open in Artifact Pane
        </SecondaryGlassButton>
      ) : null}
    </div>
  );
}

/**
 * Compact inline chip/card for `tool-artifact_edit` showing the new version and a quick open button.
 */
export function ArtifactEditCard({
  part,
  onOpenArtifact,
}: {
  part: ArtifactToolPartLike;
  onOpenArtifact?: (artifactId: string) => void;
}) {
  const input = asObject(part.input);
  const output = parseArtifactToolOutput(part.output);

  const running =
    part.state === "input-streaming" || part.state === "input-available";
  const failed =
    part.state === "output-error" ||
    part.state === "output-denied" ||
    (part.state === "output-available" && output.ok === false);

  const artifactId = asString(output.artifactId) || asString(input.artifactId);
  const kind = normalizeKind(output.kind ?? input.kind);
  const icon = asString(output.icon) || asString(input.icon) || null;
  const version =
    typeof output.version === "number" ? output.version : undefined;
  const editCount = Array.isArray(input.edits) ? input.edits.length : 0;
  const errorMessage =
    asString(output.error) ||
    asString(part.errorText) ||
    "Couldn't update this artifact.";

  return (
    <div
      className="my-1.5 flex flex-col items-start gap-1"
      data-artifact-id={artifactId || undefined}
      data-slot="artifact-edit-card"
    >
      <div
        className={`inline-flex max-w-full flex-wrap items-center gap-2 rounded-full border px-3 py-1 text-xs leading-4 ${
          failed
            ? "border-destructive/40 bg-destructive/5 text-destructive"
            : "border-hairline bg-muted/40 text-muted-foreground"
        }`}
      >
        {failed ? (
          <IconAlertCircle
            aria-hidden="true"
            className="size-3.5 shrink-0"
            stroke={1.75}
          />
        ) : (
          <ArtifactIcon
            className="size-3.5 shrink-0"
            icon={icon}
            kind={kind}
            stroke={1.75}
          />
        )}
        <span
          className={`truncate font-medium ${running ? "tool-line-running" : "text-foreground"}`}
        >
          {running
            ? "Updating artifact…"
            : failed
              ? "Artifact update failed"
              : "Updated artifact"}
        </span>
        {!running && !failed && version !== undefined ? (
          <span className="rounded-full bg-foreground/[0.07] px-1.5 py-0.5 font-medium text-[11px] text-foreground tabular-nums">
            v{version}
          </span>
        ) : null}
        {!running && !failed && editCount > 0 ? (
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {editCount} {editCount === 1 ? "edit" : "edits"}
          </span>
        ) : null}
        {!running && !failed && artifactId && onOpenArtifact ? (
          <button
            className="ml-0.5 inline-flex cursor-pointer items-center gap-1 rounded-full bg-foreground/[0.08] px-2 py-0.5 font-medium text-[11px] text-foreground transition-colors hover:bg-foreground/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring)"
            onClick={() => onOpenArtifact(artifactId)}
            type="button"
          >
            Open
          </button>
        ) : null}
      </div>
      {failed ? (
        <p className="pl-2 text-destructive text-xs" role="alert">
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}
