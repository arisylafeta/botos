import type {
  SkillMarketplaceEntry,
  SkillMarketplacePack,
} from "@openbot/shared/skill-marketplace";
import { scanSkillContent } from "@openbot/shared/skill-scanner";
import { IconCheck } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { AppIcon } from "@/components/connections/app-icon";
import { LoadingRows } from "@/components/layout/loading-rows";
import { SURFACE_CARD_CLASSES } from "@/components/layout/page-parts";
import { InfoTip, InlineNotice, SearchField } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import type { MarketplaceResponse } from "@/lib/skills/marketplace";
import { cn } from "@/lib/utils";
import { combinedPackScan, type PreviewTarget } from "./skill-preview-dialog";

const GRID = "grid grid-cols-1 gap-2.5 @min-[34rem]:grid-cols-2";

const CARD = cn(
  SURFACE_CARD_CLASSES.default,
  "flex min-h-[64px] min-w-0 items-center gap-3 px-3.5 py-2.5 transition-[border-color,background-color] duration-fast ease-out hover:border-border/80",
);

const CARD_BUTTON = "h-7 shrink-0 rounded-full px-3 text-[12px] max-sm:h-8";

export function MarketplaceTab({
  data,
  isPending,
  isError,
  isFetching,
  onRetry,
  installedSet,
  onOpenPreview,
}: {
  data: MarketplaceResponse | undefined;
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  onRetry: () => void;
  installedSet: ReadonlySet<string>;
  onOpenPreview: (target: PreviewTarget) => void;
}) {
  const [query, setQuery] = useState("");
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
        Couldn't load the Skill Marketplace. Try again in a moment.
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
      {/* Compact single-row toolbar: search + vendor chips */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
        <SearchField
          aria-label="Search marketplace skills"
          className="lg:flex-1"
          onValueChange={setQuery}
          placeholder="Search official skills or packs…"
          value={query}
        />
        <fieldset
          aria-label="Filter by category"
          className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0"
        >
          {filterChips.map((chip) => {
            const active = selectedFilter === chip.value;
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
                onClick={() => setSelectedFilter(chip.value)}
                type="button"
              >
                {chip.label}
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* Compact 2x2 Skill packs */}
      {showPacks ? (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-1 px-0.5">
            <h2 className="font-semibold text-[13px] text-foreground/85 tracking-[-0.006em]">
              Skill packs
            </h2>
            <InfoTip label="About Skill packs">
              Curated bundles of official skills you can install in one step.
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
                <div className={CARD} data-pack-card={pack.id} key={pack.id}>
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

      {/* Compact 2-column Official skills grid matching /connections */}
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
                SURFACE_CARD_CLASSES.default,
                "flex flex-col items-center gap-2.5 px-4 py-8 text-center text-muted-foreground text-sm",
              )}
            >
              <p>No skills match that filter.</p>
              <Button
                onClick={() => {
                  setQuery("");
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
            <div className={GRID}>
              {filteredSkills.map((skill) => {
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
          )}
        </section>
      ) : null}
    </div>
  );
}
