import type {
  LearningAutoAssignState,
  LearningProposal,
  LearningRunSummary,
  LearningSettings,
  LearningTarget,
} from "@openbot/shared/learning";
import {
  IconBook2,
  IconBox,
  IconBulb,
  IconChevronRight,
  IconExternalLink,
  IconHistory,
  IconRefresh,
  IconSparkles,
  IconTruckDelivery,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import {
  PeopleProposalsSection,
  SharingRequestsSection,
  WhoApprovesSection,
} from "@/components/admin/controls/people-learning";
import { SkillSharingSection } from "@/components/admin/controls/skill-sharing-section";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { TeamPage, YourOwnLearning } from "@/components/edition/for-a-team";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageCard,
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { LearnedSkillDialog } from "@/components/learning/learned-skill-dialog";
import { ProposalDialog } from "@/components/learning/proposal-dialog";
import { QuietRow } from "@/components/learning/quiet-row";
import {
  Loading,
  PrimaryButton,
  SegmentedTabs,
  ShimmerBar,
  ShimmerText,
} from "@/components/liquid";
import {
  FormActionBar,
  InlineNotice,
  Monogram,
  StatTile,
  StatusPill,
  surface,
} from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { skillTitle } from "@/lib/learning/display";
import {
  reviewLearningProposalMutationOptions,
  startLearningRunMutationOptions,
} from "@/lib/learning/mutations";
import {
  createLearningContainer,
  learnedSkillsQueryOptions,
  learningAutomaticQueryOptions,
  learningDeliveryQueryOptions,
  learningKeys,
  learningOverviewQueryOptions,
  learningProposalQueryOptions,
  learningProposalsQueryOptions,
  learningRunsQueryOptions,
  learningSettingsQueryOptions,
  saveLearningSettings,
} from "@/lib/learning/queries";
import { cn } from "@/lib/utils";
import { queryClient as appQueryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/learning")({
  component: LearningPageInEveryEdition,
});

/**
 * The page's views. It was eleven sections down one column; these are the four things an admin
 * comes here to do: say which Bots learn and where, decide on what was proposed, see what Bots now
 * use, and settle the skills that came from people's own recordings.
 */
type View = "participation" | "review" | "published" | "recordings";

const VIEWS: readonly { value: View; label: string }[] = [
  { value: "participation", label: "Participation" },
  { value: "review", label: "Review" },
  { value: "published", label: "Published" },
  { value: "recordings", label: "Recordings" },
];

/**
 * The same four on a phone, where "Participation" is the word that does not fit: it is "Setup"
 * there, and still read out by its full name.
 */
const PHONE_VIEWS: readonly {
  value: View;
  label: string;
  "aria-label"?: string;
}[] = VIEWS.map((view) =>
  view.value === "participation"
    ? { ...view, label: "Setup", "aria-label": "Participation" }
    : view,
);

/** What automatic assignment found, in words, or nothing when there is nothing to say. */
function automaticMessage(
  automatic: LearningAutoAssignState | null | undefined,
  settings: LearningSettings,
): string | undefined {
  if (!automatic) return undefined;
  if (
    automatic.state === "assigned" &&
    settings.defaultTarget?.containerId === automatic.containerId
  )
    return `OpenBot assigned this project's "${automatic.containerId}" container automatically. You can change it here.`;
  if (automatic.state === "absent")
    return `This project has no "${automatic.containerId}" Learning container yet. Nothing is collected.`;
  if (automatic.state === "not_entitled")
    return "This project's plan doesn't include Learning. No container was assigned.";
  if (automatic.state === "learning_off")
    return "Learning is switched off in the backend. Nothing is collected until it's turned on there.";
  if (automatic.state === "unavailable")
    return "Couldn't reach the backend to find this project's Learning container. OpenBot will try again.";
  return undefined;
}

/** A container and, optionally, the exact revision of it to use. `label` names whose it is. */
function TargetFields({
  target,
  onChange,
  label,
}: {
  target: LearningTarget | null;
  onChange: (target: LearningTarget | null) => void;
  label: string;
}) {
  const fieldId = useId();
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field>
        <FieldLabel htmlFor={`${fieldId}-container`}>Container ID</FieldLabel>
        <Input
          id={`${fieldId}-container`}
          aria-label={`${label} container ID`}
          className="font-mono"
          value={target?.containerId ?? ""}
          maxLength={64}
          placeholder="support-learning"
          onChange={(event) =>
            onChange(
              event.target.value
                ? { ...target, containerId: event.target.value }
                : null,
            )
          }
        />
        <FieldDescription>
          1 to 64 lowercase letters, numbers and single hyphens.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${fieldId}-revision`}>Revision</FieldLabel>
        <Input
          id={`${fieldId}-revision`}
          aria-label={`${label} revision`}
          className="font-mono"
          value={target?.revision ?? ""}
          disabled={!target}
          placeholder="Latest published"
          maxLength={256}
          onChange={(event) => {
            if (target)
              onChange({
                containerId: target.containerId,
                ...(event.target.value ? { revision: event.target.value } : {}),
              });
          }}
        />
        <FieldDescription>
          Optional. Leave empty to use the latest published skills.
        </FieldDescription>
      </Field>
    </div>
  );
}

/**
 * The missing container, and how it gets made: a button when this deployment holds a credential that
 * can create it, and always the exact steps for an operator, since the runtime key cannot.
 */
function ContainerSetup({
  automatic,
}: {
  automatic: Extract<LearningAutoAssignState, { state: "absent" }>;
}) {
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: createLearningContainer,
    onSuccess: async (next) => {
      queryClient.setQueryData(learningKeys.automatic, next);
      await queryClient.invalidateQueries({ queryKey: learningKeys.all });
    },
  });
  return (
    <div className={cn(surface.inset, "grid gap-3 p-3 text-sm")}>
      {automatic.canCreate && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending
              ? "Creating…"
              : `Create the ${automatic.containerId} container`}
          </Button>
          <span className="text-muted-foreground text-xs">
            Uses this deployment's backend credentials.
          </span>
        </div>
      )}
      {(create.error || automatic.createError) && (
        <InlineNotice>
          {create.error?.message ?? automatic.createError}
        </InlineNotice>
      )}
      {automatic.instructions && (
        <p className="text-pretty leading-relaxed">
          <span className="font-medium">To create it: </span>
          {automatic.instructions}
        </p>
      )}
    </div>
  );
}

/**
 * Who approves is saved from its own dialog. A Participation draft copied the
 * whole object earlier, so sending those two keys back would overwrite a
 * newer choice; PUT /settings keeps the stored value when they are omitted.
 */
function withoutReviewKeys(settings: LearningSettings): LearningSettings {
  const { personalReview: _review, autoApprove: _auto, ...rest } = settings;
  return rest;
}

type Mode = "inherit" | "exclude" | "container";

const MODES: Record<Mode, string> = {
  inherit: "Use the default",
  exclude: "Leave out",
  container: "Its own container",
};

/** What the choice means for this Bot, under its name. */
function modeSays(mode: Mode, hasDefault: boolean): string {
  if (mode === "exclude") return "Left out of learning.";
  if (mode === "container") return "Learns in a container of its own.";
  return hasDefault
    ? "Learns in the default container."
    : "Left out: there is no default container.";
}

/** One Bot's participation, as a select in place of the page's old native one. */
function ParticipationSelect({
  mode,
  name,
  onMode,
}: {
  mode: Mode;
  name: string;
  onMode: (mode: Mode) => void;
}) {
  return (
    <Select onValueChange={(value) => onMode(value as Mode)} value={mode}>
      <SelectTrigger
        aria-label={`${name} participation`}
        className="w-full sm:w-48"
      >
        <SelectValue>{MODES[mode]}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        <SelectGroup>
          {(Object.keys(MODES) as Mode[]).map((value) => (
            <SelectItem key={value} value={value}>
              {MODES[value]}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

/** The Participation view in bars: the switch row, the two fields, then the Bots' rows. */
function ParticipationLoading() {
  return (
    <>
      <LoadingRows label="Loading Learning settings" rows={1} />
      <div aria-hidden="true">
        <div className="mt-12 flex min-h-8 items-center">
          <ShimmerText h={14} w={140} />
        </div>
        <div className={cn(surface.card, "mt-4 grid gap-4 p-4 sm:grid-cols-2")}>
          {["container", "revision"].map((key) => (
            <div className="grid gap-2" key={key}>
              <ShimmerText w={96} />
              <ShimmerBar h={36} radius={8} />
              <ShimmerText h={10} lineHeight={16} w="80%" />
            </div>
          ))}
        </div>
        <div className="mt-12 flex min-h-8 items-center">
          <ShimmerText h={14} w={48} />
        </div>
        <LoadingRows label="" media="avatar" rows={4} />
      </div>
    </>
  );
}

export function LearningPage() {
  const queryClient = useQueryClient();
  const settingsQuery = useQuery(learningSettingsQueryOptions());
  const automatic = useQuery(learningAutomaticQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const hiddenAgents = useQuery(agentListQueryOptions(true));
  const roster = [...(agents.data ?? []), ...(hiddenAgents.data ?? [])];
  const [view, setView] = useState<View>("participation");
  const [draft, setDraft] = useState<LearningSettings | null>(null);
  const [selected, setSelected] = useState("");
  const [saved, setSaved] = useState(false);
  const overview = useQuery(
    learningOverviewQueryOptions(selected || undefined),
  );
  const delivery = useQuery(learningDeliveryQueryOptions(selected));
  const settings = draft ?? settingsQuery.data;
  // About what is saved, so it steps aside while an edit is in progress.
  const automaticNote =
    settingsQuery.data && !draft
      ? automaticMessage(automatic.data, settingsQuery.data)
      : undefined;
  const save = useMutation({
    mutationFn: saveLearningSettings,
    onSuccess: async (next) => {
      queryClient.setQueryData(learningKeys.settings, next);
      setDraft(null);
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: learningKeys.all });
    },
  });
  function change(next: LearningSettings) {
    setDraft(next);
    setSaved(false);
    save.reset();
  }
  const botIds = [
    ...new Set([
      ...roster.map((agent) => agent.id),
      ...Object.keys(settings?.agents ?? {}),
    ]),
  ];
  const nameFor = (id: string) =>
    roster.find((agent) => agent.id === id)?.name ?? id;
  const snapshot = overview.data;
  const agentId = selected || undefined;

  /** Which container the Review and Published views show: one row above both. */
  const container = (
    <PageRows className="mt-0">
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconBox />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Container</ItemTitle>
          {overview.isPending ? (
            <ShimmerText w={160} />
          ) : snapshot ? (
            <ItemDescription className="line-clamp-none">
              {snapshot.configuration === "configured"
                ? `${snapshot.container?.name} (${snapshot.container?.id})`
                : snapshot.configuration === "invalid"
                  ? "The selected container or its instrumentation isn't available."
                  : snapshot.configuration === "selection_required"
                    ? "Choose a Bot, or set a default container."
                    : "No Learning container is assigned."}
            </ItemDescription>
          ) : null}
        </ItemContent>
        {/* Beside the name on a wide screen, on a line of its own under it on a phone. */}
        <ItemFooter className="max-sm:pl-11 sm:basis-auto">
          <Select
            onValueChange={(value) => setSelected(value as string)}
            value={selected}
          >
            <SelectTrigger
              aria-label="Show the container for"
              className="w-full sm:w-52"
            >
              <SelectValue>
                {selected ? nameFor(selected) : "Deployment default"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              <SelectGroup>
                <SelectItem value="">Deployment default</SelectItem>
                {botIds.map((id) => (
                  <SelectItem key={id} value={id}>
                    {nameFor(id)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </ItemFooter>
      </Item>
    </PageRows>
  );

  return (
    <PageShell
      title="Automatic learning"
      description="Learn from finished conversations, review the skills OpenBot proposes, and give published skills to Bots."
    >
      {/*
       * Four tabs with their full names are wider than a phone, so a phone gets the set with the
       * shorter first label. Should a larger text size still outgrow the screen, the row scrolls
       * sideways inside the page's own gutter instead of cutting a label off.
       */}
      <nav
        aria-label="Automatic learning"
        className="-mx-4 -my-1 flex flex-row overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:mx-0 sm:px-0"
      >
        <SegmentedTabs
          aria-label="Automatic learning views"
          className="shrink-0 max-sm:hidden"
          onValueChange={setView}
          options={VIEWS}
          value={view}
        />
        <SegmentedTabs
          aria-label="Automatic learning views"
          className="shrink-0 sm:hidden"
          onValueChange={setView}
          options={PHONE_VIEWS}
          value={view}
        />
      </nav>
      {/*
       * Every view stays mounted and the others are hidden, so an unsaved draft, an open skill and
       * a run that was just started are all still there after a look at another view.
       */}
      <div>
        <div className={cn(view !== "participation" && "hidden")}>
          {settingsQuery.isPending && <ParticipationLoading />}
          {settingsQuery.error && (
            <InlineNotice
              onRetry={() => void settingsQuery.refetch()}
              retrying={settingsQuery.isRefetching}
            >
              {settingsQuery.error.message}
            </InlineNotice>
          )}
          {settings && (
            <form
              className={surface.fadeIn}
              onSubmit={(event) => {
                event.preventDefault();
                save.mutate(withoutReviewKeys(settings));
              }}
            >
              <PageRows className="mt-0">
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconBulb />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>Automatic learning</ItemTitle>
                    <ItemDescription className="line-clamp-none">
                      {settings.enabled
                        ? "OpenBot learns from finished conversations and delivers published skills."
                        : "Off. Settings and conversation assignments are kept."}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions className="max-sm:self-start max-sm:pt-0.5">
                    <Switch
                      aria-label="Turn on automatic learning and skill delivery"
                      checked={settings.enabled}
                      onCheckedChange={(enabled) =>
                        change({ ...settings, enabled })
                      }
                    />
                  </ItemActions>
                </Item>
              </PageRows>

              <PageSection
                description="Where Bots learn unless they have a container of their own. It must already exist in the same project."
                title="Default container"
              >
                <PageCard className="mt-4 grid gap-4">
                  <TargetFields
                    label="Default"
                    target={settings.defaultTarget}
                    onChange={(defaultTarget) =>
                      change({ ...settings, defaultTarget })
                    }
                  />
                  {!draft && automatic.data?.state === "absent" && (
                    <ContainerSetup automatic={automatic.data} />
                  )}
                </PageCard>
                {automaticNote && (
                  <InlineNotice className="mt-3" tone="info">
                    {automaticNote}
                  </InlineNotice>
                )}
              </PageSection>

              <PageSection
                description="Changes apply to new conversations. Existing ones keep their first container."
                title="Bots"
              >
                {(agents.error || hiddenAgents.error) && (
                  <InlineNotice
                    className="mt-4"
                    onRetry={() => {
                      void agents.refetch();
                      void hiddenAgents.refetch();
                    }}
                    retrying={agents.isRefetching || hiddenAgents.isRefetching}
                    tone="warning"
                  >
                    Couldn't load the Bot list. Saved settings for each Bot are
                    below.
                  </InlineNotice>
                )}
                {botIds.length === 0 ? (
                  agents.isPending ||
                  hiddenAgents.isPending ||
                  agents.error ||
                  hiddenAgents.error ? null : (
                    <QuietRow icon={IconBulb} title="No Bots yet">
                      Each Bot gets a row here once it is created.
                    </QuietRow>
                  )
                ) : (
                  <PageRows>
                    {botIds.map((id, index) => {
                      const override = settings.agents[id];
                      const mode: Mode = !Object.hasOwn(settings.agents, id)
                        ? "inherit"
                        : override === null
                          ? "exclude"
                          : "container";
                      const bot = roster.find((agent) => agent.id === id);
                      return (
                        <Fragment key={id}>
                          {index > 0 ? <Separator /> : null}
                          <Item size="sm">
                            <ItemMedia>
                              {bot ? (
                                <AbstractAvatar
                                  name={bot.name}
                                  seed={bot.avatarSeed}
                                  size={28}
                                />
                              ) : (
                                // A Bot the roster no longer lists still has its saved setting.
                                <Monogram className="size-7" name={id} />
                              )}
                            </ItemMedia>
                            <ItemContent>
                              <ItemTitle>{nameFor(id)}</ItemTitle>
                              <ItemDescription>
                                {modeSays(
                                  mode,
                                  settings.defaultTarget !== null,
                                )}
                              </ItemDescription>
                            </ItemContent>
                            {/* Beside the name on a wide screen, under it on a phone. */}
                            <ItemFooter className="max-sm:pl-10 sm:basis-auto">
                              <ParticipationSelect
                                mode={mode}
                                name={nameFor(id)}
                                onMode={(next) => {
                                  const mappings = { ...settings.agents };
                                  if (next === "inherit") delete mappings[id];
                                  else
                                    mappings[id] =
                                      next === "exclude"
                                        ? null
                                        : {
                                            containerId:
                                              settings.defaultTarget
                                                ?.containerId ?? "",
                                          };
                                  change({ ...settings, agents: mappings });
                                }}
                              />
                            </ItemFooter>
                            {mode === "container" && (
                              <div
                                className={cn(
                                  surface.inset,
                                  "basis-full p-3 sm:ml-10",
                                )}
                              >
                                <TargetFields
                                  label={nameFor(id)}
                                  target={override ?? null}
                                  onChange={(target) =>
                                    change({
                                      ...settings,
                                      agents: {
                                        ...settings.agents,
                                        [id]: target ?? { containerId: "" },
                                      },
                                    })
                                  }
                                />
                              </div>
                            )}
                          </Item>
                        </Fragment>
                      );
                    })}
                  </PageRows>
                )}
              </PageSection>

              {save.error && (
                <InlineNotice className="mt-8">
                  {save.error.message}
                </InlineNotice>
              )}
              {/* In the flow on a phone: floating there, it covered the rows it was saving. */}
              <FormActionBar
                className="max-sm:static max-sm:mt-6"
                status={
                  saved ? (
                    <p role="status">Settings saved.</p>
                  ) : draft ? (
                    "Unsaved changes"
                  ) : undefined
                }
              >
                <PrimaryButton
                  disabled={save.isPending}
                  size="md"
                  type="submit"
                >
                  {save.isPending ? "Saving…" : "Save Learning settings"}
                </PrimaryButton>
              </FormActionBar>
            </form>
          )}
        </div>

        <div
          className={cn(view !== "review" && view !== "published" && "hidden")}
        >
          {container}
        </div>

        <div className={cn(view !== "review" && "hidden")}>
          {overview.error ? (
            <InlineNotice
              className="mt-3"
              onRetry={() => void overview.refetch()}
              retrying={overview.isRefetching}
            >
              {overview.error.message}
            </InlineNotice>
          ) : overview.isPending ? (
            <Loading
              className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4"
              label="Checking the backend"
            >
              {["a", "b", "c", "d"].map((key) => (
                <div
                  className={cn(surface.card, "flex flex-col gap-1 p-4")}
                  key={key}
                >
                  <ShimmerText h={20} lineHeight={30} w={36} />
                  <ShimmerText w="80%" />
                </div>
              ))}
            </Loading>
          ) : snapshot ? (
            <div className={surface.fadeIn}>
              {snapshot.modelProblem && (
                // The sentence itself is the alert, so it is read out as it arrives.
                <div
                  className={cn(
                    surface.card,
                    "mt-3 flex flex-row items-start gap-3 p-4 text-sm",
                  )}
                >
                  <IconSparkles
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-destructive"
                  />
                  <p className="text-pretty leading-relaxed" role="alert">
                    {snapshot.modelProblem}
                  </p>
                </div>
              )}
              <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {(
                  [
                    ["Threads ready", snapshot.pendingThreadCount],
                    ["Candidates to review", snapshot.pendingCandidateCount],
                    ["Published skills", snapshot.publishedSkillCount],
                    ["Insights", snapshot.insightCount],
                  ] as const
                ).map(([label, count]) =>
                  // An older backend with no dashboard does not count these for a project key.
                  count === null ? null : (
                    <StatTile
                      key={label}
                      label={label}
                      value={count.toLocaleString()}
                    />
                  ),
                )}
              </dl>
            </div>
          ) : null}
          <div className="mt-3 flex flex-row flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 basis-48 text-muted-foreground text-sm">
              {snapshot
                ? snapshot.hasActiveRun
                  ? "An analysis is running."
                  : snapshot.latestRunStatus
                    ? `Latest analysis: ${snapshot.latestRunStatus}.`
                    : "No analysis has run yet."
                : null}
            </p>
            {/* Links into the backend's dashboard, where there is one to link to. */}
            {snapshot?.links.learning && (
              <Button
                render={
                  <a
                    href={snapshot.links.learning}
                    rel="noreferrer"
                    target="_blank"
                  />
                }
                size="sm"
                variant="ghost"
              >
                Manage Learning in the backend dashboard
                <IconExternalLink aria-hidden="true" />
              </Button>
            )}
            {snapshot?.links.candidates && (
              <Button
                render={
                  <a
                    href={snapshot.links.candidates}
                    rel="noreferrer"
                    target="_blank"
                  />
                }
                size="sm"
                variant="ghost"
              >
                Review skill candidates
                <IconExternalLink aria-hidden="true" />
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={overview.isFetching || delivery.isFetching}
              onClick={() => {
                void overview.refetch();
                if (selected) void delivery.refetch();
                // The lists read the same container, and a run only moves on when read again.
                for (const key of [
                  learningKeys.proposals(agentId),
                  learningKeys.runs(agentId),
                  learningKeys.skills(agentId),
                ])
                  void queryClient.invalidateQueries({ queryKey: key });
              }}
            >
              <IconRefresh
                className={
                  overview.isFetching
                    ? "animate-spin motion-reduce:animate-none"
                    : undefined
                }
              />
              Refresh status
            </Button>
          </div>
          <ProposedSkills agentId={agentId} />
          <AnalysisRuns agentId={agentId} />
        </div>

        <div className={cn(view !== "published" && "hidden")}>
          <PublishedSkills agentId={agentId} />
          {selected && (
            <PageSection
              description="Whether this Bot has the published skills to hand."
              title="Skill delivery"
            >
              {delivery.isPending ? (
                <LoadingRows label="Checking delivery" rows={1} />
              ) : delivery.error ? (
                <InlineNotice
                  className="mt-4"
                  onRetry={() => void delivery.refetch()}
                  retrying={delivery.isRefetching}
                >
                  {delivery.error.message}
                </InlineNotice>
              ) : (
                delivery.data && (
                  <>
                    <PageRows>
                      <Item size="sm">
                        <ItemMedia variant="icon">
                          <IconTruckDelivery />
                        </ItemMedia>
                        <ItemContent>
                          <ItemTitle>
                            {!delivery.data.configured
                              ? "Delivery is off for this Bot."
                              : !delivery.data.initialized
                                ? "Waiting for the first verified skill snapshot."
                                : delivery.data.stale
                                  ? "Using the last verified snapshot. A refresh is pending."
                                  : "A verified snapshot is available."}
                          </ItemTitle>
                          {delivery.data.revision && (
                            <ItemDescription className="line-clamp-none break-all">
                              Loaded revision: {delivery.data.revision}
                            </ItemDescription>
                          )}
                          {delivery.data.lastCheckedAt && (
                            <ItemDescription>
                              Last checked:{" "}
                              {new Date(
                                delivery.data.lastCheckedAt,
                              ).toLocaleString()}
                            </ItemDescription>
                          )}
                        </ItemContent>
                      </Item>
                    </PageRows>
                    {delivery.data.error && (
                      <InlineNotice className="mt-3">
                        {delivery.data.error.message}
                      </InlineNotice>
                    )}
                  </>
                )
              )}
            </PageSection>
          )}
        </div>

        <div
          className={cn(
            "[&>section:first-child]:mt-0",
            view !== "recordings" && "hidden",
          )}
        >
          <PeopleProposalsSection />
          <SharingRequestsSection />
          <WhoApprovesSection />
          <SkillSharingSection />
        </div>
      </div>
    </PageShell>
  );
}

const STATUS: Record<LearningProposal["status"], string> = {
  pending_review: "To review",
  approved: "Published",
  rejected: "Rejected",
};

const STATUS_TONE: Record<
  LearningProposal["status"],
  "accent" | "success" | "neutral"
> = {
  pending_review: "accent",
  approved: "success",
  rejected: "neutral",
};

/**
 * The skills Intelligence proposed for the container shown above, to approve (which publishes it to
 * that container's Bots) or reject, and Learn now. Here because a bundled Intelligence has no
 * dashboard of its own to do it in.
 */
function ProposedSkills({ agentId }: { agentId?: string }) {
  const proposals = useQuery(learningProposalsQueryOptions(agentId));
  const learnNow = useMutation(startLearningRunMutationOptions(appQueryClient));
  const review = useMutation(
    reviewLearningProposalMutationOptions(appQueryClient),
  );
  const [open, setOpen] = useState<string | null>(null);
  const containerId = proposals.data?.containerId ?? null;
  return (
    <PageSection
      title="Proposed skills"
      description="Approve a skill to publish it to the Bots that use this container. Each decision is recorded in the audit log."
      action={
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!containerId || learnNow.isPending}
          onClick={() => learnNow.mutate(agentId)}
        >
          {learnNow.isPending ? "Starting…" : "Learn now"}
        </Button>
      }
    >
      {learnNow.isSuccess && (
        <InlineNotice className="mt-4" tone="info">
          Learning started. New skills appear here when it finishes.
        </InlineNotice>
      )}
      {learnNow.error && (
        <InlineNotice className="mt-4">{learnNow.error.message}</InlineNotice>
      )}
      {proposals.isPending ? (
        <LoadingRows label="Loading proposed skills" />
      ) : proposals.error ? (
        <InlineNotice
          className="mt-4"
          onRetry={() => void proposals.refetch()}
          retrying={proposals.isRefetching}
        >
          {proposals.error.message}
        </InlineNotice>
      ) : !containerId ? (
        <PageEmpty icon={IconSparkles} title="No container">
          Choose a container under Participation to see the skills OpenBot
          proposes for it.
        </PageEmpty>
      ) : proposals.data.proposals.length === 0 ? (
        <PageEmpty icon={IconSparkles} title="No proposed skills yet">
          OpenBot proposes skills once it has learned from finished
          conversations. Learn now starts it.
        </PageEmpty>
      ) : (
        <PageRows>
          {proposals.data.proposals.map((proposal, index) => (
            <Fragment key={proposal.id}>
              {index > 0 ? <Separator /> : null}
              <Item
                className="text-left"
                render={
                  <button onClick={() => setOpen(proposal.id)} type="button" />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconSparkles />
                </ItemMedia>
                <ItemContent>
                  {/*
                   * On a phone the status sits on the title's line, so the description under it
                   * has the row's whole width; on a wide screen it is at the row's end.
                   */}
                  <ItemTitle className="max-sm:w-full max-sm:justify-between">
                    <span
                      className="truncate"
                      title={skillTitle(proposal.title, proposal.description)}
                    >
                      {skillTitle(proposal.title, proposal.description)}
                    </span>
                    <StatusPill
                      className="sm:hidden"
                      tone={STATUS_TONE[proposal.status]}
                    >
                      {STATUS[proposal.status]}
                    </StatusPill>
                  </ItemTitle>
                  <ItemDescription>{proposal.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <StatusPill
                    className="max-sm:hidden"
                    tone={STATUS_TONE[proposal.status]}
                  >
                    {STATUS[proposal.status]}
                  </StatusPill>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      {open && (
        <ProposalDialog
          decided={review.data?.status}
          deciding={review.isPending}
          error={review.error}
          load={learningProposalQueryOptions(open, agentId)}
          onClose={() => {
            setOpen(null);
            review.reset();
          }}
          onDecide={(decision) =>
            review.mutate({
              proposalId: open,
              decision,
              ...(agentId ? { agentId } : {}),
            })
          }
        />
      )}
    </PageSection>
  );
}

const RUN_STATUS: Record<LearningRunSummary["status"], string> = {
  queued: "Queued",
  freezing: "Starting",
  batching: "Analyzing",
  reducing: "Analyzing",
  finalizing: "Finishing",
  succeeded: "Finished",
  failed: "Failed",
};

const FAILURES: Record<string, string> = {
  LEARNING_MODEL_NOT_CONFIGURED:
    "The backend has no model set up for Learning yet.",
  LEARNING_NOT_ENABLED: "Learning isn't turned on in the backend.",
  LEARNING_CONTAINER_NOT_FOUND: "The backend no longer has this container.",
};

/** What an admin reads for a failed run. The code itself stays in the row's title. */
function failureSentence(code: string | null): string {
  return (code && FAILURES[code]) || "The run failed.";
}

const RUN_POLL_MS = 10_000;

/** Re-read the runs every few seconds while one is still going, so Queued does not outlive the run. */
export function runPollInterval(
  runs: Pick<LearningRunSummary, "status">[] | undefined,
): number | false {
  return runs?.some(
    (run) => run.status !== "succeeded" && run.status !== "failed",
  )
    ? RUN_POLL_MS
    : false;
}

/** One line saying how many skills and insights a run produced, for the counts it has. */
function runCounts(run: LearningRunSummary): string | null {
  const counts = [
    run.proposals !== null ? `${run.proposals} proposed` : null,
    run.insights !== null ? `${run.insights} insights` : null,
  ].filter((count) => count !== null);
  return counts.length > 0 ? counts.join(", ") : null;
}

/** The times a run started and finished, as the reader's local time. */
function runTimes(run: LearningRunSummary): string | null {
  const times = [
    run.startedAt
      ? `Started ${new Date(run.startedAt).toLocaleString()}`
      : null,
    run.completedAt
      ? `Finished ${new Date(run.completedAt).toLocaleString()}`
      : null,
  ].filter((time) => time !== null);
  return times.length > 0 ? times.join(". ") : null;
}

/** The analysis runs of the container shown above, newest first, so no dashboard is needed to see one fail. */
function AnalysisRuns({ agentId }: { agentId?: string }) {
  const runs = useQuery({
    ...learningRunsQueryOptions(agentId),
    refetchInterval: (query) => runPollInterval(query.state.data?.runs),
  });
  return (
    <PageSection
      title="Analysis runs"
      description="Each run looks at finished conversations and proposes skills."
    >
      {runs.isPending ? (
        <LoadingRows label="Loading analysis runs" rows={2} />
      ) : runs.error ? (
        <InlineNotice
          className="mt-4"
          onRetry={() => void runs.refetch()}
          retrying={runs.isRefetching}
        >
          {runs.error.message}
        </InlineNotice>
      ) : !runs.data.containerId ? (
        // The view's second list, so a line: the empty state belongs to the list above it.
        <QuietRow icon={IconHistory} title="No container">
          Choose a container under Participation to see its analysis runs.
        </QuietRow>
      ) : runs.data.runs.length === 0 ? (
        <QuietRow icon={IconHistory} title="No analysis runs yet">
          A run appears here once Learning has analyzed conversations.
        </QuietRow>
      ) : (
        <PageRows>
          {runs.data.runs.map((run, index) => (
            <Fragment key={run.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconHistory />
                </ItemMedia>
                <ItemContent>
                  {/* One string: `ItemTitle` sets each text child in a span of its own. */}
                  <ItemTitle>
                    {`${RUN_STATUS[run.status]} · ${run.trigger === "manual" ? "Manual" : "Automatic"}`}
                  </ItemTitle>
                  {[runTimes(run), runCounts(run)]
                    .filter((line) => line !== null)
                    .map((line) => (
                      <ItemDescription className="line-clamp-none" key={line}>
                        {line}
                      </ItemDescription>
                    ))}
                  {run.status === "failed" ? (
                    <ItemDescription title={run.failureCode ?? undefined}>
                      {failureSentence(run.failureCode)}
                    </ItemDescription>
                  ) : null}
                </ItemContent>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/** The skills published in the container shown above, each opening to its files. */
function PublishedSkills({ agentId }: { agentId?: string }) {
  const skills = useQuery(learnedSkillsQueryOptions(agentId));
  const [open, setOpen] = useState<string | null>(null);
  return (
    <PageSection
      title="Published skills"
      description="Bots on this container use these skills. Open one to read it."
    >
      {skills.isPending ? (
        <LoadingRows label="Loading published skills" />
      ) : skills.error ? (
        <InlineNotice
          className="mt-4"
          onRetry={() => void skills.refetch()}
          retrying={skills.isRefetching}
        >
          {skills.error.message}
        </InlineNotice>
      ) : !skills.data.containerId ? (
        <PageEmpty icon={IconBook2} title="No container">
          Choose a container under Participation to see its published skills.
        </PageEmpty>
      ) : skills.data.skills.length === 0 ? (
        <PageEmpty icon={IconBook2} title="No published skills yet">
          Skills you approve under Review appear here.
        </PageEmpty>
      ) : (
        <PageRows>
          {skills.data.skills.map((skill, index) => (
            <Fragment key={skill.name}>
              {index > 0 ? <Separator /> : null}
              <Item
                className="text-left"
                render={
                  <button onClick={() => setOpen(skill.name)} type="button" />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconBook2 />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {skillTitle(skill.name, skill.description)}
                  </ItemTitle>
                  <ItemDescription>{skill.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      <LearnedSkillDialog
        name={open}
        title={(() => {
          // The title its row showed.
          const shown = skills.data?.skills.find(
            (skill) => skill.name === open,
          );
          return shown ? skillTitle(shown.name, shown.description) : undefined;
        })()}
        onClose={() => setOpen(null)}
        source={{ kind: "admin", agentId }}
      />
    </PageSection>
  );
}

/** The personal edition shows this page's title, and that it applies to a team. */
function LearningPageInEveryEdition() {
  return (
    <TeamPage
      description="Learn from finished conversations, review the skills OpenBot proposes, and give published skills to Bots."
      more={<YourOwnLearning />}
      title="Automatic learning"
    >
      <LearningPage />
    </TeamPage>
  );
}
