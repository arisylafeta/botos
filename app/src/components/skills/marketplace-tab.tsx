import type {
  SkillMarketplaceEntry,
  SkillMarketplacePack,
} from "@openbot/shared/skill-marketplace";
import { scanSkillContent } from "@openbot/shared/skill-scanner";
import { useMemo, useState } from "react";
import { LoadingRows } from "@/components/layout/loading-rows";
import { InfoTip, InlineNotice } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import type { MarketplaceResponse } from "@/lib/skills/marketplace";
import { cn } from "@/lib/utils";
import {
  FilterChip,
  MarketplaceSkillCard,
  SKILL_CARD_SURFACE,
  SKILL_GRID,
  SkillPackCard,
} from "./skill-cards";
import { combinedPackScan, type PreviewTarget } from "./skill-preview-dialog";

export function MarketplaceTab({
  data,
  isPending,
  isError,
  isFetching,
  onRetry,
  installedSet,
  onOpenPreview,
  query,
  onClearQuery,
}: {
  data: MarketplaceResponse | undefined;
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  onRetry: () => void;
  installedSet: ReadonlySet<string>;
  onOpenPreview: (target: PreviewTarget) => void;
  query: string;
  onClearQuery?: () => void;
}) {
  const [selectedFilter, setSelectedFilter] = useState<string>("all");

  const filteredSkills = useMemo(() => {
    const all = data?.skills ?? [];
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((skill) => {
      if (
        selectedFilter !== "all" &&
        selectedFilter !== "packs" &&
        skill.category !== selectedFilter
      ) {
        return false;
      }
      if (tokens.length === 0) return true;
      const haystack = [
        skill.slug,
        skill.title,
        skill.summary,
        skill.category,
        skill.author,
        ...(skill.recommendedTools ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [data?.skills, query, selectedFilter]);

  const filteredPacks = useMemo(() => {
    const allPacks = data?.packs ?? [];
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matchedPackIds = new Set(filteredSkills.map((s) => s.packId));
    return allPacks.filter((pack) => {
      if (
        selectedFilter !== "all" &&
        selectedFilter !== "packs" &&
        pack.category !== selectedFilter
      ) {
        return false;
      }
      if (tokens.length === 0) return true;
      if (matchedPackIds.has(pack.id)) return true;
      const haystack =
        `${pack.title} ${pack.summary} ${pack.category}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [data?.packs, filteredSkills, query, selectedFilter]);

  if (isPending) {
    return <LoadingRows label="Loading official skills" rows={4} />;
  }

  if (isError || !data) {
    return (
      <InlineNotice onRetry={onRetry} retrying={isFetching}>
        Couldn't load the marketplace.
      </InlineNotice>
    );
  }

  const filterChips = [
    { value: "all", label: "All" },
    { value: "packs", label: "Packs" },
    ...data.categories.map((category) => ({
      value: category,
      label: category,
    })),
  ];

  const showPacks =
    (selectedFilter === "all" || selectedFilter === "packs") &&
    filteredPacks.length > 0;
  const showSkills = selectedFilter !== "packs";

  const openSkillPreview = (skill: SkillMarketplaceEntry) => {
    onOpenPreview({
      kind: "skill",
      source: "catalog",
      slug: skill.slug,
      title: skill.title,
      summary: skill.summary,
      instructions: skill.instructions,
      githubUrl: skill.githubUrl,
      vendor: skill.vendor,
      scan: scanSkillContent(
        `${skill.title}\n${skill.summary}\n${skill.instructions}`,
      ),
    });
  };

  const openPackPreview = (pack: SkillMarketplacePack) => {
    const skills = data.skills.filter((skill) =>
      pack.skillSlugs.includes(skill.slug),
    );
    onOpenPreview({
      kind: "pack",
      pack,
      skills,
      scan: combinedPackScan(skills),
    });
  };

  return (
    <div className="flex flex-col gap-5" data-slot="skill-marketplace">
      <fieldset
        aria-label="Filter by category"
        className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0"
      >
        {filterChips.map((chip) => (
          <FilterChip
            active={selectedFilter === chip.value}
            key={chip.value}
            onClick={() => setSelectedFilter(chip.value)}
          >
            {chip.label}
          </FilterChip>
        ))}
      </fieldset>

      {/* Skill packs */}
      {showPacks ? (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-1 px-0.5">
            <h2 className="font-semibold text-[13px] text-foreground/85 tracking-[-0.006em]">
              Skill packs
            </h2>
            <InfoTip label="About Skill packs">
              Install a vendor skill bundle in one step.
            </InfoTip>
          </div>
          <div className={SKILL_GRID}>
            {filteredPacks.map((pack) => {
              const installedCount = pack.skillSlugs.filter((slug) =>
                installedSet.has(slug),
              ).length;
              return (
                <SkillPackCard
                  installedCount={installedCount}
                  key={pack.id}
                  onSelect={openPackPreview}
                  pack={pack}
                />
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Official skills 3-column grid */}
      {showSkills ? (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-1.5 px-0.5">
            <h2 className="font-semibold text-[13px] text-foreground/85 tracking-[-0.006em]">
              Official skills
            </h2>
            <span className="text-[12px] text-muted-foreground tabular-nums">
              {filteredSkills.length}
            </span>
            <InfoTip label="About Official skills">
              Official skills adapted from verified repositories.
            </InfoTip>
          </div>
          {filteredSkills.length === 0 ? (
            <div
              className={cn(
                SKILL_CARD_SURFACE,
                "flex flex-col items-center gap-2.5 px-4 py-8 text-center text-muted-foreground text-sm",
              )}
            >
              <p>No skills match that filter.</p>
              <Button
                onClick={() => {
                  onClearQuery?.();
                  setSelectedFilter("all");
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                Clear filter
              </Button>
            </div>
          ) : (
            <div className={SKILL_GRID}>
              {filteredSkills.map((skill) => (
                <MarketplaceSkillCard
                  installed={installedSet.has(skill.slug)}
                  key={skill.slug}
                  onSelect={openSkillPreview}
                  skill={skill}
                />
              ))}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
