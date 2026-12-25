import type {
  MediaSettingsResponse,
  ProviderKeyMutationResponse,
  UpdateMediaSettingsRequest,
  VaultKeyProviderId,
} from "@openbot/shared/provider-registry";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { aiConnectionKeys } from "@/lib/ai-connection/queries";
import { ClientError, client } from "@/lib/client";
import { credentialKeys } from "@/lib/credentials/queries";
import { modelKeys } from "@/lib/models/queries";

const CSRF_HEADERS = { "x-botos-chat": "1" } as const;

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

function patchProviderStatusInCache(
  queryClient: QueryClient,
  updated: ProviderKeyMutationResponse["provider"],
) {
  queryClient.setQueryData<MediaSettingsResponse | null>(
    mediaSettingsKeys.current,
    (prev) => {
      if (!prev) return prev;
      const providers = prev.providers.map((item) =>
        item.id === updated.id
          ? {
              ...item,
              connected: updated.connected,
              source: updated.source,
              hasVaultKey: updated.hasVaultKey,
              hasEnvKey: updated.hasEnvKey,
            }
          : item,
      );
      const piProviders = prev.piProviders?.map((item) =>
        item.id === updated.id
          ? {
              ...item,
              connected: updated.connected,
              source: updated.source,
              hasVaultKey: updated.hasVaultKey,
              hasEnvKey: updated.hasEnvKey,
            }
          : item,
      );
      return {
        ...prev,
        providers,
        ...(piProviders ? { piProviders } : {}),
      };
    },
  );
}

function invalidateProviderKeyQueries(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: mediaSettingsKeys.all });
  void queryClient.invalidateQueries({ queryKey: credentialKeys.all });
  void queryClient.invalidateQueries({ queryKey: modelKeys.all });
  void queryClient.invalidateQueries({ queryKey: aiConnectionKeys.all });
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
        void queryClient.invalidateQueries({ queryKey: aiConnectionKeys.all });
      }
    },
  });
}

/** Saves or rotates an API key write-only in the encrypted Vault for any core or Pi provider. */
export function saveProviderKeyMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: {
      provider: VaultKeyProviderId | string;
      apiKey: string;
    }): Promise<ProviderKeyMutationResponse> => {
      const response = await client(
        `/api/providers/keys/${encodeURIComponent(input.provider)}`,
        {
          method: "PUT",
          headers: CSRF_HEADERS,
          body: { apiKey: input.apiKey },
          fallback: "Couldn't save API key.",
        },
      );
      return (await response.json()) as ProviderKeyMutationResponse;
    },
    onSuccess: (data) => {
      patchProviderStatusInCache(queryClient, data.provider);
      invalidateProviderKeyQueries(queryClient);
    },
  });
}

/** Revokes a saved Vault API key for any core or Pi provider (keeping env fallback if set). */
export function deleteProviderKeyMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: {
      provider: VaultKeyProviderId | string;
    }): Promise<ProviderKeyMutationResponse> => {
      const response = await client(
        `/api/providers/keys/${encodeURIComponent(input.provider)}`,
        {
          method: "DELETE",
          headers: CSRF_HEADERS,
          fallback: "Couldn't remove API key.",
        },
      );
      return (await response.json()) as ProviderKeyMutationResponse;
    },
    onSuccess: (data) => {
      patchProviderStatusInCache(queryClient, data.provider);
      invalidateProviderKeyQueries(queryClient);
    },
  });
}
