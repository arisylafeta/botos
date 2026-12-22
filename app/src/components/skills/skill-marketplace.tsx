import type {
  SkillMarketplaceEntry,
  SkillMarketplacePack,
} from "@openbot/shared/skill-marketplace";
import {
  type SkillScanReport,
  scanSkillContent,
} from "@openbot/shared/skill-scanner";
import {
  IconAlertTriangle,
  IconBook,
  IconBrandGithub,
  IconCheck,
  IconExternalLink,
  IconPackage,
  IconShieldCheck,
  IconShieldOff,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  InlineNotice,
  PrimaryButton,
  SearchField,
  StatusPill,
} from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogCancel,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import {
  fetchGitHubSkillMutationOptions,
  installMarketplaceSkillMutationOptions,
  skillMarketplaceQueryOptions,
} from "@/lib/skills/marketplace";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

type PreviewTarget =
  | {
      kind: "skill";
      source: "catalog" | "github";
      slug: string;
      title: string;
      summary: string;
      instructions: string;
      githubUrl: string;
      author: string;
      category?: string;
      recommendedTools?: string[];
      scan: SkillScanReport;
    }
  | {
      kind: "pack";
      pack: SkillMarketplacePack;
      skills: SkillMarketplaceEntry[];
      scan: SkillScanReport;
    };

function ScanBadge({ scan }: { scan: SkillScanReport }) {
  if (scan.status === "blocked") {
    return (
      <StatusPill dot tone="danger">
        Blocked ({scan.findings.filter((f) => f.severity === "block").length})
      </StatusPill>
    );
  }
  if (scan.status === "warning") {
    return (
      <StatusPill dot tone="warning">
        Warnings ({scan.findings.length})
      </StatusPill>
    );
  }
  return (
    <StatusPill dot tone="success">
      Verified safe
    </StatusPill>
  );
}

function combinedPackScan(skills: SkillMarketplaceEntry[]): SkillScanReport {
  const findings = skills.flatMap(
    (skill) =>
      scanSkillContent(
        `${skill.title}\n${skill.summary}\n${skill.instructions}`,
      ).findings,
  );
  const hasBlock = findings.some((f) => f.severity === "block");
  const hasWarn = findings.some((f) => f.severity === "warn");
  return {
    status: hasBlock ? "blocked" : hasWarn ? "warning" : "safe",
    findings,
  };
}

export function SkillMarketplace() {
  const marketplace = useQuery(skillMarketplaceQueryOptions());
  const { data: agents } = useQuery(agentListQueryOptions());

  const [query, setQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [showGitHubImport, setShowGitHubImport] = useState(false);
  const [githubUrl, setGithubUrl] = useState("");
  const [githubError, setGithubError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>([]);
  const [acknowledgeWarnings, setAcknowledgeWarnings] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [installingPack, setInstallingPack] = useState(false);

  const fetchGitHub = useMutation({
    ...fetchGitHubSkillMutationOptions(),
    onError: (error: Error) => {
      setGithubError(error.message);
    },
    onSuccess: (data) => {
      setGithubError(null);
      setInstallError(null);
      setSelectedBotIds([]);
      setAcknowledgeWarnings(false);
      setPreview({
        kind: "skill",
        source: "github",
        slug: data.slug,
        title: data.title,
        summary: data.summary,
        instructions: data.instructions,
        githubUrl: data.githubUrl,
        author: "GitHub import",
        scan: data.scan,
      });
    },
  });

  const installSkill = useMutation({
    ...installMarketplaceSkillMutationOptions(queryClient),
  });

  const ownedBots = useMemo<AgentProfile[]>(
    () => (agents ?? []).filter((bot) => bot.mine || bot.canManage),
    [agents],
  );

  const installedSet = useMemo(
    () => new Set(marketplace.data?.installedSlugs ?? []),
    [marketplace.data?.installedSlugs],
  );

  const filteredSkills = useMemo(() => {
    const all = marketplace.data?.skills ?? [];
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((skill) => {
      if (selectedCategory !== "all" && skill.category !== selectedCategory) {
        return false;
      }
      if (tokens.length === 0) return true;
      const haystack = [
        skill.slug,
        skill.title,
        skill.summary,
        skill.category,
        ...(skill.recommendedTools ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [marketplace.data?.skills, query, selectedCategory]);

  const filteredPacks = useMemo(() => {
    const allPacks = marketplace.data?.packs ?? [];
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matchedPackIds = new Set(filteredSkills.map((s) => s.packId));
    return allPacks.filter((pack) => {
      if (selectedCategory !== "all" && pack.category !== selectedCategory) {
        return false;
      }
      if (tokens.length === 0) return true;
      if (matchedPackIds.has(pack.id)) return true;
      const haystack =
        `${pack.title} ${pack.summary} ${pack.category}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [marketplace.data?.packs, filteredSkills, query, selectedCategory]);

  const openSkillPreview = (skill: SkillMarketplaceEntry) => {
    setInstallError(null);
    setSelectedBotIds([]);
    setAcknowledgeWarnings(false);
    setPreview({
      kind: "skill",
      source: "catalog",
      slug: skill.slug,
      title: skill.title,
      summary: skill.summary,
      instructions: skill.instructions,
      githubUrl: skill.githubUrl,
      author: skill.author,
      category: skill.category,
      recommendedTools: skill.recommendedTools,
      scan: scanSkillContent(
        `${skill.title}\n${skill.summary}\n${skill.instructions}`,
      ),
    });
  };

  const openPackPreview = (pack: SkillMarketplacePack) => {
    const skills = (marketplace.data?.skills ?? []).filter((skill) =>
      pack.skillSlugs.includes(skill.slug),
    );
    setInstallError(null);
    setSelectedBotIds([]);
    setAcknowledgeWarnings(false);
    setPreview({
      kind: "pack",
      pack,
      skills,
      scan: combinedPackScan(skills),
    });
  };

  const toggleBot = (botId: string) => {
    setSelectedBotIds((prev) =>
      prev.includes(botId)
        ? prev.filter((id) => id !== botId)
        : [...prev, botId],
    );
  };

  const allBotsSelected =
    ownedBots.length > 0 && selectedBotIds.length === ownedBots.length;

  const toggleSelectAllBots = () => {
    if (allBotsSelected) {
      setSelectedBotIds([]);
    } else {
      setSelectedBotIds(ownedBots.map((bot) => bot.id));
    }
  };

  const handleConfirmInstall = async () => {
    if (!preview) return;
    if (preview.scan.status === "blocked") return;
    if (preview.scan.status === "warning" && !acknowledgeWarnings) return;

    setInstallError(null);

    if (preview.kind === "skill") {
      try {
        const result = await installSkill.mutateAsync({
          slug: preview.slug,
          title: preview.title,
          summary: preview.summary,
          instructions: preview.instructions,
          botIds: selectedBotIds,
          acknowledgeWarnings:
            preview.scan.status === "warning" ? acknowledgeWarnings : undefined,
        });
        const grantSuffix =
          result.grantedBotIds.length > 0
            ? ` and added it to ${result.grantedBotIds.length} ${result.grantedBotIds.length === 1 ? "Bot" : "Bots"}`
            : "";
        setStatusMessage(`Installed “${preview.title}”${grantSuffix}.`);
        setPreview(null);
        setGithubUrl("");
      } catch (error) {
        setInstallError(
          error instanceof Error ? error.message : "Couldn't install skill.",
        );
      }
      return;
    }

    setInstallingPack(true);
    try {
      for (const skill of preview.skills) {
        await installSkill.mutateAsync({
          slug: skill.slug,
          title: skill.title,
          summary: skill.summary,
          instructions: skill.instructions,
          botIds: selectedBotIds,
        });
      }
      const grantSuffix =
        selectedBotIds.length > 0
          ? ` for ${selectedBotIds.length} ${selectedBotIds.length === 1 ? "Bot" : "Bots"}`
          : "";
      setStatusMessage(
        `Installed ${preview.skills.length} skills from “${preview.pack.title}”${grantSuffix}.`,
      );
      setPreview(null);
    } catch (error) {
      setInstallError(
        error instanceof Error
          ? error.message
          : "Couldn't install all skills in this pack.",
      );
    } finally {
      setInstallingPack(false);
    }
  };

  if (marketplace.isPending) {
    return (
      <PageSection title="Skill Marketplace">
        <LoadingRows label="Loading Skill Marketplace" rows={4} />
      </PageSection>
    );
  }

  if (marketplace.isError || !marketplace.data) {
    return (
      <InlineNotice
        onRetry={() => void marketplace.refetch()}
        retrying={marketplace.isFetching}
      >
        Couldn't load the Skill Marketplace. Try again in a moment.
      </InlineNotice>
    );
  }

  const categories = marketplace.data.categories;
  const installDisabled =
    !preview ||
    preview.scan.status === "blocked" ||
    (preview.scan.status === "warning" && !acknowledgeWarnings) ||
    installSkill.isPending ||
    installingPack;

  return (
    <div className="flex flex-col gap-6" data-slot="skill-marketplace">
      {statusMessage ? (
        <InlineNotice tone="success">{statusMessage}</InlineNotice>
      ) : null}

      {/* Search + GitHub import action bar */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <SearchField
            aria-label="Search marketplace skills"
            className="min-w-56 flex-1"
            onValueChange={setQuery}
            placeholder="Search skills, packs, or workflows…"
            value={query}
          />
          <Button
            aria-expanded={showGitHubImport}
            onClick={() => {
              setShowGitHubImport((open) => !open);
              setGithubError(null);
            }}
            size="sm"
            type="button"
            variant={showGitHubImport ? "secondary" : "outline"}
          >
            <IconBrandGithub aria-hidden="true" className="size-4" />
            Import from GitHub URL
          </Button>
        </div>

        {/* Category pills */}
        <fieldset
          aria-label="Filter by category"
          className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0"
        >
          <button
            aria-pressed={selectedCategory === "all"}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center rounded-full px-3 font-medium text-xs transition-colors",
              selectedCategory === "all"
                ? "bg-foreground text-background"
                : "bg-inset text-muted-foreground hover:text-foreground",
            )}
            onClick={() => setSelectedCategory("all")}
            type="button"
          >
            All
          </button>
          {categories.map((category) => (
            <button
              aria-pressed={selectedCategory === category}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center rounded-full px-3 font-medium text-xs transition-colors",
                selectedCategory === category
                  ? "bg-foreground text-background"
                  : "bg-inset text-muted-foreground hover:text-foreground",
              )}
              key={category}
              onClick={() => setSelectedCategory(category)}
              type="button"
            >
              {category}
            </button>
          ))}
        </fieldset>
      </div>

      {/* GitHub SKILL.md import panel */}
      {showGitHubImport ? (
        <div
          className="liquid-card flex flex-col gap-3 rounded-card p-4"
          data-slot="github-import-panel"
        >
          <InlineNotice
            title="External GitHub skills are not maintained by Supabots."
            tone="warning"
          >
            Every imported SKILL.md file is checked by our static security
            scanner before you can install it. Always review the full
            instructions before adding an external skill to your Bots.
          </InlineNotice>

          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!githubUrl.trim()) return;
              setGithubError(null);
              fetchGitHub.mutate(githubUrl.trim());
            }}
          >
            <Input
              aria-label="GitHub SKILL.md URL"
              className="min-w-64 flex-1"
              onChange={(event) => setGithubUrl(event.target.value)}
              placeholder="https://github.com/owner/repo/blob/main/SKILL.md"
              type="url"
              value={githubUrl}
            />
            <PrimaryButton
              disabled={!githubUrl.trim() || fetchGitHub.isPending}
              size="sm"
              type="submit"
            >
              {fetchGitHub.isPending ? "Scanning…" : "Fetch & preview"}
            </PrimaryButton>
          </form>

          {githubError ? <InlineNotice>{githubError}</InlineNotice> : null}
        </div>
      ) : null}

      {/* Skill Packs highlight row */}
      {filteredPacks.length > 0 ? (
        <PageSection
          description="Curated bundles of verified instructions you can install in one step."
          title="Skill packs"
        >
          <div className="grid grid-cols-1 gap-3 @xl:grid-cols-2">
            {filteredPacks.map((pack) => {
              const installedCount = pack.skillSlugs.filter((slug) =>
                installedSet.has(slug),
              ).length;
              const allInstalled =
                pack.skillSlugs.length > 0 &&
                installedCount === pack.skillSlugs.length;
              return (
                <div
                  className="liquid-card flex flex-col justify-between gap-3 rounded-card p-4"
                  data-pack-card={pack.id}
                  key={pack.id}
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <IconPackage
                          aria-hidden="true"
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                        <h3 className="font-medium text-sm text-foreground">
                          {pack.title}
                        </h3>
                      </div>
                      <StatusPill tone="neutral">{pack.category}</StatusPill>
                    </div>
                    <p className="text-muted-foreground text-xs leading-relaxed">
                      {pack.summary}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {pack.skillSlugs.length} skills
                      {installedCount > 0
                        ? ` · ${installedCount} installed`
                        : ""}
                    </span>
                    <Button
                      onClick={() => openPackPreview(pack)}
                      size="sm"
                      type="button"
                      variant={allInstalled ? "outline" : "secondary"}
                    >
                      {allInstalled ? "Manage pack" : "Install pack"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </PageSection>
      ) : null}

      {/* Individual verified skills */}
      <PageSection
        description="Verified instructions that work with the tools your Bots already hold."
        title="Verified skills"
      >
        {filteredSkills.length === 0 ? (
          <div className="liquid-card rounded-card px-4 py-8 text-center text-muted-foreground text-sm">
            No marketplace skills match that filter. Try clearing your search or
            importing a SKILL.md from GitHub.
          </div>
        ) : (
          <PageRows>
            {filteredSkills.map((skill, index) => {
              const installed = installedSet.has(skill.slug);
              return (
                <div data-skill-row={skill.slug} key={skill.slug}>
                  <Item size="sm">
                    <ItemMedia variant="icon">
                      <IconBook />
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      <ItemTitle className="flex-wrap gap-y-1">
                        <span>{skill.title}</span>
                        <StatusPill tone="neutral">{skill.category}</StatusPill>
                        {installed ? (
                          <StatusPill tone="success">
                            <IconCheck aria-hidden="true" className="size-3" />
                            Installed
                          </StatusPill>
                        ) : null}
                      </ItemTitle>
                      <ItemDescription>{skill.summary}</ItemDescription>
                      <div className="mt-1 flex flex-wrap items-center gap-3 text-muted-foreground text-xs">
                        <a
                          className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                          href={skill.githubUrl}
                          rel="noreferrer"
                          target="_blank"
                        >
                          <IconBrandGithub
                            aria-hidden="true"
                            className="size-3.5"
                          />
                          Source
                          <IconExternalLink
                            aria-hidden="true"
                            className="size-3"
                          />
                        </a>
                        {skill.recommendedTools &&
                        skill.recommendedTools.length > 0 ? (
                          <span>
                            Works well with: {skill.recommendedTools.join(", ")}
                          </span>
                        ) : null}
                      </div>
                    </ItemContent>
                    <ItemActions>
                      <Button
                        onClick={() => openSkillPreview(skill)}
                        size="sm"
                        type="button"
                        variant={installed ? "outline" : "secondary"}
                      >
                        {installed ? "Reinstall" : "Install"}
                      </Button>
                    </ItemActions>
                  </Item>
                  {index !== filteredSkills.length - 1 ? <Separator /> : null}
                </div>
              );
            })}
          </PageRows>
        )}
      </PageSection>

      {/* Install & Preview Dialog */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setPreview(null);
            setInstallError(null);
          }
        }}
        open={preview !== null}
      >
        <DialogContent className="max-w-2xl">
          {preview ? (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle>
                    {preview.kind === "skill"
                      ? preview.title
                      : preview.pack.title}
                  </DialogTitle>
                  <ScanBadge scan={preview.scan} />
                </div>
                <DialogDescription>
                  {preview.kind === "skill"
                    ? preview.summary || "Review instructions and select Bots."
                    : preview.pack.summary}
                </DialogDescription>
              </DialogHeader>

              <DialogBody>
                {/* Source & metadata */}
                {preview.kind === "skill" ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs">
                    <span>
                      Slug:{" "}
                      <code className="rounded bg-inset px-1.5 py-0.5 font-mono text-foreground">
                        /{preview.slug}
                      </code>
                    </span>
                    <a
                      className="inline-flex items-center gap-1 text-foreground hover:underline"
                      href={preview.githubUrl}
                      rel="noreferrer"
                      target="_blank"
                    >
                      <IconBrandGithub
                        aria-hidden="true"
                        className="size-3.5"
                      />
                      View on GitHub
                      <IconExternalLink aria-hidden="true" className="size-3" />
                    </a>
                  </div>
                ) : null}

                {/* External source caution */}
                {preview.kind === "skill" && preview.source === "github" ? (
                  <InlineNotice title="External GitHub skill." tone="warning">
                    Read the instructions below carefully before installing.
                    Skills only guide your Bots and never grant new app tools on
                    their own.
                  </InlineNotice>
                ) : null}

                {/* Security scan details */}
                {preview.scan.status === "blocked" ? (
                  <div
                    className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs"
                    data-scan-status="blocked"
                    role="alert"
                  >
                    <div className="flex items-center gap-2 font-medium text-destructive">
                      <IconShieldOff aria-hidden="true" className="size-4" />
                      Blocked by static security scanner — cannot be installed
                    </div>
                    <ul className="flex list-disc flex-col gap-1 pl-5 text-foreground">
                      {preview.scan.findings.map((finding, idx) => (
                        <li key={`${finding.code}-${finding.line ?? idx}`}>
                          <span className="font-medium">
                            {finding.line ? `Line ${finding.line}: ` : ""}
                          </span>
                          {finding.message}
                          {finding.excerpt ? (
                            <code className="mt-0.5 block truncate rounded bg-background/60 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                              {finding.excerpt}
                            </code>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : preview.scan.status === "warning" ? (
                  <div
                    className="flex flex-col gap-2.5 rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs"
                    data-scan-status="warning"
                  >
                    <div className="flex items-center gap-2 font-medium text-foreground">
                      <IconAlertTriangle
                        aria-hidden="true"
                        className="size-4 text-warning"
                      />
                      Security scanner found warnings — review carefully
                    </div>
                    <ul className="flex list-disc flex-col gap-1 pl-5 text-foreground">
                      {preview.scan.findings.map((finding, idx) => (
                        <li key={`${finding.code}-${finding.line ?? idx}`}>
                          <span className="font-medium">
                            {finding.line ? `Line ${finding.line}: ` : ""}
                          </span>
                          {finding.message}
                          {finding.excerpt ? (
                            <code className="mt-0.5 block truncate rounded bg-background/60 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                              {finding.excerpt}
                            </code>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                    <label
                      className="flex cursor-pointer items-start gap-2 pt-1 font-medium text-foreground"
                      htmlFor="skill-ack-warnings"
                    >
                      <Checkbox
                        checked={acknowledgeWarnings}
                        id="skill-ack-warnings"
                        onCheckedChange={(checked) =>
                          setAcknowledgeWarnings(checked === true)
                        }
                      />
                      <span>
                        I reviewed these warnings and want to install this skill
                        anyway
                      </span>
                    </label>
                  </div>
                ) : (
                  <div
                    className="flex items-center gap-2 rounded-lg bg-success/10 px-3 py-2 text-xs text-foreground"
                    data-scan-status="safe"
                  >
                    <IconShieldCheck
                      aria-hidden="true"
                      className="size-4 shrink-0 text-success"
                    />
                    Static security scan passed with zero issues.
                  </div>
                )}

                {/* Instructions preview or pack skill list */}
                {preview.kind === "skill" ? (
                  <div className="flex flex-col gap-1.5">
                    <span className="font-medium text-xs text-muted-foreground">
                      SKILL.md instructions
                    </span>
                    <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg bg-inset p-3 font-mono text-xs leading-relaxed text-foreground">
                      {preview.instructions}
                    </pre>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <span className="font-medium text-xs text-muted-foreground">
                      Included skills ({preview.skills.length})
                    </span>
                    <div className="flex flex-col gap-2 rounded-lg bg-inset p-3">
                      {preview.skills.map((skill) => (
                        <div className="flex flex-col gap-0.5" key={skill.slug}>
                          <span className="font-medium text-xs text-foreground">
                            {skill.title}
                          </span>
                          <span className="text-muted-foreground text-xs">
                            {skill.summary}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Bot Picker (unchecked by default + 1-click Select all toggle) */}
                <div className="flex flex-col gap-2" data-slot="bot-picker">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-xs text-foreground">
                      Add to your Bots
                    </span>
                    {ownedBots.length > 0 ? (
                      <Button
                        onClick={toggleSelectAllBots}
                        size="xs"
                        type="button"
                        variant="ghost"
                      >
                        {allBotsSelected ? "Clear all" : "Select all"}
                      </Button>
                    ) : null}
                  </div>

                  {ownedBots.length === 0 ? (
                    <p className="rounded-lg bg-inset px-3 py-2.5 text-muted-foreground text-xs">
                      You don't own any Bots yet. Installing will save this
                      skill to your library so you can assign it later.
                    </p>
                  ) : (
                    <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto rounded-lg bg-inset p-2.5">
                      {ownedBots.map((bot) => {
                        const checked = selectedBotIds.includes(bot.id);
                        const checkboxId = `skill-marketplace-bot-${bot.id}`;
                        return (
                          <label
                            className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors hover:bg-surface-hover"
                            htmlFor={checkboxId}
                            key={bot.id}
                          >
                            <Checkbox
                              checked={checked}
                              id={checkboxId}
                              onCheckedChange={() => toggleBot(bot.id)}
                            />
                            <span className="min-w-0 flex-1 truncate font-medium text-xs text-foreground">
                              {bot.name}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                {installError ? (
                  <InlineNotice>{installError}</InlineNotice>
                ) : null}
              </DialogBody>

              <DialogFooter>
                <DialogCancel />
                <PrimaryButton
                  disabled={installDisabled}
                  onClick={() => void handleConfirmInstall()}
                  size="sm"
                  type="button"
                >
                  {installSkill.isPending || installingPack
                    ? "Installing…"
                    : preview.kind === "pack"
                      ? `Install pack (${preview.skills.length})`
                      : "Install skill"}
                </PrimaryButton>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
