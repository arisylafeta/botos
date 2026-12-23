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
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { InlineNotice, PrimaryButton, StatusPill } from "@/components/liquid";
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
import type { AgentProfile } from "@/lib/agents/queries";
import { ClientError } from "@/lib/client";
import { installMarketplaceSkillMutationOptions } from "@/lib/skills/marketplace";
import { cn } from "@/lib/utils";

export type PreviewTarget =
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

export function combinedPackScan(
  skills: SkillMarketplaceEntry[],
): SkillScanReport {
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

export function SkillPreviewDialog({
  preview,
  onClose,
  ownedBots,
  installedSet,
  onInstalled,
}: {
  preview: PreviewTarget | null;
  onClose: () => void;
  ownedBots: AgentProfile[];
  installedSet: ReadonlySet<string>;
  onInstalled: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>([]);
  const [acknowledgeWarnings, setAcknowledgeWarnings] = useState(false);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [overwriteConflict, setOverwriteConflict] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [installingPack, setInstallingPack] = useState(false);
  const cancelledRef = useRef(false);

  const installSkill = useMutation({
    ...installMarketplaceSkillMutationOptions(queryClient),
  });

  // Reset per-preview confirmation state whenever a new target opens, and cancel in-flight pack loops on close/unmount.
  useEffect(() => {
    cancelledRef.current = false;
    if (preview) {
      setSelectedBotIds([]);
      setAcknowledgeWarnings(false);
      setConfirmOverwrite(false);
      setOverwriteConflict(false);
      setInstallError(null);
    }
    return () => {
      cancelledRef.current = true;
    };
  }, [preview]);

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

  const installDisabled =
    !preview ||
    preview.scan.status === "blocked" ||
    (preview.scan.status === "warning" && !acknowledgeWarnings) ||
    (previewNeedsOverwrite && !confirmOverwrite) ||
    installSkill.isPending ||
    installingPack;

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
        onInstalled(`Installed “${preview.title}”${grantSuffix}.`);
        onClose();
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
    cancelledRef.current = false;
    try {
      let installedCount = 0;
      for (const skill of preview.skills) {
        if (cancelledRef.current) break;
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
        installedCount += 1;
        if (cancelledRef.current) break;
      }
      if (cancelledRef.current) return;
      const grantSuffix =
        selectedBotIds.length > 0
          ? ` for ${selectedBotIds.length} ${selectedBotIds.length === 1 ? "Bot" : "Bots"}`
          : "";
      onInstalled(
        `Installed ${installedCount} skills from “${preview.pack.title}”${grantSuffix}.`,
      );
      onClose();
    } catch (error) {
      if (cancelledRef.current) return;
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

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          cancelledRef.current = true;
          onClose();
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
                  source={preview.kind === "skill" ? preview.source : "catalog"}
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
                    Blocked by static security scanner. Cannot be installed.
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
                    Security scanner found warnings. Review carefully.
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
                  Verified by Supabots. Static security scan passed with zero
                  issues.
                </div>
              )}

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
  );
}
