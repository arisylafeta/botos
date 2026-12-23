import type { SkillMarketplaceEntry } from "@openbot/shared/skill-marketplace";
import {
  IconBook,
  IconFileText,
  IconHistory,
  IconPencil,
  IconRobot,
  IconUsers,
  IconWorldSearch,
} from "@tabler/icons-react";
import { AppIcon } from "@/components/connections/app-icon";
import type { Skill } from "@/lib/skills/queries";

const KNOWN_VENDORS: ReadonlyArray<{ pattern: RegExp; appKey: string }> = [
  { pattern: /\bnotion\b/i, appKey: "notion" },
  { pattern: /\bgithub\b/i, appKey: "github" },
  { pattern: /\bslack\b/i, appKey: "slack" },
  { pattern: /\blinear\b/i, appKey: "linear" },
  { pattern: /\bjira\b/i, appKey: "jira" },
  { pattern: /\bfigma\b/i, appKey: "figma" },
  { pattern: /\bstripe\b/i, appKey: "stripe" },
  { pattern: /\bsupabase\b/i, appKey: "supabase" },
  { pattern: /\bvercel\b/i, appKey: "vercel" },
  { pattern: /\banthropic\b|\bclaude\b/i, appKey: "anthropic" },
  { pattern: /\bgmail\b/i, appKey: "gmail" },
  { pattern: /\bgoogle\b/i, appKey: "google" },
  { pattern: /\bhubspot\b/i, appKey: "hubspot" },
  { pattern: /\bsalesforce\b/i, appKey: "salesforce" },
];

function inferVendorKey(skill: Skill): string | null {
  const text = `${skill.slug} ${skill.title}`;
  for (const { pattern, appKey } of KNOWN_VENDORS) {
    if (pattern.test(text)) return appKey;
  }
  return null;
}

function inferSemanticIcon(skill: Skill) {
  const text = `${skill.slug} ${skill.title}`.toLowerCase();
  if (/\b(web|research|search|public)\b/.test(text)) return IconWorldSearch;
  if (/\b(bot|agent)\b/.test(text)) return IconRobot;
  if (/\b(write|draft|skill|author)\b/.test(text)) return IconPencil;
  if (/\b(owner|owns|who|team|people)\b/.test(text)) return IconUsers;
  if (/\b(recent|changed|standup|daily|weekly|history)\b/.test(text)) {
    return IconHistory;
  }
  if (/\b(doc|document|claim|source|file|pdf|page)\b/.test(text)) {
    return IconFileText;
  }
  return IconBook;
}

/**
 * Leading squircle mark for an installed skill: uses the official marketplace vendor logo when
 * matched, an inferred app logo (e.g. Notion, GitHub, Slack) when the skill targets a known app,
 * or a crisp semantic glyph otherwise.
 */
export function SkillMark({
  skill,
  catalogEntry,
}: {
  skill: Skill;
  catalogEntry?: SkillMarketplaceEntry;
}) {
  if (catalogEntry) {
    return (
      <AppIcon
        appKey={catalogEntry.vendor}
        name={catalogEntry.author}
        size="sm"
      />
    );
  }
  const vendorKey = inferVendorKey(skill);
  if (vendorKey) {
    return <AppIcon appKey={vendorKey} name={skill.title} size="sm" />;
  }
  const Glyph = inferSemanticIcon(skill);
  return (
    <span
      aria-hidden="true"
      className="flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-foreground/[0.06] text-foreground/75"
    >
      <Glyph className="size-4" stroke={1.75} />
    </span>
  );
}
