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
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageEmpty } from "@/components/layout/page-shell";
import { InlineNotice, PrimaryButton } from "@/components/liquid";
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
import {
  FilterChip,
  SKILL_CARD_SURFACE,
  SKILL_GRID,
  ToolRequirementChips,
} from "./skill-cards";
import { SkillMark } from "./skill-mark";

type InstalledScope = "all" | "yours" | "workspace";

const INSTALLED_CARD_BASE = cn(
  SKILL_CARD_SURFACE,
  "flex flex-col justify-between gap-2 p-3.5",
);

export function InstalledSkillCard({
  skill,
  kind,
  catalogEntry,
  paths,
  agents,
  hiddenAgents,
  deleting,
  onEdit,
  onDelete,
}: {
  skill: Skill;
  kind: "own" | "personal" | "workspace";
  catalogEntry?: SkillMarketplaceEntry;
  paths: ManagePaths;
  agents: AgentProfile[];
  hiddenAgents: AgentProfile[];
  deleting: boolean;
  onEdit: (skill: Skill) => void;
  onDelete: (skill: Skill) => void;
}) {
  if (kind === "own") {
    const grantCount = skill.grantedTo.length;
    return (
      <div
        className={cn(
          INSTALLED_CARD_BASE,
          "hover:border-border/80 has-[[data-row-link]:active]:bg-[color-mix(in_oklab,var(--card)_90%,var(--foreground))] has-[[data-row-link]:hover]:bg-[color-mix(in_oklab,var(--card)_94%,var(--foreground))]",
        )}
        data-installed-skill={skill.slug}
      >
        <div className="flex items-start gap-2.5">
          <Link
            className="liquid-focus -m-1 flex min-w-0 flex-1 items-start gap-2.5 rounded-sm p-1 text-left"
            data-row-link=""
            search={{ tab: "installed", edit: skill.slug }}
            to="/skills"
          >
            <SkillMark catalogEntry={catalogEntry} skill={skill} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-[13px] text-foreground leading-[18px] tracking-[-0.005em]">
                {skill.title}
              </p>
              <p className="mt-0.5 line-clamp-2 text-[11.5px] text-muted-foreground leading-[16px]">
                {skill.summary || `/${skill.slug}`}
              </p>
            </div>
          </Link>
          <div className="flex shrink-0 items-center gap-1">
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
              <DropdownMenuContent align="end" className="w-auto min-w-40">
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
        <ToolRequirementChips tools={skill.tools} />
      </div>
    );
  }

  if (kind === "personal") {
    const bots = grantRoster({
      roster: agents,
      hidden: hiddenAgents,
      holders: skill.grantedTo,
    });
    const held = bots.filter((bot) => skill.grantedTo.includes(bot.id)).length;
    return (
      <Link
        {...paths.skill(skill.slug)}
        className={cn(
          INSTALLED_CARD_BASE,
          "liquid-focus hover:border-border/80 hover:bg-[color-mix(in_oklab,var(--card)_94%,var(--foreground))] active:bg-[color-mix(in_oklab,var(--card)_90%,var(--foreground))]",
        )}
        data-installed-skill={skill.slug}
      >
        <div className="flex items-start gap-2.5">
          <SkillMark catalogEntry={catalogEntry} skill={skill} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-[13px] text-foreground leading-[18px] tracking-[-0.005em]">
              {skill.title}
            </p>
            <p className="mt-0.5 line-clamp-2 text-[11.5px] text-muted-foreground leading-[16px]">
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
        </div>
        <ToolRequirementChips tools={skill.tools} />
      </Link>
    );
  }

  // Team workspace skill: read-only for non-admin members (no Edit/Delete menu).
  return (
    <div className={INSTALLED_CARD_BASE} data-installed-skill={skill.slug}>
      <div className="flex items-start gap-2.5">
        <SkillMark catalogEntry={catalogEntry} skill={skill} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-[13px] text-foreground leading-[18px] tracking-[-0.005em]">
            {skill.title}
          </p>
          <p className="mt-0.5 line-clamp-2 text-[11.5px] text-muted-foreground leading-[16px]">
            {skill.summary || `/${skill.slug}`}
          </p>
        </div>
        <span className="shrink-0 text-[11.5px] text-muted-foreground max-sm:hidden">
          Workspace
        </span>
      </div>
      <ToolRequirementChips tools={skill.tools} />
    </div>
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
  query,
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
  query: string;
}) {
  const [scope, setScope] = useState<InstalledScope>("all");

  const totalCount = mine.length + everyBot.length;
  const hasBothScopes = !personal && mine.length > 0 && everyBot.length > 0;
  const showScopeChips = hasBothScopes || scope !== "all";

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
      const haystack = [skill.title, skill.slug, skill.summary, ...skill.tools]
        .join(" ")
        .toLowerCase();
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
        Install from the Marketplace or create your own.
      </PageEmpty>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-slot="installed-skills-tab">
      {showScopeChips ? (
        <fieldset
          aria-label="Filter installed skills by owner"
          className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0"
        >
          {(
            [
              { value: "all", label: "All" },
              { value: "yours", label: "Yours" },
              { value: "workspace", label: "Workspace" },
            ] as const
          ).map((chip) => (
            <FilterChip
              active={scope === chip.value}
              key={chip.value}
              onClick={() => setScope(chip.value)}
            >
              {chip.label}
            </FilterChip>
          ))}
        </fieldset>
      ) : null}

      {visible.length === 0 ? (
        <PageEmpty icon={IconSearch} title="No matching skills">
          Nothing installed matches “{query.trim()}”.
        </PageEmpty>
      ) : (
        <div className={SKILL_GRID}>
          {visible.map(({ skill, kind }) => (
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
      )}
    </div>
  );
}
