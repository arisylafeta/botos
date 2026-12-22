import {
  IconBook,
  IconChalkboardTeacher,
  IconChevronRight,
  IconDots,
  IconPlus,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { TEACH_A_BOT } from "@/components/browser/browser-nav-item";
import {
  InlineNotice,
  StatusPill,
} from "@/components/connections/liquid-parts";
import { DetailPanel } from "@/components/layout/detail-panel";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { PrimaryButton, SegmentedTabs, useConfirm } from "@/components/liquid";
import { LearningReview } from "@/components/settings/learning-review";
import { LearningSharing } from "@/components/settings/learning-sharing";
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
import { browserStateQueryOptions } from "@/lib/browser/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { personalLearningQueryOptions } from "@/lib/learning/queries";
import { useManagePaths } from "@/lib/manage-paths";
import { removeSkillMutationOptions } from "@/lib/skills/mutations";
import { type Skill, skillListQueryOptions } from "@/lib/skills/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { EditSkill } from "./edit-skill";
import { NewSkill } from "./new-skill";
import { SkillMarketplace } from "./skill-marketplace";

/** The page's sections, as views of it: everything, or one part on its own. */
type SkillsView = "all" | "yours" | "marketplace" | "workspace" | "proposed";

/**
 * Skills: the one page, for every Bot, that answers "what does it know how to do?", in the main
 * menu. It was Capabilities → Skills, Settings → Skills, and Settings → Learning.
 *
 * 1. Your skills: one list of the skills that are yours, each marked with how it was made. Skills
 *    you wrote open the side panel; in the personal edition the skills written for every Bot open
 *    their own page with a switch per Bot (`/skills/$slug`); learned ones open their dialog
 *    and keep the team edition's sharing switches (`LearningSharing`).
 * 2. Workspace skills, team edition only: the admin's, read-only.
 * 3. Waiting for your review: what OpenBot proposes, with Learn now and automatic approval.
 * 4. Teach a Bot: one row to the recording page, where OpenBot can run a browser for you.
 *
 * Writing and editing a skill you own is a search parameter, as it was on Capabilities, so the list
 * stays behind the panel and the form is linkable and closed by Back.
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
  const browser = useQuery(browserStateQueryOptions());
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const sharing = useQuery(personalLearningQueryOptions());
  const [error, setError] = useState<string | null>(null);
  const removeSkill = useMutation({
    ...removeSkillMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown.message),
    onSuccess: () => setError(null),
  });

  // One alert for the whole list, so no row carries a glass pane of its own.
  const { confirm, dialog } = useConfirm();
  const [view, setView] = useState<SkillsView>("all");

  // Creating wins if both are somehow set: it is the more recent intent.
  const showCreate = creating;
  const showEdit = !showCreate && editing !== undefined;
  const loaded = !skillList.isPending && !me.isPending;
  /** Both reads answered, so `written` is the whole truth and an empty list means none. */
  const writtenKnown = skillList.data !== undefined && me.data !== undefined;
  const skills = skillList.data ?? [];
  /*
   * The server has already left out skills this person may not see. Theirs are the ones they own;
   * the ownerless ones are written for every Bot: the admin's in the team edition, and in the
   * personal edition the one person's too.
   */
  const mine = skills.filter((skill) => skill.ownerUserId === me.data?.id);
  const everyBot = skills.filter((skill) => skill.ownerUserId === null);

  const editSkill = (skill: Skill) =>
    navigate({ to: "/skills", search: { edit: skill.slug } });

  const writtenRow = (skill: Skill) => (
    // The row opens the skill; its menu sits beside that link, not inside it.
    <Item
      className="transition-colors duration-fast ease-out has-[[data-row-link]:active]:bg-surface-pressed has-[[data-row-link]:hover]:bg-surface-hover"
      size="sm"
    >
      <Link
        className="liquid-focus -m-1 flex min-w-0 flex-1 items-center gap-3 rounded-sm p-1 text-left"
        data-row-link=""
        search={{ edit: skill.slug }}
        to="/skills"
      >
        <ItemMedia variant="icon">
          <IconBook />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="flex-wrap gap-y-1">
            {skill.title}
            <StatusPill>Written</StatusPill>
          </ItemTitle>
          {/* What it is for, not its command: the `/` menu finds a skill by its name. */}
          {skill.summary ? (
            <ItemDescription>{skill.summary}</ItemDescription>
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
                <IconDots />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="w-auto min-w-40">
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => editSkill(skill)}>
                Edit
              </DropdownMenuItem>
              {/* No undo, so the alert names the skill it deletes and asks first. */}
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

  /** A personal-edition skill written for every Bot: it opens its own page, with a switch per Bot. */
  const everyBotRow = (skill: Skill) => {
    const bots = grantRoster({
      roster: agents ?? [],
      hidden: hiddenAgents ?? [],
      holders: skill.grantedTo,
    });
    const held = bots.filter((bot) => skill.grantedTo.includes(bot.id)).length;
    return (
      // A real link with no children: children passed to `render` replace the row's own.
      <Item render={<Link {...paths.skill(skill.slug)} />} size="sm">
        <ItemMedia variant="icon">
          <IconBook />
        </ItemMedia>
        <ItemContent>
          <ItemTitle className="flex-wrap gap-y-1">
            {skill.title}
            <StatusPill>Written</StatusPill>
          </ItemTitle>
          {skill.summary ? (
            <ItemDescription>{skill.summary}</ItemDescription>
          ) : null}
        </ItemContent>
        <ItemActions>
          <span className="text-muted-foreground text-xs tabular-nums max-sm:hidden">
            {grantSummary(held, bots.length)}
          </span>
          <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </ItemActions>
      </Item>
    );
  };

  const written = writtenKnown
    ? [...mine.map(writtenRow), ...(personal ? everyBot.map(everyBotRow) : [])]
    : [];

  const newSkill =
    // The personal edition's skills each have a switch per Bot, so a new one is written
    // on the page that leads to those switches. Elsewhere a person's own skill is
    // written in the panel beside the list. While that panel is open its Save is the
    // view's one bold action, so this steps back to a plain button.
    showCreate || showEdit ? (
      <Button
        render={<Link search={{ new: true }} to="/skills" />}
        size="sm"
        variant="secondary"
      >
        <IconPlus />
        New skill
      </Button>
    ) : (
      <PrimaryButton
        asChild
        className="shrink-0 font-medium"
        icon={<IconPlus aria-hidden="true" />}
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

  /*
   * `LearningSharing` draws nothing until it knows the edition and has one of its two reads. The
   * same reads are asked for here (one request each, from the cache), so that gap is the list's
   * shape in shimmer rather than a page with only its title.
   */
  const nothingYet =
    capabilities.isPending || (sharing.isPending && !writtenKnown);

  const hasWorkspace = !personal && everyBot.length > 0;
  /*
   * The sections are sibling views of the one page once it is read. Everything is the default, so
   * nothing a person could see before is a press away now.
   */
  const views: { value: SkillsView; label: string }[] = [
    { value: "all", label: "All" },
    { value: "yours", label: "Yours" },
    { value: "marketplace", label: "Marketplace" },
    ...(hasWorkspace
      ? [{ value: "workspace" as const, label: "Workspace" }]
      : []),
    { value: "proposed", label: "Proposed" },
  ];
  const showViews = writtenKnown && !nothingYet;
  // A view that went away (the last workspace skill was removed) falls back to everything.
  const shownView =
    showViews && views.some((each) => each.value === view) ? view : "all";
  const shows = (section: Exclude<SkillsView, "all" | "marketplace">) =>
    shownView === "all" || shownView === section;

  const sections =
    shownView === "marketplace" ? (
      <SkillMarketplace />
    ) : (
      <>
        {error ? <InlineNotice>{error}</InlineNotice> : null}
        {loaded && !writtenKnown ? (
          <InlineNotice
            className={error ? "mt-3" : undefined}
            onRetry={() => {
              void skillList.refetch();
              void me.refetch();
            }}
            retrying={skillList.isFetching || me.isFetching}
          >
            Couldn't load the skills you wrote. Try again in a moment.
          </InlineNotice>
        ) : null}

        {nothingYet && !(loaded && !writtenKnown) ? (
          <PageSection title="Your skills">
            <LoadingRows label="Loading your skills" rows={2} />
          </PageSection>
        ) : null}
        {shows("yours") ? (
          <LearningSharing written={written} writtenKnown={writtenKnown} />
        ) : null}

        {/*
         * No menu on these rows: a workspace skill is the admin's, and the person reading this can't
         * edit it, delete it or choose which Bots carry it. Hidden when there are none.
         */}
        {hasWorkspace && shows("workspace") ? (
          <PageSection
            descriptionAsTooltip
            description="An admin writes these for everyone and picks which Bots use them."
            title="Workspace skills"
          >
            <PageRows>
              {everyBot.map((skill, index) => (
                <StaggerItem index={index} key={skill.id}>
                  <Item size="sm">
                    <ItemMedia variant="icon">
                      <IconBook />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{skill.title}</ItemTitle>
                      {skill.summary ? (
                        <ItemDescription>{skill.summary}</ItemDescription>
                      ) : null}
                    </ItemContent>
                  </Item>
                  {index !== everyBot.length - 1 && <Separator />}
                </StaggerItem>
              ))}
            </PageRows>
          </PageSection>
        ) : null}

        {shows("proposed") ? <LearningReview /> : null}

        {/* Only where Supabots can run a browser for this person. */}
        {browser.data?.available && shows("yours") ? (
          <PageSection title={TEACH_A_BOT}>
            <PageRows>
              <Item render={<Link to="/browser" />} size="sm">
                <ItemMedia variant="icon">
                  <IconChalkboardTeacher />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>Record a task</ItemTitle>
                  <ItemDescription>
                    Show a Bot a task once in your browser, and Supabots turns
                    the steps into a skill.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
            </PageRows>
          </PageSection>
        ) : null}
      </>
    );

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
        description="How your Bots do a task your way."
        info="Write a skill, teach a Bot by showing it, or review what Supabots proposes."
        width="wide"
        title="Skills"
      >
        {showViews ? (
          <SegmentedTabs
            aria-label="Which skills to show"
            className="self-start"
            onValueChange={setView}
            options={views}
            value={shownView}
          />
        ) : null}
        {/* With the views above it, the first section sits closer: they are its filter. */}
        {/* One wrapper either way, so the sections don't mount again when the views arrive. */}
        <div
          className={cn(
            showViews ? "mt-6" : "mt-8",
            "[&>section:first-child]:mt-0",
          )}
        >
          {sections}
        </div>
        {dialog}
      </PageShell>
    </DetailPanel>
  );
}
