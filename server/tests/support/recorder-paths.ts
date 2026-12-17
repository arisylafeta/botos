/**
 * The Recorder's addresses on this server (server/src/recorder), as shared/recorder-api.ts named
 * them before upstream moved everything but the connect codes and the trajectory join onto API v2
 * (`/api/v2/organizations/{organizationId}/...`). This server still serves them here, so the
 * integration tests that drive a Recorder against it address them here.
 */
import { recorderPaths as sharedRecorderPaths } from "@openbot/shared/recorder-api";

const id = (value: string) => encodeURIComponent(value);

export const recorderPaths = {
  ...sharedRecorderPaths,
  connections: "/api/recorder/connections",
  connection: (connectionId: string) =>
    `/api/recorder/connections/${id(connectionId)}`,
  currentConnection: "/api/recorder/connections/current",
  me: "/api/recorder/me",
  /** GET, the signed-in person's own recordings, `?cursor=`. */
  recordings: "/api/recorder/recordings",
  learning: "/api/recorder/learning",
  /** POST `RecorderActivity`, with the Recorder's bearer: what this browser's Recorder is doing now. */
  activity: "/api/recorder/activity",
} as const;
