import type {
  LearningAutoAssignState,
  LearningTarget,
} from "@openbot/shared/learning";
import {
  IconAlertTriangle,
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
import { useBotListScope } from "@/lib/agents/list-scope";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  containerIdFor,
  containerName,
  containerNameLimit,
  containerTitle,
  skillTitle,
} from "@/lib/learning/display";
import {
  createLearningContainer,
  type LearningParticipation,
  reviewLearningProposalMutationOptions,
  saveLearningSettings,
  startLearningRunMutationOptions,
} from "@/lib/learning/mutations";
import {
  type LearningRunSummary,
  learnedSkillsQueryOptions,
  learningAutomaticQueryOptions,
  learningDeliveryQueryOptions,
  learningKeys,
  learningOrganizationSpaceQueryOptions,
  learningOverviewQueryOptions,
  learningProposalQueryOptions,
  learningProposalsQueryOptions,
  learningRunsQueryOptions,
  learningSettingsQueryOptions,
} from "@/lib/learning/queries";
import { useCurrentOrganizationName } from "@/lib/organizations/queries";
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

/**
 * The default container, as the page calls it. Where OpenBot keeps a container for the organization
 * alone (`own`), it is the organization's. Otherwise it is the one the deployment was given.
 */
function defaultWords(own: string | null) {
  return own === null
    ? { use: "Use deployment default", shown: "Deployment default" }
    : {
        use: "Use this organization's default",
        shown: "This organization's default",
      };
}

/**
 * The picker's choice for the default container rather than a Bot. Not empty, which the picker
 * draws as nothing chosen, and never a Bot's id, which always has a character other than a space.
 */
const THE_DEFAULT = " ";

/**
 * What automatic assignment found, in words, or nothing when there is nothing to say. Inside an
 * organization with a container of its own (`own`), the container is named as the organization's
 * and never by its id.
 */
function automaticMessage(
  automatic: LearningAutoAssignState | null | undefined,
  settings: LearningParticipation,
  own: string | null,
  organization: string | undefined,
): string | undefined {
  if (!automatic) return undefined;
  if (
    automatic.state === "assigned" &&
    settings.defaultTarget?.containerId === automatic.containerId
  )
    return own === null
      ? `Supabots assigned this project's "${automatic.containerId}" container automatically. You can change it here.`
      : `${organization ? `Bots in ${organization}` : "Bots"} learn into this organization's default container. You can change it here.`;
  if (automatic.state === "absent")
    return own === null
      ? `This project has no "${automatic.containerId}" Learning container yet. Nothing is collected.`
      : "This organization's default container doesn't exist yet. Nothing is collected.";
  if (automatic.state === "not_entitled")
    return "This project's plan doesn't include Learning. No container was assigned.";
  if (automatic.state === "learning_off")
    return "Learning is switched off in the backend. Nothing is collected until it's turned on there.";
  if (automatic.state === "unavailable")
    return "Couldn't reach the backend to find this project's Learning container. Supabots will try again.";
  return undefined;
}

/**
 * A container and the revision to hold it at. Inside an organization with a container of its own
 * (`own`), the field holds only the name the admin gave one, and an empty field is the
 * organization's default: lib/learning/display.ts turns a name into the id the server keeps.
 */
function TargetFields({
  target,
  onChange,
  label,
  own,
}: {
  target: LearningTarget | null;
  onChange: (target: LearningTarget | null) => void;
  label: string;
  own: string | null;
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
          value={target ? containerName(own, target.containerId) : ""}
          maxLength={containerNameLimit(own)}
          placeholder={
            own === null ? "support-learning" : "This organization's default"
          }
          onChange={(event) =>
            onChange(
              event.target.value || own !== null
                ? {
                    ...target,
                    containerId: containerIdFor(own, event.target.value),
                  }
                : null,
            )
          }
        />
        <FieldDescription>
          {own === null
            ? "1 to 64 lowercase letters, numbers and single hyphens."
            : `Leave empty for this organization's default. 1 to ${containerNameLimit(own)} lowercase letters, numbers and single hyphens.`}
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
  own,
}: {
  automatic: Extract<LearningAutoAssignState, { state: "absent" }>;
  own: string | null;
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
    /*
     * One quiet inset inside the card, nothing bordered within it: the button, an error line and
     * the operator's steps read as a single block rather than a card holding cards.
     */
    <div className={cn(surface.inset, "grid gap-2.5 p-3 text-[13px]")}>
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
              : own === null
                ? `Create the ${automatic.containerId} container`
                : "Create this organization's default container"}
          </Button>
          <span className="text-muted-foreground text-xs">
            Uses this deployment's backend credentials.
          </span>
        </div>
      )}
      {(create.error || automatic.createError) && (
        <p
          className="flex items-start gap-1.5 text-pretty text-destructive leading-[18px]"
          role="alert"
        >
          <IconAlertTriangle
            aria-hidden
            className="mt-px size-4 shrink-0"
            stroke={1.75}
          />
          {create.error?.message ?? automatic.createError}
        </p>
      )}
      {automatic.instructions && (
        <p className="text-pretty text-muted-foreground leading-[19px]">
          <span className="font-medium text-foreground">To create it: </span>
          {automatic.instructions}
        </p>
      )}
    </div>
  );
}

type Mode = "inherit" | "exclude" | "container";

/** The choices' names. The default is the deployment's, or the organization's where it has its own (`own`). */
function modes(own: string | null): Record<Mode, string> {
  return {
    inherit: defaultWords(own).use,
    exclude: "Leave out",
    container: "Its own container",
  };
}

/**
 * What the choice means for this Bot, under its name. Inside an organization with a container of its
 * own (`own`), there is always a default: an empty one is the organization's.
 */
function modeSays(mode: Mode, hasDefault: boolean, own: string | null): string {
  if (mode === "exclude") return "Left out of learning.";
  if (mode === "container") return "Learns in a container of its own.";
  if (own !== null) return "Learns in this organization's default container.";
  return hasDefault
    ? "Learns in the default container."
    : "Left out: there is no default container.";
}

/** One Bot's participation, as a select in place of the page's old native one. */
function ParticipationSelect({
  mode,
  name,
  onMode,
  own,
}: {
  mode: Mode;
  name: string;
  onMode: (mode: Mode) => void;
  own: string | null;
}) {
  const labels = modes(own);
  return (
    <Select onValueChange={(value) => onMode(value as Mode)} value={mode}>
      <SelectTrigger
        aria-label={`${name} participation`}
        className="w-full sm:w-60"
      >
        <SelectValue>{labels[mode]}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        <SelectGroup>
          {(Object.keys(labels) as Mode[]).map((value) => (
            <SelectItem key={value} value={value}>
              {labels[value]}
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
        <LoadingRows
          label="Loading which Bots take part"
          media="avatar"
          rows={4}
        />
      </div>
    </>
  );
}

export function LearningPage() {
  const queryClient = useQueryClient();
  const settingsQuery = useQuery(learningSettingsQueryOptions());
  const automatic = useQuery(learningAutomaticQueryOptions());
  const scope = useBotListScope();
  const agents = useQuery(agentListQueryOptions(false, scope));
  const hiddenAgents = useQuery(agentListQueryOptions(true, scope));
  const roster = [...(agents.data ?? []), ...(hiddenAgents.data ?? [])];
  const [view, setView] = useState<View>("participation");
  const [draft, setDraft] = useState<LearningParticipation | null>(null);
  const [selected, setSelected] = useState("");
  const [saved, setSaved] = useState(false);
  const overview = useQuery(
    learningOverviewQueryOptions(selected || undefined),
  );
  const delivery = useQuery(learningDeliveryQueryOptions(selected));
  /*
   * The container OpenBot keeps for this organization alone, by the id the server gives it, or null
   * where it keeps none. Nothing that names a container is drawn until this has answered, so an id
   * that says nothing to a person is never on the page, even for a moment.
   */
  const organizationSpace = useQuery(learningOrganizationSpaceQueryOptions());
  const own = organizationSpace.data ?? null;
  const organization = useCurrentOrganizationName();
  const words = defaultWords(own);
  const settings = organizationSpace.isSuccess
    ? (draft ?? settingsQuery.data)
    : undefined;
  const settingsError = settingsQuery.error ?? organizationSpace.error;
  // About what is saved, so it steps aside while an edit is in progress.
  const automaticNote =
    settings && settingsQuery.data && !draft
      ? automaticMessage(automatic.data, settingsQuery.data, own, organization)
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
  function change(next: LearningParticipation) {
    setDraft(next);
    setSaved(false);
    save.reset();
  }
  const botIds = [
    ...new Set([
      ...roster.map((agent) => agent.id),
      ...Object.keys(settings?.bots ?? {}),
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
          {overview.isPending || organizationSpace.isPending ? (
            <ShimmerText w={160} />
          ) : snapshot && organizationSpace.isSuccess ? (
            <ItemDescription className="line-clamp-none">
              {snapshot.configuration === "configured"
                ? snapshot.container
                  ? containerTitle(snapshot.container, own, organization)
                  : "A Learning container is assigned."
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
            onValueChange={(value) =>
              setSelected(value === THE_DEFAULT || value === null ? "" : value)
            }
            value={selected || THE_DEFAULT}
          >
            <SelectTrigger
              aria-label="Show the container for"
              className="w-full sm:w-52"
            >
              <SelectValue>
                {selected ? nameFor(selected) : words.shown}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              <SelectGroup>
                <SelectItem value={THE_DEFAULT}>{words.shown}</SelectItem>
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
      descriptionAsTooltip
      description="Learn from finished conversations, review the skills Supabots proposes, and give published skills to Bots."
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
          {(settingsQuery.isPending || organizationSpace.isPending) && (
            <ParticipationLoading />
          )}
          {settingsError && (
            <InlineNotice
              onRetry={() => {
                void settingsQuery.refetch();
                void organizationSpace.refetch();
              }}
              retrying={
                settingsQuery.isRefetching || organizationSpace.isRefetching
              }
            >
              {settingsError.message}
            </InlineNotice>
          )}
          {settings && (
            <form
              className={surface.fadeIn}
              onSubmit={(event) => {
                event.preventDefault();
                save.mutate(settings);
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
                        ? "Supabots learns from finished conversations and delivers published skills."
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
                description={
                  own === null
                    ? "Where Bots learn unless they have a container of their own. It must already exist in the same project. Until you save here, Supabots uses that project's openbot container."
                    : "Where Bots learn unless they have a container of their own. Until you choose another, it is this organization's default container."
                }
                descriptionAsTooltip
                title="Default container"
              >
                <PageCard className="mt-4 grid gap-4">
                  <TargetFields
                    label="Default"
                    own={own}
                    target={settings.defaultTarget}
                    onChange={(defaultTarget) =>
                      change({ ...settings, defaultTarget })
                    }
                  />
                  {!draft && automatic.data?.state === "absent" && (
                    <ContainerSetup automatic={automatic.data} own={own} />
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
                descriptionAsTooltip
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
                      const override = settings.bots[id];
                      const mode: Mode = !Object.hasOwn(settings.bots, id)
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
                                  own,
                                )}
                              </ItemDescription>
                            </ItemContent>
                            {/* Beside the name on a wide screen, under it on a phone. */}
                            <ItemFooter className="max-sm:pl-10 sm:basis-auto">
                              <ParticipationSelect
                                own={own}
                                mode={mode}
                                name={nameFor(id)}
                                onMode={(next) => {
                                  const mappings = { ...settings.bots };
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
                                  change({ ...settings, bots: mappings });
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
                                  own={own}
                                  target={override ?? null}
                                  onChange={(target) =>
                                    change({
                                      ...settings,
                                      bots: {
                                        ...settings.bots,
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
              descriptionAsTooltip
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

const STATUS: Partial<Record<string, string>> = {
  pending_review: "To review",
  approved: "Published",
  rejected: "Rejected",
};

const STATUS_TONE: Partial<Record<string, "accent" | "success" | "neutral">> = {
  pending_review: "accent",
  approved: "success",
  rejected: "neutral",
};

/** A proposal's status in a word. Nothing for one a newer server sends that this app doesn't know. */
export function proposalStatusWord(status: string): string | null {
  return STATUS[status] ?? null;
}

/** A proposal's status as a pill, or nothing for a status this app doesn't know. */
function ProposalStatus({
  className,
  status,
}: {
  className?: string;
  status: string;
}) {
  const word = proposalStatusWord(status);
  return word ? (
    <StatusPill className={className} tone={STATUS_TONE[status] ?? "neutral"}>
      {word}
    </StatusPill>
  ) : null;
}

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
      descriptionAsTooltip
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
          Choose a container under Participation to see the skills Supabots
          proposes for it.
        </PageEmpty>
      ) : proposals.data.proposals.length === 0 ? (
        <PageEmpty icon={IconSparkles} title="No proposed skills yet">
          Supabots proposes skills once it has learned from finished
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
                    <ProposalStatus
                      className="sm:hidden"
                      status={proposal.status}
                    />
                  </ItemTitle>
                  <ItemDescription>{proposal.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <ProposalStatus
                    className="max-sm:hidden"
                    status={proposal.status}
                  />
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

const RUN_STATUS: Partial<Record<string, string>> = {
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

/**
 * How often the runs are read while one is going. A run takes minutes, and every read goes through the organization's
 * one project key, which the backend limits, so this is unhurried.
 */
const RUN_POLL_MS = 30_000;

/** Re-read the runs every so often while one is still going, so Queued does not outlive the run. */
export function runPollInterval(
  runs: Pick<LearningRunSummary, "status">[] | undefined,
): number | false {
  return runs?.some(
    (run) => run.status !== "succeeded" && run.status !== "failed",
  )
    ? RUN_POLL_MS
    : false;
}

/**
 * A run's title: where it stands, and whether somebody started it. A status a newer server sends that
 * this app doesn't know is left out.
 */
export function runTitle(
  run: Pick<LearningRunSummary, "status" | "triggerSource">,
): string {
  return [
    RUN_STATUS[run.status],
    run.triggerSource === "manual" ? "Manual" : "Automatic",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One line saying how many skills and insights a run produced, for the counts it has. */
function runCounts(run: LearningRunSummary): string | null {
  const counts = [
    run.proposalCount !== null ? `${run.proposalCount} proposed` : null,
    run.insightCount !== null
      ? `${run.insightCount} ${run.insightCount === 1 ? "insight" : "insights"}`
      : null,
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
      descriptionAsTooltip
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
                  <ItemTitle>{runTitle(run)}</ItemTitle>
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
      descriptionAsTooltip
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
      description="Learn from finished conversations, review the skills Supabots proposes, and give published skills to Bots."
      more={<YourOwnLearning />}
      title="Automatic learning"
    >
      <LearningPage />
    </TeamPage>
  );
}
