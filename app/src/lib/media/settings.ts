import type {
  MediaSettingsResponse,
  UpdateMediaSettingsRequest,
} from "@openbot/shared/provider-registry";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { ClientError, client } from "@/lib/client";
import { credentialKeys } from "@/lib/credentials/queries";
import { modelKeys } from "@/lib/models/queries";

export const mediaSettingsKeys = {
  all: ["media-settings"] as const,
  current: ["media-settings", "current"] as const,
};

/**
 * Fetches workspace AI provider connection statuses (zero secrets) and default Voice/Image settings.
 * Returns `null` when an older server answers 404 so Settings degrades gracefully.
 */
export function mediaSettingsQueryOptions() {
  return queryOptions({
    queryKey: mediaSettingsKeys.current,
    queryFn: async ({ signal }): Promise<MediaSettingsResponse | null> => {
      try {
        const response = await client("/api/media/settings", {
          signal,
          fallback: "Couldn't load AI & Models settings.",
        });
        return (await response.json()) as MediaSettingsResponse;
      } catch (error) {
        if (error instanceof ClientError && error.status === 404) {
          return null;
        }
        throw error;
      }
    },
  });
}

export function updateMediaSettingsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (
      input: UpdateMediaSettingsRequest,
    ): Promise<MediaSettingsResponse> => {
      const response = await client("/api/media/settings", {
        method: "PATCH",
        body: input,
        fallback: "Couldn't save AI & Models settings.",
      });
      return (await response.json()) as MediaSettingsResponse;
    },
    onSuccess: (updated, variables) => {
      queryClient.setQueryData(mediaSettingsKeys.current, updated);
      if (variables.providerKey) {
        void queryClient.invalidateQueries({ queryKey: credentialKeys.all });
        void queryClient.invalidateQueries({ queryKey: modelKeys.all });
      }
    },
  });
}
