import type {
  SkillMarketplaceEntry,
  SkillMarketplacePack,
} from "@openbot/shared/skill-marketplace";
import { scanSkillContent } from "@openbot/shared/skill-scanner";
import {
  IconBrandGithub,
  IconCheck,
  IconChevronRight,
  IconSearch,
} from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { AppIcon } from "@/components/connections/app-icon";
import { LoadingRows } from "@/components/layout/loading-rows";
import { SURFACE_CARD_CLASSES } from "@/components/layout/page-parts";
import { PageEmpty } from "@/components/layout/page-shell";
import { InfoTip, InlineNotice, SearchField } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ManagePaths } from "@/lib/manage-paths";
import type { MarketplaceResponse } from "@/lib/skills/marketplace";
import type { Skill } from "@/lib/skills/queries";
import { cn } from "@/lib/utils";
import { InstalledSkillCard } from "./installed-tab";
import { combinedPackScan, type PreviewTarget } from "./skill-preview-dialog";

const GRID = "grid grid-cols-1 gap-2.5 @min-[34rem]:grid-cols-2";

const CARD = cn(
  SURFACE_CARD_CLASSES.default,
  "flex min-h-[64px] min-w-0 items-center gap-3 px-3.5 py-2.5 transition-[border-color,background-color] duration-fast ease-out hover:border-border/80",
);

const CARD_BUTTON = "h-7 shrink-0 rounded-full px-3 text-[12px] max-sm:h-8";

const SEE_ALL_PILL =
  "liquid-focus inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-foreground px-3 font-medium text-[12px] text-background shadow-xs transition-[opacity,transform] duration-fast ease-out hover:opacity-90 active:scale-[0.97] motion-reduce:active:scale-100";

const INSTALLED_PREVIEW_LIMIT = 4;
const MARKETPLACE_PREVIEW_LIMIT = 6;

/**
 * Interleaved `/connections`-style overview for `/skills`:
 * - Unified search + quick GitHub import entry
 * - Your installed skills (capped at 4 cards + crisp "See all" pill)
 * - Visual Skill packs (2x2 logo packs)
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
  onImportGitHub,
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
  onImportGitHub: () => void;
}) {
  const [query, setQuery] = useState("");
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
      const haystack =
        `${skill.title} ${skill.slug} ${skill.summary}`.toLowerCase();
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
      {/* Unified search + quick GitHub import button */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
        <SearchField
          aria-label="Search installed and marketplace skills"
          className="sm:flex-1"
          onValueChange={setQuery}
          placeholder="Search your skills and the marketplace…"
          value={query}
        />
        <Button
          className="shrink-0 rounded-full max-sm:w-full"
          onClick={onImportGitHub}
          size="sm"
          type="button"
          variant="outline"
        >
          <IconBrandGithub
            aria-hidden="true"
            className="size-4"
            stroke={1.75}
          />
          Import from GitHub
        </Button>
      </div>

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
          {/* Section 1: Installed preview (capped at 4 cards + See all pill) */}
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
              <div className={GRID}>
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

          {/* Section 2: Logo Skill packs (2x2 visual bundle cards) */}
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
              Couldn't load the Skill Marketplace. Try again in a moment.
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
                  <div className={GRID}>
                    {filteredPacks.map((pack) => {
                      const installedCount = pack.skillSlugs.filter((slug) =>
                        installedSet.has(slug),
                      ).length;
                      const allInstalled =
                        pack.skillSlugs.length > 0 &&
                        installedCount === pack.skillSlugs.length;
                      return (
                        <div
                          className={CARD}
                          data-pack-card={pack.id}
                          key={pack.id}
                        >
                          <AppIcon
                            appKey={pack.vendor}
                            name={pack.category}
                            size="md"
                          />
                          <div className="min-w-0 flex-1">
                            <h3 className="truncate font-semibold text-[13px] text-foreground leading-[18px] tracking-[-0.01em]">
                              {pack.title}
                            </h3>
                            <p className="mt-0.5 flex items-center gap-1.5 truncate text-[11.5px] text-muted-foreground leading-[15px] tabular-nums">
                              {allInstalled ? (
                                <span
                                  aria-hidden="true"
                                  className="size-1.5 shrink-0 rounded-full bg-success"
                                />
                              ) : null}
                              <span>
                                {pack.skillSlugs.length} skills
                                {installedCount > 0
                                  ? `, ${installedCount} installed`
                                  : ""}
                              </span>
                            </p>
                          </div>
                          <Button
                            className={CARD_BUTTON}
                            onClick={() => openPackPreview(pack)}
                            size="sm"
                            type="button"
                            variant={allInstalled ? "outline" : "secondary"}
                          >
                            {allInstalled ? "Manage" : "Install"}
                          </Button>
                        </div>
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
                    {vendorChips.map((chip) => {
                      const active = vendorFilter === chip.value;
                      return (
                        <button
                          aria-pressed={active}
                          className={cn(
                            "liquid-focus inline-flex h-7 cursor-pointer items-center rounded-full border px-3 font-medium text-xs transition-[background-color,color,border-color,transform] duration-fast ease-out active:scale-[0.97] motion-reduce:active:scale-100",
                            active
                              ? "border-transparent bg-foreground text-background shadow-xs"
                              : "border-border/50 bg-foreground/[0.04] text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground",
                          )}
                          key={chip.value}
                          onClick={() => setVendorFilter(chip.value)}
                          type="button"
                        >
                          {chip.label}
                        </button>
                      );
                    })}
                  </fieldset>
                ) : null}

                {shownSkills.length > 0 ? (
                  <div className={GRID}>
                    {shownSkills.map((skill) => {
                      const installed = installedSet.has(skill.slug);
                      return (
                        <div
                          className={CARD}
                          data-skill-row={skill.slug}
                          key={skill.slug}
                        >
                          <AppIcon
                            appKey={skill.vendor}
                            name={skill.author}
                            size="sm"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate font-medium text-[13px] text-foreground leading-[18px] tracking-[-0.005em]">
                                {skill.title}
                              </span>
                              {installed ? (
                                <span
                                  className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-success/15 text-success"
                                  title="Installed"
                                >
                                  <IconCheck
                                    aria-hidden="true"
                                    className="size-2.5"
                                    stroke={2.5}
                                  />
                                  <span className="sr-only">Installed</span>
                                </span>
                              ) : null}
                            </div>
                            <p className="truncate text-[11.5px] text-muted-foreground leading-[15px]">
                              {skill.summary}
                            </p>
                          </div>
                          <Button
                            className={CARD_BUTTON}
                            onClick={() => openSkillPreview(skill)}
                            size="sm"
                            type="button"
                            variant={installed ? "outline" : "secondary"}
                          >
                            {installed ? "Reinstall" : "Install"}
                          </Button>
                        </div>
                      );
                    })}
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
