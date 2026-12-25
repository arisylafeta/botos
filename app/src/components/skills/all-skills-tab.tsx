import type {
  SkillMarketplaceEntry,
  SkillMarketplacePack,
} from "@openbot/shared/skill-marketplace";
import { scanSkillContent } from "@openbot/shared/skill-scanner";
import { IconChevronRight, IconSearch } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageEmpty } from "@/components/layout/page-shell";
import { InfoTip, InlineNotice } from "@/components/liquid";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ManagePaths } from "@/lib/manage-paths";
import type { MarketplaceResponse } from "@/lib/skills/marketplace";
import type { Skill } from "@/lib/skills/queries";
import { InstalledSkillCard } from "./installed-tab";
import {
  FilterChip,
  MarketplaceSkillCard,
  SEE_ALL_PILL,
  SKILL_GRID,
  SkillPackCard,
} from "./skill-cards";
import { combinedPackScan, type PreviewTarget } from "./skill-preview-dialog";

const INSTALLED_PREVIEW_LIMIT = 6;
const MARKETPLACE_PREVIEW_LIMIT = 6;

/**
 * Interleaved `/connections`-style overview for `/skills`:
 * - Installed preview (capped at 6 cards across 3-col rows + "See all" pill)
 * - Vendor Skill packs (3-col cards with pack summaries)
 * - Official marketplace skills (vendor filter chips + capped at 6 cards + "Browse all" pill)
 */
export function AllSkillsTab({
  mine,
  everyBot,
  personal,
  paths,
  agents,
  hiddenAgents,
  catalogBySlug,
  installedLoading,
  installedFailed,
  installedRetrying,
  onRetryInstalled,
  onEdit,
  onDelete,
  deleting,
  marketplaceData,
  marketplacePending,
  marketplaceError,
  marketplaceFetching,
  onRetryMarketplace,
  installedSet,
  onOpenPreview,
  onSeeAllInstalled,
  onSeeAllMarketplace,
  query,
}: {
  mine: Skill[];
  everyBot: Skill[];
  personal: boolean;
  paths: ManagePaths;
  agents: AgentProfile[];
  hiddenAgents: AgentProfile[];
  catalogBySlug: ReadonlyMap<string, SkillMarketplaceEntry>;
  installedLoading: boolean;
  installedFailed: boolean;
  installedRetrying: boolean;
  onRetryInstalled: () => void;
  onEdit: (skill: Skill) => void;
  onDelete: (skill: Skill) => void;
  deleting: boolean;
  marketplaceData: MarketplaceResponse | undefined;
  marketplacePending: boolean;
  marketplaceError: boolean;
  marketplaceFetching: boolean;
  onRetryMarketplace: () => void;
  installedSet: ReadonlySet<string>;
  onOpenPreview: (target: PreviewTarget) => void;
  onSeeAllInstalled: () => void;
  onSeeAllMarketplace: () => void;
  query: string;
}) {
  const [vendorFilter, setVendorFilter] = useState<string>("all");

  const tokens = useMemo(
    () => query.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [query],
  );
  const searching = tokens.length > 0;

  const installedItems = useMemo(() => {
    const items: Array<{
      skill: Skill;
      kind: "own" | "personal" | "workspace";
    }> = [];
    for (const skill of mine) items.push({ skill, kind: "own" });
    for (const skill of everyBot) {
      items.push({ skill, kind: personal ? "personal" : "workspace" });
    }
    if (!searching) return items;
    return items.filter(({ skill }) => {
      const haystack = [skill.title, skill.slug, skill.summary, ...skill.tools]
        .join(" ")
        .toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [mine, everyBot, personal, searching, tokens]);

  const filteredSkills = useMemo(() => {
    const all = marketplaceData?.skills ?? [];
    return all.filter((skill) => {
      if (vendorFilter !== "all" && skill.category !== vendorFilter) {
        return false;
      }
      if (!searching) return true;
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
  }, [marketplaceData?.skills, vendorFilter, searching, tokens]);

  const filteredPacks = useMemo(() => {
    const allPacks = marketplaceData?.packs ?? [];
    const matchedPackIds = new Set(filteredSkills.map((s) => s.packId));
    return allPacks.filter((pack) => {
      if (vendorFilter !== "all" && pack.category !== vendorFilter) {
        return false;
      }
      if (!searching) return true;
      if (matchedPackIds.has(pack.id)) return true;
      const haystack =
        `${pack.title} ${pack.summary} ${pack.category}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [marketplaceData?.packs, filteredSkills, vendorFilter, searching, tokens]);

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
    const skills = (marketplaceData?.skills ?? []).filter((skill) =>
      pack.skillSlugs.includes(skill.slug),
    );
    onOpenPreview({
      kind: "pack",
      pack,
      skills,
      scan: combinedPackScan(skills),
    });
  };

  const shownInstalled = searching
    ? installedItems
    : installedItems.slice(0, INSTALLED_PREVIEW_LIMIT);
  const shownSkills = searching
    ? filteredSkills
    : filteredSkills.slice(0, MARKETPLACE_PREVIEW_LIMIT);

  const nothingMatched =
    searching &&
    shownInstalled.length === 0 &&
    filteredPacks.length === 0 &&
    shownSkills.length === 0;

  const vendorChips = [
    { value: "all", label: "All" },
    ...(marketplaceData?.categories ?? []).map((cat) => ({
      value: cat,
      label: cat,
    })),
  ];

  return (
    <div className="flex flex-col gap-6" data-slot="all-skills-tab">
      {installedFailed ? (
        <InlineNotice onRetry={onRetryInstalled} retrying={installedRetrying}>
          Couldn't load your installed skills. Try again in a moment.
        </InlineNotice>
      ) : null}

      {nothingMatched ? (
        <PageEmpty icon={IconSearch} title="No matching skills">
          Nothing matches “{query.trim()}”.
        </PageEmpty>
      ) : (
        <>
          {/* Section 1: Installed preview (capped at 6 cards + See all pill) */}
          {installedLoading && !installedFailed ? (
            <section className="flex flex-col gap-2.5">
              <h2 className="px-0.5 font-semibold text-[13px] text-foreground/85 tracking-[-0.006em]">
                Installed
              </h2>
              <LoadingRows label="Loading installed skills" rows={2} />
            </section>
          ) : shownInstalled.length > 0 ? (
            <section className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2 px-0.5">
                <div className="flex items-center gap-1.5">
                  <h2 className="font-semibold text-[13px] text-foreground/85 tracking-[-0.006em]">
                    Installed
                  </h2>
                  <span className="text-[12px] text-muted-foreground tabular-nums">
                    {installedItems.length}
                  </span>
                </div>
                {!searching &&
                installedItems.length > INSTALLED_PREVIEW_LIMIT ? (
                  <button
                    className={SEE_ALL_PILL}
                    onClick={onSeeAllInstalled}
                    type="button"
                  >
                    See all {installedItems.length}
                    <IconChevronRight
                      aria-hidden="true"
                      className="size-3.5"
                      stroke={2}
                    />
                  </button>
                ) : null}
              </div>
              <div className={SKILL_GRID}>
                {shownInstalled.map(({ skill, kind }) => (
                  <InstalledSkillCard
                    agents={agents}
                    catalogEntry={catalogBySlug.get(skill.slug)}
                    deleting={deleting}
                    hiddenAgents={hiddenAgents}
                    key={skill.id}
                    kind={kind}
                    onDelete={onDelete}
                    onEdit={onEdit}
                    paths={paths}
                    skill={skill}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {/* Section 2: Skill packs */}
          {marketplacePending ? (
            <section className="flex flex-col gap-2.5">
              <h2 className="px-0.5 font-semibold text-[13px] text-foreground/85 tracking-[-0.006em]">
                Skill packs
              </h2>
              <LoadingRows label="Loading official skills" rows={2} />
            </section>
          ) : marketplaceError || !marketplaceData ? (
            <InlineNotice
              onRetry={onRetryMarketplace}
              retrying={marketplaceFetching}
            >
              Couldn't load the marketplace.
            </InlineNotice>
          ) : (
            <>
              {filteredPacks.length > 0 ? (
                <section className="flex flex-col gap-2.5">
                  <div className="flex items-center gap-1 px-0.5">
                    <h2 className="font-semibold text-[13px] text-foreground/85 tracking-[-0.006em]">
                      Skill packs
                    </h2>
                    <InfoTip label="About Skill packs">
                      Install a full vendor skill bundle in one step.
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

              {/* Section 3: Skills marketplace preview (vendor chips + capped at 6 + Browse all pill) */}
              <section className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <div className="flex items-center gap-1.5">
                    <h2 className="font-semibold text-[13px] text-foreground/85 tracking-[-0.006em]">
                      Skills marketplace
                    </h2>
                    <span className="text-[12px] text-muted-foreground tabular-nums">
                      {filteredSkills.length}
                    </span>
                  </div>
                  {!searching &&
                  marketplaceData.skills.length > MARKETPLACE_PREVIEW_LIMIT ? (
                    <button
                      className={SEE_ALL_PILL}
                      onClick={onSeeAllMarketplace}
                      type="button"
                    >
                      Browse all {marketplaceData.skills.length}
                      <IconChevronRight
                        aria-hidden="true"
                        className="size-3.5"
                        stroke={2}
                      />
                    </button>
                  ) : null}
                </div>

                {!searching && vendorChips.length > 1 ? (
                  <fieldset
                    aria-label="Filter marketplace by vendor"
                    className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0"
                  >
                    {vendorChips.map((chip) => (
                      <FilterChip
                        active={vendorFilter === chip.value}
                        key={chip.value}
                        onClick={() => setVendorFilter(chip.value)}
                      >
                        {chip.label}
                      </FilterChip>
                    ))}
                  </fieldset>
                ) : null}

                {shownSkills.length > 0 ? (
                  <div className={SKILL_GRID}>
                    {shownSkills.map((skill) => (
                      <MarketplaceSkillCard
                        installed={installedSet.has(skill.slug)}
                        key={skill.slug}
                        onSelect={openSkillPreview}
                        skill={skill}
                      />
                    ))}
                  </div>
                ) : null}
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}
