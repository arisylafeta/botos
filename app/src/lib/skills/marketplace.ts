import type {
  SkillMarketplaceCategory,
  SkillMarketplaceEntry,
  SkillMarketplacePack,
} from "@openbot/shared/skill-marketplace";
import type { SkillScanReport } from "@openbot/shared/skill-scanner";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { client } from "@/lib/client";
import { pluginKeys } from "@/lib/plugins/queries";

export type MarketplaceResponse = {
  skills: SkillMarketplaceEntry[];
  packs: SkillMarketplacePack[];
  categories: SkillMarketplaceCategory[];
  installedSlugs: string[];
};

export type GitHubSkillPreview = {
  title: string;
  slug: string;
  summary: string;
  instructions: string;
  githubUrl: string;
  scan: SkillScanReport;
};

export type InstallMarketplaceSkillInput = {
  slug: string;
  title: string;
  summary?: string;
  instructions: string;
  botIds?: string[];
  acknowledgeWarnings?: boolean;
  overwrite?: boolean;
};

export type InstallMarketplaceSkillResult = {
  ok: true;
  slug: string;
  origin: "marketplace" | "yours";
  scan: SkillScanReport;
  grantedBotIds: string[];
  skippedBotIds: string[];
};

export const marketplaceKeys = {
  all: ["plugins", "skills", "marketplace"] as const,
};

export function skillMarketplaceQueryOptions() {
  return queryOptions({
    queryKey: marketplaceKeys.all,
    queryFn: async ({ signal }): Promise<MarketplaceResponse> => {
      const response = await client("/api/skills/marketplace", {
        signal,
        fallback: "Couldn't load the Skill Marketplace.",
      });
      return (await response.json()) as MarketplaceResponse;
    },
  });
}

export function fetchGitHubSkillMutationOptions() {
  return mutationOptions({
    mutationFn: async (url: string): Promise<GitHubSkillPreview> => {
      const response = await client("/api/skills/marketplace/fetch-github", {
        method: "POST",
        body: { url },
        fallback: "Couldn't fetch that GitHub SKILL.md file.",
      });
      return (await response.json()) as GitHubSkillPreview;
    },
  });
}

export function installMarketplaceSkillMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (
      input: InstallMarketplaceSkillInput,
    ): Promise<InstallMarketplaceSkillResult> => {
      const response = await client("/api/skills/marketplace/install", {
        method: "POST",
        body: input,
        fallback: "Couldn't install this skill.",
      });
      return (await response.json()) as InstallMarketplaceSkillResult;
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: pluginKeys.all }),
  });
}
