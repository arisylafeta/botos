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
  IconBrandGithub,
  IconCheck,
  IconExternalLink,
  IconShieldCheck,
  IconShieldOff,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { AppIcon } from "@/components/connections/app-icon";
import { LoadingRows } from "@/components/layout/loading-rows";
import { SURFACE_CARD_CLASSES } from "@/components/layout/page-parts";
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
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { ClientError } from "@/lib/client";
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
      githubUrl?: string;
      vendor?: string;
      scan: SkillScanReport;
    }
  | {
      kind: "pack";
      pack: SkillMarketplacePack;
      skills: SkillMarketplaceEntry[];
      scan: SkillScanReport;
    };

function ScanBadge({
  scan,
  source,
}: {
  scan: SkillScanReport;
  source: "catalog" | "github";
}) {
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
  if (source === "github") {
    return (
      <StatusPill dot tone="neutral">
        No known issues found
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
  const [selectedFilter, setSelectedFilter] = useState<string>("all");
  const [githubDialogOpen, setGithubDialogOpen] = useState(false);
  const [githubUrl, setGithubUrl] = useState("");
  const [githubError, setGithubError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>([]);
  const [acknowledgeWarnings, setAcknowledgeWarnings] = useState(false);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [overwriteConflict, setOverwriteConflict] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [installingPack, setInstallingPack] = useState(false);
  const githubFetchSeqRef = useRef(0);

  const fetchGitHub = useMutation({
    ...fetchGitHubSkillMutationOptions(),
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
  }, [marketplace.data?.skills, query, selectedFilter]);

  const filteredPacks = useMemo(() => {
    const allPacks = marketplace.data?.packs ?? [];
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
  }, [marketplace.data?.packs, filteredSkills, query, selectedFilter]);

  const openSkillPreview = (skill: SkillMarketplaceEntry) => {
    setInstallError(null);
    setSelectedBotIds([]);
    setAcknowledgeWarnings(false);
    setConfirmOverwrite(false);
    setOverwriteConflict(false);
    setPreview({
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
    const skills = (marketplace.data?.skills ?? []).filter((skill) =>
      pack.skillSlugs.includes(skill.slug),
    );
    setInstallError(null);
    setSelectedBotIds([]);
    setAcknowledgeWarnings(false);
    setConfirmOverwrite(false);
    setOverwriteConflict(false);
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
    setSelectedBotIds(allBotsSelected ? [] : ownedBots.map((bot) => bot.id));
  };

  const previewNeedsOverwrite = Boolean(
    overwriteConflict ||
      (preview?.kind === "skill" && installedSet.has(preview.slug)) ||
      (preview?.kind === "pack" &&
        preview.skills.some((skill) => installedSet.has(skill.slug))),
  );

  const handleConfirmInstall = async () => {
    if (!preview) return;
    if (preview.scan.status === "blocked") return;
    if (preview.scan.status === "warning" && !acknowledgeWarnings) return;
    if (previewNeedsOverwrite && !confirmOverwrite) return;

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
          overwrite: previewNeedsOverwrite ? confirmOverwrite : undefined,
        });
        const grantSuffix =
          result.grantedBotIds.length > 0
            ? ` and added it to ${result.grantedBotIds.length} ${result.grantedBotIds.length === 1 ? "Bot" : "Bots"}`
            : "";
        setStatusMessage(`Installed “${preview.title}”${grantSuffix}.`);
        setPreview(null);
        setGithubUrl("");
      } catch (error) {
        if (error instanceof ClientError && error.status === 409) {
          setOverwriteConflict(true);
          setConfirmOverwrite(false);
        }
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
          acknowledgeWarnings:
            preview.scan.status === "warning" ? acknowledgeWarnings : undefined,
          overwrite:
            installedSet.has(skill.slug) || confirmOverwrite ? true : undefined,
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
      if (error instanceof ClientError && error.status === 409) {
        setOverwriteConflict(true);
        setConfirmOverwrite(false);
      }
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
      <PageSection title="Discover">
        <LoadingRows label="Loading official skills" rows={4} />
      </PageSection>
    );
  }

  if (marketplace.isError || !marketplace.data) {
    return (
      <PageSection title="Discover">
        <InlineNotice
          onRetry={() => void marketplace.refetch()}
          retrying={marketplace.isFetching}
        >
          Couldn't load the Skill Marketplace. Try again in a moment.
        </InlineNotice>
      </PageSection>
    );
  }

  const filterChips = [
    { value: "all", label: "All" },
    { value: "packs", label: "Packs" },
    ...marketplace.data.categories.map((category) => ({
      value: category,
      label: category,
    })),
  ];

  const showPacks =
    (selectedFilter === "all" || selectedFilter === "packs") &&
    filteredPacks.length > 0;
  const showSkills = selectedFilter !== "packs";

  const installDisabled =
    !preview ||
    preview.scan.status === "blocked" ||
    (preview.scan.status === "warning" && !acknowledgeWarnings) ||
    (previewNeedsOverwrite && !confirmOverwrite) ||
    installSkill.isPending ||
    installingPack;

  return (
    <div className="flex flex-col gap-6" data-slot="skill-marketplace">
      {statusMessage ? (
        <InlineNotice tone="success">{statusMessage}</InlineNotice>
      ) : null}

      {/* Clean, responsive toolbar: search + GitHub import modal trigger + vendor filter chips */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <SearchField
            aria-label="Search marketplace skills"
            className="sm:flex-1"
            onValueChange={setQuery}
            placeholder="Search official skills or packs…"
            value={query}
          />
          <Button
            className="max-sm:w-full"
            onClick={() => {
              setGithubError(null);
              setGithubDialogOpen(true);
            }}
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

      {/* Skill Packs (neutral frosted cards with actual vendor logos) */}
      {showPacks ? (
        <PageSection
          description="Curated bundles of official skills you can install in one step."
          descriptionAsTooltip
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
                  className={cn(
                    SURFACE_CARD_CLASSES.static,
                    "flex flex-col justify-between gap-3 p-4 transition-[border-color,background-color] duration-fast ease-out hover:border-border/80",
                  )}
                  data-pack-card={pack.id}
                  key={pack.id}
                >
                  <div className="flex items-start gap-3">
                    <AppIcon appKey={pack.vendor} name={pack.category} />
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate font-semibold text-[14px] text-foreground tracking-[-0.01em]">
                        {pack.title}
                      </h3>
                      <p className="mt-0.5 line-clamp-2 text-pretty text-muted-foreground text-xs leading-relaxed">
                        {pack.summary}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-border/35 border-t pt-2.5">
                    <span className="inline-flex items-center gap-1.5 text-muted-foreground text-xs tabular-nums">
                      {allInstalled ? (
                        <span
                          aria-hidden="true"
                          className="size-1.5 rounded-full bg-success"
                        />
                      ) : null}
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
                      {allInstalled ? "Manage" : "Install"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </PageSection>
      ) : null}

      {/* Official Skills list (clean neutral rows with actual vendor logos) */}
      {showSkills ? (
        <PageSection
          description="Official skills adapted from verified repositories."
          descriptionAsTooltip
          title="Official skills"
        >
          {filteredSkills.length === 0 ? (
            <div
              className={cn(
                SURFACE_CARD_CLASSES.static,
                "px-4 py-10 text-center text-muted-foreground text-sm",
              )}
            >
              No skills match that filter. Try clearing your search or importing
              a SKILL.md from GitHub.
            </div>
          ) : (
            <PageRows>
              {filteredSkills.map((skill, index) => {
                const installed = installedSet.has(skill.slug);
                return (
                  <div data-skill-row={skill.slug} key={skill.slug}>
                    <Item
                      className="transition-colors duration-fast ease-out hover:bg-surface-hover/50"
                      size="sm"
                    >
                      <AppIcon
                        appKey={skill.vendor}
                        name={skill.author}
                        size="sm"
                      />
                      <ItemContent className="min-w-0">
                        <ItemTitle className="flex-wrap gap-y-1">
                          <span>{skill.title}</span>
                          {installed ? (
                            <StatusPill tone="success">
                              <IconCheck
                                aria-hidden="true"
                                className="size-3"
                                stroke={2}
                              />
                              Installed
                            </StatusPill>
                          ) : null}
                        </ItemTitle>
                        <ItemDescription className="line-clamp-1">
                          {skill.summary}
                        </ItemDescription>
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
      ) : null}

      {/* Compact GitHub Import Dialog */}
      <Dialog
        onOpenChange={(open) => {
          setGithubDialogOpen(open);
          if (!open) {
            githubFetchSeqRef.current += 1;
            fetchGitHub.reset();
            setGithubError(null);
          }
        }}
        open={githubDialogOpen}
      >
        <DialogContent className="max-w-lg" data-slot="github-import-dialog">
          <DialogHeader>
            <DialogTitle>Import from GitHub</DialogTitle>
            <DialogDescription>
              External GitHub skills are not maintained by Supabots. Every
              SKILL.md is scanned before you can install it.
            </DialogDescription>
          </DialogHeader>
          <form
            id="github-skill-import-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!githubUrl.trim()) return;
              setGithubError(null);
              const seq = ++githubFetchSeqRef.current;
              fetchGitHub.mutate(githubUrl.trim(), {
                onError: (error: Error) => {
                  if (githubFetchSeqRef.current !== seq) return;
                  setGithubError(error.message);
                },
                onSuccess: (data) => {
                  if (githubFetchSeqRef.current !== seq) return;
                  setGithubError(null);
                  setGithubDialogOpen(false);
                  setInstallError(null);
                  setSelectedBotIds([]);
                  setAcknowledgeWarnings(false);
                  setConfirmOverwrite(false);
                  setOverwriteConflict(false);
                  setPreview({
                    kind: "skill",
                    source: "github",
                    slug: data.slug,
                    title: data.title,
                    summary: data.summary,
                    instructions: data.instructions,
                    githubUrl: data.githubUrl,
                    scan: data.scan,
                  });
                },
              });
            }}
          >
            <DialogBody>
              <Input
                aria-label="GitHub SKILL.md URL"
                className="h-9 w-full"
                onChange={(event) => setGithubUrl(event.target.value)}
                placeholder="https://github.com/owner/repo/blob/main/SKILL.md"
                type="url"
                value={githubUrl}
              />
              {githubError ? <InlineNotice>{githubError}</InlineNotice> : null}
            </DialogBody>
            <DialogFooter>
              <DialogCancel />
              <PrimaryButton
                disabled={!githubUrl.trim() || fetchGitHub.isPending}
                size="sm"
                type="submit"
              >
                {fetchGitHub.isPending ? "Scanning…" : "Fetch & preview"}
              </PrimaryButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Install & Preview Dialog */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setPreview(null);
            setInstallError(null);
            setConfirmOverwrite(false);
            setOverwriteConflict(false);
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
                  <ScanBadge
                    scan={preview.scan}
                    source={
                      preview.kind === "skill" ? preview.source : "catalog"
                    }
                  />
                </div>
                <DialogDescription>
                  {preview.kind === "skill"
                    ? preview.summary || "Review instructions and select Bots."
                    : preview.pack.summary}
                </DialogDescription>
              </DialogHeader>

              <DialogBody>
                {preview.kind === "skill" ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs">
                    <span>
                      Command:{" "}
                      <code className="rounded bg-inset px-1.5 py-0.5 font-mono text-foreground">
                        /{preview.slug}
                      </code>
                    </span>
                    {preview.githubUrl ? (
                      <a
                        className="inline-flex items-center gap-1 text-foreground hover:underline"
                        href={preview.githubUrl}
                        rel="noreferrer"
                        target="_blank"
                      >
                        <IconBrandGithub
                          aria-hidden="true"
                          className="size-3.5"
                          stroke={1.75}
                        />
                        View on GitHub
                        <IconExternalLink
                          aria-hidden="true"
                          className="size-3"
                          stroke={1.75}
                        />
                      </a>
                    ) : null}
                  </div>
                ) : null}

                {/* Security scan status */}
                {preview.scan.status === "blocked" ? (
                  <div
                    className="flex flex-col gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3.5 text-xs"
                    data-scan-status="blocked"
                    role="alert"
                  >
                    <div className="flex items-center gap-2 font-medium text-destructive">
                      <IconShieldOff
                        aria-hidden="true"
                        className="size-4 shrink-0"
                        stroke={1.75}
                      />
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
                    className="flex flex-col gap-2.5 rounded-xl border border-warning/30 bg-warning/10 p-3.5 text-xs"
                    data-scan-status="warning"
                  >
                    <div className="flex items-center gap-2 font-medium text-foreground">
                      <IconAlertTriangle
                        aria-hidden="true"
                        className="size-4 shrink-0 text-warning"
                        stroke={1.75}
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
                ) : preview.kind === "skill" && preview.source === "github" ? (
                  <div
                    className="flex items-center gap-2 rounded-xl border border-border/50 bg-inset/75 px-3.5 py-2.5 text-foreground text-xs"
                    data-scan-status="safe"
                  >
                    <IconShieldCheck
                      aria-hidden="true"
                      className="size-4 shrink-0 text-muted-foreground"
                      stroke={1.75}
                    />
                    Static scan found no known issues. Review the instructions
                    below before installing.
                  </div>
                ) : (
                  <div
                    className="flex items-center gap-2 rounded-xl border border-success/25 bg-success/8 px-3.5 py-2.5 text-foreground text-xs"
                    data-scan-status="safe"
                  >
                    <IconShieldCheck
                      aria-hidden="true"
                      className="size-4 shrink-0 text-success"
                      stroke={1.75}
                    />
                    Verified by Supabots — static security scan passed with zero
                    issues.
                  </div>
                )}

                {/* Instructions preview or pack skill list */}
                {preview.kind === "skill" ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-muted-foreground text-xs">
                        Instructions
                      </span>
                      <span className="text-muted-foreground/75 text-xs tabular-nums">
                        {preview.instructions.split("\n").length} lines
                      </span>
                    </div>
                    <pre className="max-h-52 overflow-y-auto whitespace-pre-wrap rounded-xl border border-border/50 bg-inset/75 p-3.5 font-mono text-[12px] text-foreground leading-relaxed">
                      {preview.instructions}
                    </pre>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <span className="font-medium text-muted-foreground text-xs">
                      Included skills ({preview.skills.length})
                    </span>
                    <div className="flex flex-col divide-y divide-border/40 rounded-xl border border-border/50 bg-inset/75">
                      {preview.skills.map((skill) => {
                        const alreadyInstalled = installedSet.has(skill.slug);
                        return (
                          <div
                            className="flex items-start justify-between gap-3 px-3.5 py-2.5"
                            key={skill.slug}
                          >
                            <div className="flex min-w-0 flex-col gap-0.5">
                              <span className="font-medium text-foreground text-xs">
                                {skill.title}
                              </span>
                              <span className="text-muted-foreground text-xs leading-relaxed">
                                {skill.summary}
                              </span>
                            </div>
                            {alreadyInstalled ? (
                              <StatusPill className="shrink-0" tone="success">
                                <IconCheck
                                  aria-hidden="true"
                                  className="size-3"
                                  stroke={2}
                                />
                                Installed
                              </StatusPill>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Overwrite confirmation */}
                {previewNeedsOverwrite ? (
                  <div className="rounded-xl border border-warning/30 bg-warning/10 p-3 text-xs">
                    <label
                      className="flex cursor-pointer items-start gap-2 font-medium text-foreground"
                      htmlFor="skill-confirm-overwrite"
                    >
                      <Checkbox
                        checked={confirmOverwrite}
                        id="skill-confirm-overwrite"
                        onCheckedChange={(checked) =>
                          setConfirmOverwrite(checked === true)
                        }
                      />
                      <span>
                        {preview.kind === "pack"
                          ? "Replace existing installed skills in this pack"
                          : "Replace existing installed skill"}
                      </span>
                    </label>
                  </div>
                ) : null}

                {/* Bot Picker */}
                <div className="flex flex-col gap-2" data-slot="bot-picker">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-foreground text-xs">
                        Add to your Bots
                      </span>
                      {selectedBotIds.length > 0 ? (
                        <span className="text-muted-foreground text-xs tabular-nums">
                          {selectedBotIds.length} selected
                        </span>
                      ) : null}
                    </div>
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
                    <p className="rounded-xl border border-border/50 bg-inset/75 px-3.5 py-2.5 text-muted-foreground text-xs">
                      You don't own any Bots yet. Installing saves this skill to
                      your library so you can assign it later.
                    </p>
                  ) : (
                    <div className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded-xl border border-border/50 bg-inset/75 p-2">
                      {ownedBots.map((bot) => {
                        const checked = selectedBotIds.includes(bot.id);
                        const checkboxId = `skill-marketplace-bot-${bot.id}`;
                        return (
                          <label
                            className={cn(
                              "flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 transition-colors duration-fast ease-out hover:bg-surface-hover",
                              checked && "bg-surface-hover/70",
                            )}
                            htmlFor={checkboxId}
                            key={bot.id}
                          >
                            <Checkbox
                              checked={checked}
                              id={checkboxId}
                              onCheckedChange={() => toggleBot(bot.id)}
                            />
                            <AbstractAvatar
                              avatarDesign={bot.avatarDesign}
                              botId={bot.id}
                              name={bot.name}
                              seed={bot.avatarSeed ?? bot.id}
                              size={22}
                            />
                            <span className="min-w-0 flex-1 truncate font-medium text-foreground text-xs">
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
