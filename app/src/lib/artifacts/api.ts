import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "@/lib/chat/types";
import { client } from "@/lib/client";
import type {
  ArtifactCollectionRecord,
  ArtifactKind,
  ArtifactRecordRow,
  ArtifactRuntimeError,
  ArtifactSnapshot,
  ArtifactSummary,
  ArtifactVisibility,
  ListArtifactRecordsOptions,
  ListArtifactRecordsResponse,
  PatchArtifactStateResponse,
  SignedFrameUrlResponse,
} from "./types";

const ARTIFACT_CSRF_HEADERS: Record<string, string> = {
  [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
};

function encodeSegment(value: string): string {
  return encodeURIComponent(value);
}

/** SSE event stream URL for live artifact state, version, and DB updates. */
export function artifactEventsUrl(artifactId: string): string {
  return `/api/artifacts/${encodeSegment(artifactId)}/events`;
}

/** List workspace artifacts visible to the caller, optionally filtered by channel pin or kind. */
export async function listArtifacts(
  options: {
    kind?: ArtifactKind;
    channelId?: string;
    includeArchived?: boolean;
    limit?: number;
    signal?: AbortSignal;
  } = {},
): Promise<ArtifactSummary[]> {
  const params = new URLSearchParams();
  if (options.kind) params.set("kind", options.kind);
  if (options.channelId) params.set("channelId", options.channelId);
  if (options.includeArchived) params.set("includeArchived", "true");
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  const query = params.toString();
  const path = query ? `/api/artifacts?${query}` : "/api/artifacts";
  return client<ArtifactSummary[]>(path, "artifacts", {
    method: "GET",
    fallback: "Couldn't load artifacts.",
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

/** Read an artifact snapshot (source, keyed state, collections, and runtime errors). */
export async function getArtifact(
  artifactId: string,
  options: { version?: number; signal?: AbortSignal } = {},
): Promise<ArtifactSnapshot> {
  const query =
    options.version !== undefined ? `?version=${options.version}` : "";
  const path = `/api/artifacts/${encodeSegment(artifactId)}${query}`;
  return client<ArtifactSnapshot>(path, "artifact", {
    method: "GET",
    fallback: "Couldn't load this artifact.",
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

/** Update artifact metadata (title, icon, visibility, archived). Owner-only on the server. */
export async function updateArtifactMetadata(
  artifactId: string,
  input: {
    title?: string;
    icon?: string | null;
    visibility?: ArtifactVisibility;
    archived?: boolean;
  },
): Promise<ArtifactSummary> {
  return client<ArtifactSummary>(
    `/api/artifacts/${encodeSegment(artifactId)}`,
    "artifact",
    {
      method: "PATCH",
      headers: ARTIFACT_CSRF_HEADERS,
      body: input,
      fallback: "Couldn't update this artifact.",
    },
  );
}

/** Mint a short-lived HMAC-signed frame URL and per-mount channel nonce for an HTML widget. */
export async function mintArtifactFrameUrl(
  artifactId: string,
  options: { version?: number; ttlSeconds?: number; signal?: AbortSignal } = {},
): Promise<SignedFrameUrlResponse> {
  const response = await client(
    `/api/artifacts/${encodeSegment(artifactId)}/frame-url`,
    {
      method: "POST",
      headers: ARTIFACT_CSRF_HEADERS,
      body: {
        ...(options.version !== undefined ? { version: options.version } : {}),
        ...(options.ttlSeconds !== undefined
          ? { ttlSeconds: options.ttlSeconds }
          : {}),
      },
      fallback: "Couldn't open this widget.",
      ...(options.signal ? { signal: options.signal } : {}),
    },
  );
  return (await response.json()) as SignedFrameUrlResponse;
}

/** Atomically patch keyed `state_jsonb` with optional idempotency `batchId`. */
export async function patchArtifactState(
  artifactId: string,
  input: { patch: Record<string, unknown>; batchId?: string },
): Promise<PatchArtifactStateResponse> {
  const response = await client(
    `/api/artifacts/${encodeSegment(artifactId)}/state`,
    {
      method: "PATCH",
      headers: ARTIFACT_CSRF_HEADERS,
      body: input,
      fallback: "Couldn't save widget state.",
    },
  );
  return (await response.json()) as PatchArtifactStateResponse;
}

/** Forward a widget runtime or CSP error report to the server (capped & deduplicated server-side). */
export async function reportArtifactError(
  artifactId: string,
  input: {
    message: string;
    line?: number | null;
    col?: number | null;
    source?: string | null;
    stack?: string | null;
  },
): Promise<{ errors: ArtifactRuntimeError[]; count: number }> {
  const response = await client(
    `/api/artifacts/${encodeSegment(artifactId)}/errors`,
    {
      method: "POST",
      headers: ARTIFACT_CSRF_HEADERS,
      body: input,
      fallback: "Couldn't report widget error.",
    },
  );
  return (await response.json()) as {
    errors: ArtifactRuntimeError[];
    count: number;
  };
}

/** Pin an artifact to a channel's Artifact Pane tab strip. */
export async function pinArtifact(
  artifactId: string,
  channelId: string,
  position = 0,
): Promise<{ channelId: string; artifactId: string; position: number }> {
  const response = await client(
    `/api/artifacts/${encodeSegment(artifactId)}/pin`,
    {
      method: "POST",
      headers: ARTIFACT_CSRF_HEADERS,
      body: { channelId, position },
      fallback: "Couldn't pin this artifact.",
    },
  );
  return (await response.json()) as {
    channelId: string;
    artifactId: string;
    position: number;
  };
}

/** Unpin an artifact from a channel's Artifact Pane tab strip. */
export async function unpinArtifact(
  artifactId: string,
  channelId: string,
): Promise<{ channelId: string; artifactId: string; unpinned: boolean }> {
  const response = await client(
    `/api/artifacts/${encodeSegment(artifactId)}/pin/${encodeSegment(channelId)}`,
    {
      method: "DELETE",
      headers: ARTIFACT_CSRF_HEADERS,
      fallback: "Couldn't unpin this artifact.",
    },
  );
  return (await response.json()) as {
    channelId: string;
    artifactId: string;
    unpinned: boolean;
  };
}

/** Create or update a structured collection schema on an artifact. */
export async function defineArtifactCollection(
  artifactId: string,
  input: { name: string; label: string; schema?: Record<string, unknown> },
): Promise<ArtifactCollectionRecord> {
  return client<ArtifactCollectionRecord>(
    `/api/artifacts/${encodeSegment(artifactId)}/collections`,
    "collection",
    {
      method: "POST",
      headers: ARTIFACT_CSRF_HEADERS,
      body: input,
      fallback: "Couldn't define collection.",
    },
  );
}

/** Query records in an artifact collection using the closed JSON containment DSL. */
export async function listArtifactRecords(
  artifactId: string,
  collectionName: string,
  options: ListArtifactRecordsOptions = {},
): Promise<ListArtifactRecordsResponse> {
  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.filter !== undefined) {
    params.set("filter", JSON.stringify(options.filter));
  }
  if (options.sort) params.set("sort", options.sort);
  if (options.order) params.set("order", options.order);
  if (options.cursor) params.set("cursor", options.cursor);
  const query = params.toString();
  const base = `/api/artifacts/${encodeSegment(artifactId)}/collections/${encodeSegment(collectionName)}/records`;
  const path = query ? `${base}?${query}` : base;
  const response = await client(path, {
    method: "GET",
    fallback: "Couldn't load records.",
  });
  return (await response.json()) as ListArtifactRecordsResponse;
}

/** Insert a record into an artifact collection. */
export async function insertArtifactRecord(
  artifactId: string,
  collectionName: string,
  input: { data: Record<string, unknown>; id?: string },
): Promise<ArtifactRecordRow> {
  return client<ArtifactRecordRow>(
    `/api/artifacts/${encodeSegment(artifactId)}/collections/${encodeSegment(collectionName)}/records`,
    "record",
    {
      method: "POST",
      headers: ARTIFACT_CSRF_HEADERS,
      body: input,
      fallback: "Couldn't create record.",
    },
  );
}

/** Update an artifact collection record with mandatory optimistic `baseRevision`. */
export async function updateArtifactRecord(
  artifactId: string,
  collectionName: string,
  recordId: string,
  input: {
    data: Record<string, unknown>;
    baseRevision: number;
    merge?: boolean;
  },
): Promise<ArtifactRecordRow> {
  return client<ArtifactRecordRow>(
    `/api/artifacts/${encodeSegment(artifactId)}/collections/${encodeSegment(collectionName)}/records/${encodeSegment(recordId)}`,
    "record",
    {
      method: "PATCH",
      headers: ARTIFACT_CSRF_HEADERS,
      body: input,
      fallback: "Couldn't update record.",
    },
  );
}

/** Delete a record from an artifact collection. */
export async function deleteArtifactRecord(
  artifactId: string,
  collectionName: string,
  recordId: string,
): Promise<{ deleted: true; id: string }> {
  const response = await client(
    `/api/artifacts/${encodeSegment(artifactId)}/collections/${encodeSegment(collectionName)}/records/${encodeSegment(recordId)}`,
    {
      method: "DELETE",
      headers: ARTIFACT_CSRF_HEADERS,
      fallback: "Couldn't delete record.",
    },
  );
  return (await response.json()) as { deleted: true; id: string };
}
