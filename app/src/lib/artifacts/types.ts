export type ArtifactKind = "widget" | "doc" | "sheet";

export type ArtifactVisibility = "private" | "workspace";

export type ArtifactRuntimeError = {
  message: string;
  line?: number | null;
  col?: number | null;
  source?: string | null;
  stack?: string | null;
  at: string;
  count: number;
};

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

export type SignedFrameUrlResponse = {
  url: string;
  nonce: string;
  expiresAt: string;
  version: number;
};

export type PatchArtifactStateResponse = {
  state: Record<string, unknown>;
  revision: number;
  batchId: string | null;
  deduplicated: boolean;
};

export type ListArtifactRecordsOptions = {
  filter?: Record<string, unknown>;
  sort?: string;
  order?: "asc" | "desc";
  limit?: number;
  cursor?: string;
};

export type ListArtifactRecordsResponse = {
  records: ArtifactRecordRow[];
  nextCursor: string | null;
};

export type ArtifactEvent =
  | {
      type: "artifact.connected";
      artifactId: string;
      latestVersion: number;
      revision: number;
      truncated?: boolean;
    }
  | {
      type: "artifact.truncated";
      artifactId: string;
    }
  | {
      type: "artifact.version";
      artifactId: string;
      version: number;
      updatedAt: string;
    }
  | {
      type: "artifact.state";
      artifactId: string;
      revision: number;
      batchId: string | null;
      state: Record<string, unknown>;
      truncated?: boolean;
    }
  | {
      type: "artifact.updated";
      artifactId: string;
      title: string;
      icon: string | null;
      visibility: ArtifactVisibility;
      archivedAt: string | null;
      updatedAt: string;
    }
  | {
      type: "artifact.deleted";
      artifactId: string;
    }
  | {
      type: "artifact.error";
      artifactId: string;
      error: ArtifactRuntimeError;
      errorCount: number;
    }
  | {
      type: "artifact.pinned";
      artifactId: string;
      channelId: string;
      position: number;
    }
  | {
      type: "artifact.unpinned";
      artifactId: string;
      channelId: string;
    }
  | {
      type: "artifact.collection_defined";
      artifactId: string;
      collection: ArtifactCollectionRecord;
    }
  | {
      type: "artifact.record_changed";
      artifactId: string;
      collectionName: string;
      record: ArtifactRecordRow;
    }
  | {
      type: "artifact.record_deleted";
      artifactId: string;
      collectionName: string;
      recordId: string;
    };
