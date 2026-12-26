import type {
  ArtifactKind,
  ArtifactRuntimeError,
  ArtifactVisibility,
} from "../db/schema/artifacts";

export const MAX_SOURCE_BYTES = 512 * 1024;
export const MAX_STATE_BYTES = 512 * 1024;
export const MAX_RECORD_BYTES = 64 * 1024;
export const MAX_COLLECTIONS_PER_ARTIFACT = 25;
export const MAX_RECORDS_PER_ARTIFACT = 10_000;
export const MAX_ERRORS_PER_ARTIFACT = 20;
export const MAX_ERROR_MESSAGE_CHARS = 2_000;
export const MAX_ERROR_SOURCE_CHARS = 256;
export const MAX_BATCH_IDS = 64;
export const MAX_EDITS_PER_VERSION = 100;
export const MAX_RECORD_LIST_LIMIT = 200;
export const DEFAULT_RECORD_LIST_LIMIT = 50;

export const COLLECTION_SLUG_RE = /^[a-z][a-z0-9_]{0,47}$/;
export const SCALAR_FIELD_RE = /^[a-z][a-z0-9_]{0,47}$/;

export type ArtifactScope = {
  organizationId: string;
  actorUserId: string;
};

export class ArtifactNotFoundError extends Error {
  constructor(message = "Artifact not found.") {
    super(message);
    this.name = "ArtifactNotFoundError";
  }
}

export class ArtifactForbiddenError extends Error {
  constructor(message = "You are not allowed to perform this action.") {
    super(message);
    this.name = "ArtifactForbiddenError";
  }
}

export class ArtifactValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactValidationError";
  }
}

export class ArtifactPayloadTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactPayloadTooLargeError";
  }
}

export class ArtifactLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactLimitError";
  }
}

export class ArtifactConflictError extends Error {
  readonly current: ArtifactRecordRow;
  constructor(message: string, current: ArtifactRecordRow) {
    super(message);
    this.name = "ArtifactConflictError";
    this.current = current;
  }
}

export type ArtifactSummary = {
  id: string;
  organizationId: string;
  ownerUserId: string;
  originChannelId: string | null;
  originBotId: string | null;
  kind: ArtifactKind;
  title: string;
  icon: string | null;
  visibility: ArtifactVisibility;
  latestVersion: number;
  stateRevision: number;
  errorCount: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ArtifactCollectionRecord = {
  id: string;
  artifactId: string;
  name: string;
  label: string;
  schema: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type ArtifactSnapshot = ArtifactSummary & {
  version: number;
  sourceText: string;
  state: Record<string, unknown>;
  errors: ArtifactRuntimeError[];
  collections: ArtifactCollectionRecord[];
};

export type ArtifactRecordRow = {
  id: string;
  artifactId: string;
  collectionName: string;
  data: Record<string, unknown>;
  revision: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ArtifactEditPatch = {
  old: string;
  new: string;
};

export type CreateArtifactInput = {
  kind: ArtifactKind;
  title: string;
  icon?: string | null;
  visibility?: ArtifactVisibility;
  sourceText: string;
  state?: Record<string, unknown>;
  collections?: Array<{
    name: string;
    label: string;
    schema?: Record<string, unknown>;
  }>;
  originChannelId?: string | null;
  originBotId?: string | null;
  pinToChannel?: boolean;
};

export type ListRecordsOptions = {
  filter?: Record<string, unknown>;
  sort?: string;
  order?: "asc" | "desc";
  limit?: number;
  cursor?: string;
};

export type ArtifactStore = {
  listArtifacts: (
    scope: ArtifactScope,
    options?: {
      kind?: ArtifactKind;
      channelId?: string;
      includeArchived?: boolean;
      limit?: number;
    },
  ) => Promise<ArtifactSummary[]>;
  createArtifact: (
    scope: ArtifactScope,
    input: CreateArtifactInput,
  ) => Promise<ArtifactSnapshot>;
  getArtifact: (
    scope: ArtifactScope,
    artifactId: string,
    options?: { version?: number },
  ) => Promise<ArtifactSnapshot | null>;
  getPinnedChannelId?: (
    scope: ArtifactScope,
    artifactId: string,
  ) => Promise<string | null>;
  getVersionSource: (
    scope: ArtifactScope,
    artifactId: string,
    version: number,
  ) => Promise<{
    artifactId: string;
    version: number;
    kind: ArtifactKind;
    title: string;
    sourceText: string;
  } | null>;
  updateArtifactMetadata: (
    scope: ArtifactScope,
    artifactId: string,
    input: {
      title?: string;
      icon?: string | null;
      visibility?: ArtifactVisibility;
      archived?: boolean;
    },
  ) => Promise<ArtifactSummary>;
  createVersion: (
    scope: ArtifactScope,
    artifactId: string,
    input: { sourceText: string } | { edits: ArtifactEditPatch[] },
  ) => Promise<{
    artifactId: string;
    kind: ArtifactKind;
    icon: string | null;
    version: number;
    sourceText: string;
    updatedAt: string;
  }>;
  patchState: (
    scope: ArtifactScope,
    artifactId: string,
    input: { patch: Record<string, unknown>; batchId?: string },
  ) => Promise<{
    state: Record<string, unknown>;
    revision: number;
    batchId: string | null;
    deduplicated: boolean;
  }>;
  appendError: (
    scope: ArtifactScope,
    artifactId: string,
    input: {
      message: string;
      line?: number | null;
      col?: number | null;
      source?: string | null;
      stack?: string | null;
    },
  ) => Promise<{
    error: ArtifactRuntimeError;
    errors: ArtifactRuntimeError[];
    count: number;
  }>;
  getErrors: (
    scope: ArtifactScope,
    artifactId: string,
  ) => Promise<{
    artifactId: string;
    latestVersion: number;
    errors: ArtifactRuntimeError[];
  }>;
  pinArtifact: (
    scope: ArtifactScope,
    artifactId: string,
    channelId: string,
    position?: number,
  ) => Promise<{ channelId: string; artifactId: string; position: number }>;
  unpinArtifact: (
    scope: ArtifactScope,
    artifactId: string,
    channelId: string,
  ) => Promise<{ channelId: string; artifactId: string; unpinned: boolean }>;
  defineCollection: (
    scope: ArtifactScope,
    artifactId: string,
    input: { name: string; label: string; schema?: Record<string, unknown> },
  ) => Promise<ArtifactCollectionRecord>;
  listCollections: (
    scope: ArtifactScope,
    artifactId: string,
  ) => Promise<ArtifactCollectionRecord[]>;
  listRecords: (
    scope: ArtifactScope,
    artifactId: string,
    collectionName: string,
    options?: ListRecordsOptions,
  ) => Promise<{ records: ArtifactRecordRow[]; nextCursor: string | null }>;
  insertRecord: (
    scope: ArtifactScope,
    artifactId: string,
    collectionName: string,
    input: { data: Record<string, unknown>; id?: string },
  ) => Promise<ArtifactRecordRow>;
  updateRecord: (
    scope: ArtifactScope,
    artifactId: string,
    collectionName: string,
    recordId: string,
    input: {
      data: Record<string, unknown>;
      baseRevision: number;
      merge?: boolean;
    },
  ) => Promise<ArtifactRecordRow>;
  deleteRecord: (
    scope: ArtifactScope,
    artifactId: string,
    collectionName: string,
    recordId: string,
  ) => Promise<{ deleted: true; id: string }>;
};
