import type {
  ArtifactRuntimeError,
  ArtifactVisibility,
} from "../db/schema/artifacts";
import type { ArtifactCollectionRecord, ArtifactRecordRow } from "./store";

export const MAX_ARTIFACT_SUBSCRIBERS = 32;

export class ArtifactSubscriberLimitError extends Error {
  constructor(artifactId: string) {
    super(
      `Artifact ${artifactId} reached the maximum of ${MAX_ARTIFACT_SUBSCRIBERS} live subscribers.`,
    );
    this.name = "ArtifactSubscriberLimitError";
  }
}

export type ArtifactEvent =
  | {
      type: "artifact.connected";
      artifactId: string;
      latestVersion: number;
      revision: number;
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

export type ArtifactEventListener = (event: ArtifactEvent) => void;

export type ArtifactEventHub = {
  subscribe: (
    artifactId: string,
    listener: ArtifactEventListener,
  ) => () => void;
  publish: (artifactId: string, event: ArtifactEvent) => void;
  subscriberCount: (artifactId: string) => number;
};

export function createArtifactEventHub(
  maxSubscribers = MAX_ARTIFACT_SUBSCRIBERS,
): ArtifactEventHub {
  const subscribers = new Map<string, Set<ArtifactEventListener>>();

  return {
    subscribe(artifactId, listener) {
      let bucket = subscribers.get(artifactId);
      if (!bucket) {
        bucket = new Set();
        subscribers.set(artifactId, bucket);
      }
      if (bucket.size >= maxSubscribers) {
        throw new ArtifactSubscriberLimitError(artifactId);
      }
      bucket.add(listener);

      return () => {
        const current = subscribers.get(artifactId);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) {
          subscribers.delete(artifactId);
        }
      };
    },

    publish(artifactId, event) {
      const bucket = subscribers.get(artifactId);
      if (!bucket || bucket.size === 0) return;
      for (const listener of [...bucket]) {
        try {
          listener(event);
        } catch {
          // Isolate one failing subscriber from every other subscriber on the artifact.
        }
      }
    },

    subscriberCount(artifactId) {
      return subscribers.get(artifactId)?.size ?? 0;
    },
  };
}
