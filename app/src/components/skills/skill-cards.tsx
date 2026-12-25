import type {
  SkillMarketplaceEntry,
  SkillMarketplacePack,
} from "@openbot/shared/skill-marketplace";
import { IconCheck } from "@tabler/icons-react";
import type * as React from "react";
import { AppIcon } from "@/components/connections/app-icon";
import { CRISP_CARD_SURFACE } from "@/components/connections/liquid-parts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Responsive 3-column grid for skill and pack cards inside the wide `@container` shell. */
export const SKILL_GRID =
  "grid grid-cols-1 gap-2.5 @min-[34rem]:grid-cols-2 @min-[58rem]:grid-cols-3";

/** Deduplicated Surface B (`bg-card/[0.97]`) card base for skills and packs. */
export const SKILL_CARD_SURFACE = cn(
  CRISP_CARD_SURFACE,
  "min-w-0 transition-[border-color,background-color] duration-fast ease-out",
);

export const SKILL_CARD = cn(
  SKILL_CARD_SURFACE,
  "flex flex-col justify-between gap-2.5 p-3.5 hover:border-border/80",
);

export const SKILL_CARD_BUTTON =
  "h-7 shrink-0 rounded-full px-3 text-[12px] max-sm:h-8";

export const SEE_ALL_PILL =
  "liquid-focus liquid-pill inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-3 font-medium text-[12px] transition-[border-color,background-color,color,transform] duration-fast ease-out hover:border-(--tempered-rim-hover) hover:text-foreground active:scale-[0.97] motion-reduce:active:scale-100";

/** Theme-primary filter chip (never hardcoded `bg-foreground text-background`). */
export function FilterChip({
  active,
  children,
  className,
  onClick,
}: {
  active: boolean;
  children: React.ReactNode;
  className?: string;
  onClick: () => void;
}) {
  return (
    <button
      aria-pressed={active}
      className={cn(
        "liquid-focus inline-flex h-7 cursor-pointer items-center rounded-full border px-3 font-medium text-xs transition-[background-color,color,border-color,transform] duration-fast ease-out active:scale-[0.97] motion-reduce:active:scale-100",
        active
          ? "border-transparent bg-primary text-primary-foreground shadow-xs"
          : "liquid-pill text-muted-foreground hover:border-(--tempered-rim-hover) hover:text-foreground",
        className,
      )}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}

function formatToolLabel(ref: string): string {
  const raw = ref.includes("/") ? (ref.split("/").pop() ?? ref) : ref;
  const words = raw.replace(/[_-]+/g, " ").trim();
  return words ? words[0]?.toUpperCase() + words.slice(1) : raw;
}

/** Compact requirement chips for `Skill.tools` and marketplace `recommendedTools`. */
export function ToolRequirementChips({
  tools,
  max = 2,
  className,
}: {
  tools?: readonly string[];
  max?: number;
  className?: string;
}) {
  if (!tools || tools.length === 0) return null;
  const shown = tools.slice(0, max);
  const overflow = tools.length - shown.length;
  return (
    <div
      className={cn("flex flex-wrap items-center gap-1", className)}
      data-slot="skill-tool-chips"
    >
      {shown.map((ref) => (
        <span
          className="inline-flex max-w-full items-center truncate rounded-md border border-border/70 bg-muted/50 px-1.5 py-0.5 font-medium text-[10.5px] text-muted-foreground leading-none"
          key={ref}
          title={ref}
        >
          {formatToolLabel(ref)}
        </span>
      ))}
      {overflow > 0 ? (
        <span
          className="inline-flex items-center rounded-md border border-border/70 bg-muted/50 px-1.5 py-0.5 font-medium text-[10.5px] text-muted-foreground leading-none tabular-nums"
          title={tools.slice(max).join(", ")}
        >
          +{overflow}
        </span>
      ) : null}
    </div>
  );
}

/** Shared vendor Skill pack card surfacing `pack.summary` without decorative status dots. */
export function SkillPackCard({
  pack,
  installedCount,
  onSelect,
}: {
  pack: SkillMarketplacePack;
  installedCount: number;
  onSelect: (pack: SkillMarketplacePack) => void;
}) {
  const allInstalled =
    pack.skillSlugs.length > 0 && installedCount === pack.skillSlugs.length;

  return (
    <div className={SKILL_CARD} data-pack-card={pack.id}>
      <div className="flex items-start gap-2.5">
        <AppIcon appKey={pack.vendor} name={pack.category} size="md" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-semibold text-[13px] text-foreground leading-[18px] tracking-[-0.01em]">
            {pack.title}
          </h3>
          <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground leading-[15px] tabular-nums">
            {pack.skillSlugs.length} skills
            {installedCount > 0 ? ` · ${installedCount} installed` : ""}
          </p>
        </div>
        <Button
          className={SKILL_CARD_BUTTON}
          onClick={() => onSelect(pack)}
          size="sm"
          type="button"
          variant={allInstalled ? "outline" : "secondary"}
        >
          {allInstalled ? "Manage" : "Install"}
        </Button>
      </div>
      {pack.summary ? (
        <p className="line-clamp-2 text-[12px] text-muted-foreground leading-[17px]">
          {pack.summary}
        </p>
      ) : null}
    </div>
  );
}

/** Shared official marketplace skill card surfacing `recommendedTools` chips. */
export function MarketplaceSkillCard({
  skill,
  installed,
  onSelect,
}: {
  skill: SkillMarketplaceEntry;
  installed: boolean;
  onSelect: (skill: SkillMarketplaceEntry) => void;
}) {
  return (
    <div className={SKILL_CARD} data-skill-row={skill.slug}>
      <div className="flex items-start gap-2.5">
        <AppIcon appKey={skill.vendor} name={skill.author} size="sm" />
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
          <p className="mt-0.5 line-clamp-2 text-[11.5px] text-muted-foreground leading-[16px]">
            {skill.summary}
          </p>
        </div>
        <Button
          className={SKILL_CARD_BUTTON}
          onClick={() => onSelect(skill)}
          size="sm"
          type="button"
          variant={installed ? "outline" : "secondary"}
        >
          {installed ? "Reinstall" : "Install"}
        </Button>
      </div>
      <ToolRequirementChips tools={skill.recommendedTools} />
    </div>
  );
}
