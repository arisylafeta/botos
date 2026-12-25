import { IconBrandGithub, IconPlus } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { CAPABILITIES_SHELL_CLASS } from "@/components/connections/liquid-parts";
import { DetailPanel } from "@/components/layout/detail-panel";
import { PageShell } from "@/components/layout/page-shell";
import {
  InlineNotice,
  PrimaryButton,
  SearchField,
  SegmentedTabs,
  useConfirm,
} from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useManagePaths } from "@/lib/manage-paths";
import { skillMarketplaceQueryOptions } from "@/lib/skills/marketplace";
import { removeSkillMutationOptions } from "@/lib/skills/mutations";
import { type Skill, skillListQueryOptions } from "@/lib/skills/queries";
import { AllSkillsTab } from "./all-skills-tab";
import { CreateImportTab } from "./create-import-tab";
import { EditSkill } from "./edit-skill";
import { InstalledTab } from "./installed-tab";
import { MarketplaceTab } from "./marketplace-tab";
import { type PreviewTarget, SkillPreviewDialog } from "./skill-preview-dialog";

export type SkillsTab = "all" | "installed" | "marketplace" | "create";

/**
 * Skills: compact, tabbed workspace with a `/connections`-style interleaved overview.
 *
 * - All (default): unified search + quick GitHub import, capped Installed preview ("See all"),
 *   2x2 vendor Skill packs, and capped Marketplace preview ("Browse all").
 * - Installed: full 2-column list of your skills and workspace skills (preserving owner/admin
 *   boundaries and personal per-Bot links).
 * - Marketplace: full catalog of packs and official skills with vendor filter chips.
 * - Create & Import: GitHub SKILL.md import (with static security scan) and custom skill authoring.
 */
export function SkillsSettingsPage({
  creating = false,
  editing,
  tab,
}: {
  creating?: boolean;
  /** The slug being edited in the side panel, or undefined. */
  editing?: string;
  /** Explicit tab from the URL search parameter, if present. */
  tab?: SkillsTab;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const paths = useManagePaths();
  const personal = paths.edition === "personal";

  const skillList = useQuery(skillListQueryOptions());
  const marketplace = useQuery(skillMarketplaceQueryOptions());
  const me = useQuery(currentUserQueryOptions());
  const { data: agents } = useQuery(agentListQueryOptions());
  const { data: hiddenAgents } = useQuery(agentListQueryOptions(true));
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());

  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const [localTab, setLocalTab] = useState<SkillsTab | null>(null);
  const [query, setQuery] = useState("");

  const removeSkill = useMutation({
    ...removeSkillMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown.message),
    onSuccess: () => setError(null),
  });

  const { confirm, dialog } = useConfirm();

  const loaded = !skillList.isPending && !me.isPending;
  const writtenKnown = skillList.data !== undefined && me.data !== undefined;
  const loadFailed = loaded && !writtenKnown;
  const skills = skillList.data ?? [];

  const mine = useMemo(
    () => skills.filter((skill) => skill.ownerUserId === me.data?.id),
    [skills, me.data?.id],
  );
  const everyBot = useMemo(
    () => skills.filter((skill) => skill.ownerUserId === null),
    [skills],
  );
  const visibleSkills = useMemo(() => [...mine, ...everyBot], [mine, everyBot]);

  // Clear local fallback whenever URL `?tab=` changes so browser Back/Forward stays authoritative.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentionally reset local override when route search param changes
  useEffect(() => {
    setLocalTab(null);
  }, [tab]);

  const activeTab: SkillsTab = creating ? "create" : (tab ?? localTab ?? "all");

  const selectTab = (next: SkillsTab) => {
    setLocalTab(next);
    setError(null);
    void navigate({
      to: "/skills",
      search: { tab: next },
      replace: true,
    });
  };

  const ownedBots = useMemo(
    () => (agents ?? []).filter((bot) => bot.mine || bot.canManage),
    [agents],
  );

  const installedSet = useMemo(() => {
    const slugs = new Set(marketplace.data?.installedSlugs ?? []);
    for (const skill of visibleSkills) slugs.add(skill.slug);
    return slugs;
  }, [marketplace.data?.installedSlugs, visibleSkills]);

  const catalogBySlug = useMemo(() => {
    const map = new Map(
      (marketplace.data?.skills ?? []).map((entry) => [entry.slug, entry]),
    );
    return map;
  }, [marketplace.data?.skills]);

  const editSkill = (skill: Skill) => {
    void navigate({
      to: "/skills",
      search: { tab: activeTab, edit: skill.slug },
    });
  };

  const deleteSkill = async (skill: Skill) => {
    setError(null);
    if (
      await confirm({
        title: `Delete “${skill.title}”?`,
        description:
          "Bots that have it stop offering it. This can't be undone.",
        confirmLabel: "Delete Skill",
      })
    ) {
      removeSkill.mutate(skill.slug);
    }
  };

  const showEdit = editing !== undefined;
  const loadingInstalled = capabilities.isPending || !loaded;

  const headerAction =
    activeTab !== "create" ? (
      <div className="flex shrink-0 items-center gap-2">
        <Button
          className="shrink-0"
          onClick={() => selectTab("create")}
          size="sm"
          type="button"
          variant="outline"
        >
          <IconBrandGithub
            aria-hidden="true"
            className="size-3.5"
            stroke={1.75}
          />
          Import from GitHub
        </Button>
        <PrimaryButton
          className="shrink-0 font-medium"
          icon={<IconPlus aria-hidden="true" stroke={1.75} />}
          iconPosition="start"
          onClick={() => selectTab("create")}
          size="sm"
          type="button"
        >
          New skill
        </PrimaryButton>
      </div>
    ) : undefined;

  const searchPlaceholder =
    activeTab === "installed"
      ? "Search installed skills…"
      : activeTab === "marketplace"
        ? "Search skills or packs…"
        : "Search skills…";

  const searchAriaLabel =
    activeTab === "installed"
      ? "Filter installed skills"
      : activeTab === "marketplace"
        ? "Search marketplace skills"
        : "Search installed and marketplace skills";

  return (
    <DetailPanel
      detail={editing ? <EditSkill slug={editing} /> : null}
      onClose={() =>
        void navigate({
          to: "/skills",
          search: { tab: activeTab },
        })
      }
      open={showEdit}
    >
      <PageShell
        action={headerAction}
        className={`@container ${CAPABILITIES_SHELL_CLASS}`}
        info="Reusable instructions your Bots run with /."
        title="Skills"
        width="wide"
      >
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <nav
            aria-label="Skills views"
            className="flex max-w-full overflow-x-auto"
          >
            <SegmentedTabs<SkillsTab>
              aria-label="Skills sections"
              onValueChange={selectTab}
              options={[
                {
                  value: "all",
                  label: "All",
                },
                {
                  value: "installed",
                  label: "Installed",
                  count: writtenKnown ? visibleSkills.length : undefined,
                },
                {
                  value: "marketplace",
                  label: "Marketplace",
                  count: marketplace.data
                    ? marketplace.data.skills.length
                    : undefined,
                },
                {
                  value: "create",
                  label: "Create & Import",
                },
              ]}
              size="sm"
              value={activeTab}
            />
          </nav>

          {activeTab !== "create" ? (
            <SearchField
              aria-label={searchAriaLabel}
              className="w-full sm:w-64 md:w-72"
              onValueChange={setQuery}
              placeholder={searchPlaceholder}
              value={query}
            />
          ) : null}
        </div>

        <div className="flex flex-col gap-4">
          {error ? <InlineNotice>{error}</InlineNotice> : null}
          {statusMessage ? (
            <InlineNotice tone="success">{statusMessage}</InlineNotice>
          ) : null}

          {activeTab === "all" ? (
            <AllSkillsTab
              agents={agents ?? []}
              catalogBySlug={catalogBySlug}
              deleting={removeSkill.isPending}
              everyBot={everyBot}
              hiddenAgents={hiddenAgents ?? []}
              installedFailed={loadFailed}
              installedLoading={loadingInstalled && !loadFailed}
              installedRetrying={skillList.isFetching || me.isFetching}
              installedSet={installedSet}
              marketplaceData={marketplace.data}
              marketplaceError={marketplace.isError}
              marketplaceFetching={marketplace.isFetching}
              marketplacePending={marketplace.isPending}
              mine={mine}
              onDelete={(skill) => void deleteSkill(skill)}
              onEdit={editSkill}
              onOpenPreview={(target) => {
                setStatusMessage(null);
                setPreview(target);
              }}
              onRetryInstalled={() => {
                void skillList.refetch();
                void me.refetch();
              }}
              onRetryMarketplace={() => void marketplace.refetch()}
              onSeeAllInstalled={() => selectTab("installed")}
              onSeeAllMarketplace={() => selectTab("marketplace")}
              paths={paths}
              personal={personal}
              query={query}
            />
          ) : activeTab === "installed" ? (
            <InstalledTab
              agents={agents ?? []}
              catalogBySlug={catalogBySlug}
              deleting={removeSkill.isPending}
              everyBot={everyBot}
              hiddenAgents={hiddenAgents ?? []}
              loadFailed={loadFailed}
              loading={loadingInstalled && !loadFailed}
              mine={mine}
              onBrowseMarketplace={() => selectTab("marketplace")}
              onCreateSkill={() => selectTab("create")}
              onDelete={(skill) => void deleteSkill(skill)}
              onEdit={editSkill}
              onRetry={() => {
                void skillList.refetch();
                void me.refetch();
              }}
              paths={paths}
              personal={personal}
              query={query}
              retrying={skillList.isFetching || me.isFetching}
            />
          ) : activeTab === "marketplace" ? (
            <MarketplaceTab
              data={marketplace.data}
              installedSet={installedSet}
              isError={marketplace.isError}
              isFetching={marketplace.isFetching}
              isPending={marketplace.isPending}
              onClearQuery={() => setQuery("")}
              onOpenPreview={(target) => {
                setStatusMessage(null);
                setPreview(target);
              }}
              onRetry={() => void marketplace.refetch()}
              query={query}
            />
          ) : (
            <CreateImportTab
              onCreated={(title) => {
                setStatusMessage(`Saved “${title}”.`);
                selectTab("installed");
              }}
              onOpenPreview={(target) => {
                setStatusMessage(null);
                setPreview(target);
              }}
            />
          )}
        </div>

        <SkillPreviewDialog
          installedSet={installedSet}
          onClose={() => setPreview(null)}
          onInstalled={(message) => setStatusMessage(message)}
          ownedBots={ownedBots}
          preview={preview}
        />
        {dialog}
      </PageShell>
    </DetailPanel>
  );
}
