import {
  IconBook,
  IconChevronRight,
  IconDots,
  IconPlus,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { InlineNotice } from "@/components/connections/liquid-parts";
import { DetailPanel } from "@/components/layout/detail-panel";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { PrimaryButton, useConfirm } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { grantRoster } from "@/lib/agents/grant-roster";
import { grantSummary } from "@/lib/agents/grant-summary";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useManagePaths } from "@/lib/manage-paths";
import { removeSkillMutationOptions } from "@/lib/skills/mutations";
import { type Skill, skillListQueryOptions } from "@/lib/skills/queries";
import { queryClient } from "@/query-client";
import { EditSkill } from "./edit-skill";
import { NewSkill } from "./new-skill";
import { SkillMarketplace } from "./skill-marketplace";

/**
 * Skills: one clean, uncluttered page for what your Bots know how to do.
 *
 * 1. Installed skills (top, compact): merges your own skills and workspace skills into a single
 *    scannable list while preserving owner/admin boundaries (non-admin workspace skills stay
 *    read-only; personal edition skills link to their per-Bot switch page).
 * 2. Discover (directly below, not hidden behind tabs): curated official skills with real vendor
 *    logos and a compact GitHub import modal.
 */
export function SkillsSettingsPage({
  creating,
  editing,
}: {
  creating: boolean;
  /** The slug being edited, or undefined. */
  editing?: string;
}) {
  const navigate = useNavigate();
  const paths = useManagePaths();
  const personal = paths.edition === "personal";
  const skillList = useQuery(skillListQueryOptions());
  const me = useQuery(currentUserQueryOptions());
  const { data: agents } = useQuery(agentListQueryOptions());
  const { data: hiddenAgents } = useQuery(agentListQueryOptions(true));
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const [error, setError] = useState<string | null>(null);
  const removeSkill = useMutation({
    ...removeSkillMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown.message),
    onSuccess: () => setError(null),
  });

  const { confirm, dialog } = useConfirm();

  const showCreate = creating;
  const showEdit = !showCreate && editing !== undefined;
  const loaded = !skillList.isPending && !me.isPending;
  const writtenKnown = skillList.data !== undefined && me.data !== undefined;
  const skills = skillList.data ?? [];
  const mine = skills.filter((skill) => skill.ownerUserId === me.data?.id);
  const everyBot = skills.filter((skill) => skill.ownerUserId === null);

  const editSkill = (skill: Skill) =>
    navigate({ to: "/skills", search: { edit: skill.slug } });

  const ownSkillRow = (skill: Skill) => (
    <Item
      className="transition-colors duration-fast ease-out has-[[data-row-link]:active]:bg-surface-pressed has-[[data-row-link]:hover]:bg-surface-hover"
      key={skill.id}
      size="sm"
    >
      <Link
        className="liquid-focus -m-1 flex min-w-0 flex-1 items-center gap-3 rounded-sm p-1 text-left"
        data-row-link=""
        search={{ edit: skill.slug }}
        to="/skills"
      >
        <ItemMedia variant="icon">
          <IconBook stroke={1.75} />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle>{skill.title}</ItemTitle>
          {skill.summary ? (
            <ItemDescription className="line-clamp-1">
              {skill.summary}
            </ItemDescription>
          ) : null}
        </ItemContent>
      </Link>
      <ItemActions>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={`More for ${skill.title}`}
                className="max-sm:size-11"
                size="icon-sm"
                variant="ghost"
              >
                <IconDots stroke={1.75} />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="w-auto min-w-40">
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => editSkill(skill)}>
                Edit
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={removeSkill.isPending}
                onClick={async () => {
                  setError(null);
                  if (
                    await confirm({
                      title: `Delete “${skill.title}”?`,
                      description:
                        "Bots that have it stop offering it. This can't be undone.",
                      confirmLabel: "Delete Skill",
                    })
                  )
                    removeSkill.mutate(skill.slug);
                }}
                variant="destructive"
              >
                Delete
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </ItemActions>
    </Item>
  );

  const personalEveryBotRow = (skill: Skill) => {
    const bots = grantRoster({
      roster: agents ?? [],
      hidden: hiddenAgents ?? [],
      holders: skill.grantedTo,
    });
    const held = bots.filter((bot) => skill.grantedTo.includes(bot.id)).length;
    return (
      <Item
        key={skill.id}
        render={<Link {...paths.skill(skill.slug)} />}
        size="sm"
      >
        <ItemMedia variant="icon">
          <IconBook stroke={1.75} />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle>{skill.title}</ItemTitle>
          {skill.summary ? (
            <ItemDescription className="line-clamp-1">
              {skill.summary}
            </ItemDescription>
          ) : null}
        </ItemContent>
        <ItemActions>
          <span className="text-muted-foreground text-xs tabular-nums max-sm:hidden">
            {grantSummary(held, bots.length)}
          </span>
          <IconChevronRight
            className="size-4 shrink-0 text-muted-foreground"
            stroke={1.75}
          />
        </ItemActions>
      </Item>
    );
  };

  /** Team workspace skills: read-only for non-admin members (no Edit/Delete menu). */
  const teamWorkspaceRow = (skill: Skill) => (
    <Item key={skill.id} size="sm">
      <ItemMedia variant="icon">
        <IconBook stroke={1.75} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle>{skill.title}</ItemTitle>
        {skill.summary ? (
          <ItemDescription className="line-clamp-1">
            {skill.summary}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions>
        <span className="text-muted-foreground text-xs max-sm:hidden">
          Workspace
        </span>
      </ItemActions>
    </Item>
  );

  const installedRows = writtenKnown
    ? [
        ...mine.map(ownSkillRow),
        ...(personal
          ? everyBot.map(personalEveryBotRow)
          : everyBot.map(teamWorkspaceRow)),
      ]
    : [];

  const newSkill =
    showCreate || showEdit ? (
      <Button
        render={<Link search={{ new: true }} to="/skills" />}
        size="sm"
        variant="secondary"
      >
        <IconPlus stroke={1.75} />
        New skill
      </Button>
    ) : (
      <PrimaryButton
        asChild
        className="shrink-0 font-medium"
        icon={<IconPlus aria-hidden="true" stroke={1.75} />}
        iconPosition="start"
        size="sm"
      >
        {personal ? (
          <Link {...paths.newSkill()}>New skill</Link>
        ) : (
          <Link search={{ new: true }} to="/skills">
            New skill
          </Link>
        )}
      </PrimaryButton>
    );

  const loadingInstalled = capabilities.isPending || !loaded;

  return (
    <DetailPanel
      detail={
        showCreate ? (
          <NewSkill />
        ) : editing ? (
          <EditSkill slug={editing} />
        ) : null
      }
      onClose={() => navigate({ to: "/skills", search: {} })}
      open={showCreate || showEdit}
    >
      <PageShell
        action={newSkill}
        className="@container"
        description="Reusable instructions your Bots can run."
        width="wide"
        title="Skills"
      >
        <div className="flex flex-col gap-8">
          {error ? <InlineNotice>{error}</InlineNotice> : null}
          {loaded && !writtenKnown ? (
            <InlineNotice
              onRetry={() => {
                void skillList.refetch();
                void me.refetch();
              }}
              retrying={skillList.isFetching || me.isFetching}
            >
              Couldn't load your installed skills. Try again in a moment.
            </InlineNotice>
          ) : null}

          {loadingInstalled && !(loaded && !writtenKnown) ? (
            <PageSection title="Installed">
              <LoadingRows label="Loading installed skills" rows={2} />
            </PageSection>
          ) : installedRows.length > 0 ? (
            <PageSection title="Installed">
              <PageRows>
                {installedRows.map((row, index) => (
                  <Fragment key={row.key}>
                    {row}
                    {index !== installedRows.length - 1 ? <Separator /> : null}
                  </Fragment>
                ))}
              </PageRows>
            </PageSection>
          ) : null}

          <SkillMarketplace />
        </div>
        {dialog}
      </PageShell>
    </DetailPanel>
  );
}
