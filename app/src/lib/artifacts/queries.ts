import { queryOptions } from "@tanstack/react-query";
import { getArtifact, listArtifacts } from "./api";

export const artifactKeys = {
  all: ["artifacts"] as const,
  workspaceList: () => [...artifactKeys.all, "workspace-list"] as const,
  channelPins: (channelId: string) =>
    [...artifactKeys.all, "channel-pins", channelId] as const,
  detail: (artifactId: string, version?: number) =>
    version !== undefined
      ? ([...artifactKeys.all, "detail", artifactId, version] as const)
      : ([...artifactKeys.all, "detail", artifactId] as const),
};

export function workspaceArtifactsQueryOptions(limit = 30) {
  return queryOptions({
    queryKey: [...artifactKeys.workspaceList(), limit] as const,
    queryFn: async ({ signal }) =>
      (await listArtifacts({ limit, signal })) ?? [],
    staleTime: 15_000,
  });
}

export function channelArtifactsQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: artifactKeys.channelPins(channelId),
    queryFn: ({ signal }) => listArtifacts({ channelId, signal }),
    staleTime: 15_000,
  });
}

export function artifactDetailQueryOptions(
  artifactId: string,
  version?: number,
) {
  return queryOptions({
    queryKey: artifactKeys.detail(artifactId, version),
    queryFn: ({ signal }) => getArtifact(artifactId, { version, signal }),
    staleTime: 10_000,
  });
}
