import type { SkillMarketplaceEntry } from "@openbot/shared/skill-marketplace";
import {
  IconBook,
  IconChevronRight,
  IconDots,
  IconPlus,
  IconSearch,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AppIcon } from "@/components/connections/app-icon";
import { LoadingRows } from "@/components/layout/loading-rows";
import { SURFACE_CARD_CLASSES } from "@/components/layout/page-parts";
import { PageEmpty } from "@/components/layout/page-shell";
import { InlineNotice, PrimaryButton, SearchField } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { grantRoster } from "@/lib/agents/grant-roster";
import { grantSummary } from "@/lib/agents/grant-summary";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ManagePaths } from "@/lib/manage-paths";
import type { Skill } from "@/lib/skills/queries";
import { cn } from "@/lib/utils";

type InstalledScope = "all" | "yours" | "workspace";

const GRID = "grid grid-cols-1 gap-2.5 @min-[34rem]:grid-cols-2";

const CARD_BASE = cn(
  SURFACE_CARD_CLASSES.default,
  "flex min-h-[64px] min-w-0 items-center gap-3 px-3.5 py-2.5 transition-[border-color,background-color] duration-fast ease-out",
);

function SkillMark({ catalogEntry }: { catalogEntry?: SkillMarketplaceEntry }) {
  if (catalogEntry) {
    return (
      <AppIcon
        appKey={catalogEntry.vendor}
        name={catalogEntry.author}
        size="sm"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-foreground/[0.06] text-foreground/75"
    >
      <IconBook className="size-4" stroke={1.75} />
    </span>
  );
}

export function InstalledTab({
  mine,
  everyBot,
  personal,
  paths,
  agents,
  hiddenAgents,
  catalogBySlug,
  loading,
  loadFailed,
  retrying,
  onRetry,
  onEdit,
  onDelete,
  deleting,
  onBrowseMarketplace,
  onCreateSkill,
}: {
  mine: Skill[];
  everyBot: Skill[];
  personal: boolean;
  paths: ManagePaths;
  agents: AgentProfile[];
  hiddenAgents: AgentProfile[];
  catalogBySlug: ReadonlyMap<string, SkillMarketplaceEntry>;
  loading: boolean;
  loadFailed: boolean;
  retrying: boolean;
  onRetry: () => void;
  onEdit: (skill: Skill) => void;
  onDelete: (skill: Skill) => void;
  deleting: boolean;
  onBrowseMarketplace: () => void;
  onCreateSkill: () => void;
}) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<InstalledScope>("all");

  const totalCount = mine.length + everyBot.length;
  const hasBothScopes = !personal && mine.length > 0 && everyBot.length > 0;
  const showScopeChips = hasBothScopes || scope !== "all";
  const showToolbar = totalCount > 4 || showScopeChips || query !== "";

  const visible = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const items: Array<{
      skill: Skill;
      kind: "own" | "personal" | "workspace";
    }> = [];
    if (scope !== "workspace") {
      for (const skill of mine) items.push({ skill, kind: "own" });
    }
    if (scope !== "yours") {
      for (const skill of everyBot) {
        items.push({ skill, kind: personal ? "personal" : "workspace" });
      }
    }
    if (tokens.length === 0) return items;
    return items.filter(({ skill }) => {
      const haystack =
        `${skill.title} ${skill.slug} ${skill.summary}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [mine, everyBot, personal, query, scope]);

  if (loadFailed) {
    return (
      <InlineNotice onRetry={onRetry} retrying={retrying}>
        Couldn't load your installed skills. Try again in a moment.
      </InlineNotice>
    );
  }

  if (loading) {
    return <LoadingRows label="Loading installed skills" rows={3} />;
  }

  if (totalCount === 0) {
    return (
      <PageEmpty
        action={
          <div className="flex flex-wrap items-center justify-center gap-2">
            <PrimaryButton
              onClick={onBrowseMarketplace}
              size="sm"
              type="button"
            >
              Browse Marketplace
            </PrimaryButton>
            <Button
              onClick={onCreateSkill}
              size="sm"
              type="button"
              variant="outline"
            >
              <IconPlus aria-hidden="true" className="size-3.5" stroke={1.75} />
              Create or import
            </Button>
          </div>
        }
        icon={IconBook}
        title="No skills installed yet"
      >
        Install official skills from the Marketplace or write your own.
      </PageEmpty>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-slot="installed-skills-tab">
      {showToolbar ? (
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <SearchField
            aria-label="Filter installed skills"
            className="sm:flex-1"
            onValueChange={setQuery}
            placeholder="Filter installed skills…"
            value={query}
          />
          {showScopeChips ? (
            <fieldset
              aria-label="Filter installed skills by owner"
              className="m-0 flex items-center gap-1.5 border-0 p-0"
            >
              {(
                [
                  { value: "all", label: "All" },
                  { value: "yours", label: "Yours" },
                  { value: "workspace", label: "Workspace" },
                ] as const
              ).map((chip) => {
                const active = scope === chip.value;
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
                    onClick={() => setScope(chip.value)}
                    type="button"
                  >
                    {chip.label}
                  </button>
                );
              })}
            </fieldset>
          ) : null}
        </div>
      ) : null}

      {visible.length === 0 ? (
        <PageEmpty icon={IconSearch} title="No matching skills">
          Nothing installed matches “{query.trim()}”.
        </PageEmpty>
      ) : (
        <div className={GRID}>
          {visible.map(({ skill, kind }) => {
            const catalogEntry = catalogBySlug.get(skill.slug);

            if (kind === "own") {
              const grantCount = skill.grantedTo.length;
              return (
                <div
                  className={cn(
                    CARD_BASE,
                    "hover:border-border/80 has-[[data-row-link]:active]:bg-surface-pressed has-[[data-row-link]:hover]:bg-surface-hover/50",
                  )}
                  data-installed-skill={skill.slug}
                  key={skill.id}
                >
                  <Link
                    className="liquid-focus -m-1 flex min-w-0 flex-1 items-center gap-3 rounded-sm p-1 text-left"
                    data-row-link=""
                    search={{ tab: "installed", edit: skill.slug }}
                    to="/skills"
                  >
                    <SkillMark catalogEntry={catalogEntry} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-[13px] text-foreground leading-[18px] tracking-[-0.005em]">
                        {skill.title}
                      </p>
                      <p className="truncate text-[11.5px] text-muted-foreground leading-[15px]">
                        {skill.summary || `/${skill.slug}`}
                      </p>
                    </div>
                  </Link>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {grantCount > 0 ? (
                      <span className="text-[11.5px] text-muted-foreground tabular-nums max-sm:hidden">
                        {grantCount === 1 ? "1 Bot" : `${grantCount} Bots`}
                      </span>
                    ) : null}
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            aria-label={`More for ${skill.title}`}
                            className="size-7 rounded-full max-sm:size-9"
                            size="icon-sm"
                            variant="ghost"
                          >
                            <IconDots className="size-4" stroke={1.75} />
                          </Button>
                        }
                      />
                      <DropdownMenuContent
                        align="end"
                        className="w-auto min-w-40"
                      >
                        <DropdownMenuGroup>
                          <DropdownMenuItem onClick={() => onEdit(skill)}>
                            Edit
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={deleting}
                            onClick={() => onDelete(skill)}
                            variant="destructive"
                          >
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              );
            }

            if (kind === "personal") {
              const bots = grantRoster({
                roster: agents,
                hidden: hiddenAgents,
                holders: skill.grantedTo,
              });
              const held = bots.filter((bot) =>
                skill.grantedTo.includes(bot.id),
              ).length;
              return (
                <Link
                  {...paths.skill(skill.slug)}
                  className={cn(
                    CARD_BASE,
                    "liquid-focus hover:border-border/80 hover:bg-surface-hover/50 active:bg-surface-pressed",
                  )}
                  data-installed-skill={skill.slug}
                  key={skill.id}
                >
                  <SkillMark catalogEntry={catalogEntry} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-[13px] text-foreground leading-[18px] tracking-[-0.005em]">
                      {skill.title}
                    </p>
                    <p className="truncate text-[11.5px] text-muted-foreground leading-[15px]">
                      {skill.summary || `/${skill.slug}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="text-[11.5px] text-muted-foreground tabular-nums max-sm:hidden">
                      {grantSummary(held, bots.length)}
                    </span>
                    <IconChevronRight
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground/70"
                      stroke={1.75}
                    />
                  </div>
                </Link>
              );
            }

            // Team workspace skill: read-only for non-admin members (no Edit/Delete menu).
            return (
              <div
                className={CARD_BASE}
                data-installed-skill={skill.slug}
                key={skill.id}
              >
                <SkillMark catalogEntry={catalogEntry} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-[13px] text-foreground leading-[18px] tracking-[-0.005em]">
                    {skill.title}
                  </p>
                  <p className="truncate text-[11.5px] text-muted-foreground leading-[15px]">
                    {skill.summary || `/${skill.slug}`}
                  </p>
                </div>
                <span className="shrink-0 text-[11.5px] text-muted-foreground max-sm:hidden">
                  Workspace
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
