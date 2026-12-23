import {
  IconChevronRight,
  IconLink,
  IconPlus,
  IconShare,
  IconUsers,
  IconUsersGroup,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useId, useState } from "react";
import { FormDialog } from "@/components/bots/form-dialog";
import { BotRows, InlineError, RowsShimmer } from "@/components/bots/liquid";
import { PageSection } from "@/components/layout/page-shell";
import { PrimaryButton, SegmentedTabs } from "@/components/liquid";
import { SharedAppNotice } from "@/components/plugins/shared-app-notice";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { countLabel } from "@/lib/agents/bot-summaries";
import type { AgentProfile } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  assignTeamBotMutationOptions,
  publishTeamBotMutationOptions,
  type TeamBot,
  teamBotLink,
  teamBotsQueryOptions,
  unpublishTeamBotMutationOptions,
} from "@/lib/team-bots";
import {
  type TeamSummary,
  teamListQueryOptions,
  teamOfValue,
  teamValue,
} from "@/lib/teams/queries";
import { queryClient } from "@/query-client";

const list = (value: string) =>
  value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

/** Everybody in the organization, as an assignment carries it. */
const EVERYONE = "*";
const EVERYONE_WORDS = "Everyone in the organization";

/**
 * Who else can use this Bot. Its owner publishes it to everyone in the organization or to named
 * people and teams; an admin can also pin it at the top of a team's Bots lists. Each conversation
 * with a published Bot is private to the person having it; its owner cannot read it.
 *
 * A Bot published to directory groups before there were teams keeps them: they are shown, sent
 * back unchanged, and no new one is typed. New grants go to teams.
 */
export function SharingSections({ agent }: { agent: AgentProfile }) {
  const data = useQuery(teamBotsQueryOptions());
  const teams = useQuery(teamListQueryOptions()).data?.teams;
  const me = useQuery(currentUserQueryOptions()).data;
  const unpublish = useMutation(unpublishTeamBotMutationOptions(queryClient));
  const [copied, setCopied] = useState(false);
  const [publishing, setPublishing] = useState(false);
  if (data.isPending) {
    return (
      <PageSection title="Published">
        <RowsShimmer label="Loading who can use this Bot" rows={1} />
      </PageSection>
    );
  }
  if (data.error) {
    return (
      <InlineError
        onRetry={() => void data.refetch()}
        retrying={data.isFetching}
      >
        Couldn't load who this Bot is published to.
      </InlineError>
    );
  }
  const published = data.data.find((bot) => bot.botId === agent.id);
  // A Bot is its owner's to publish, and one missing from the published list isn't published yet.
  const canPublish = agent.mine;

  return (
    <>
      <PageSection title="Published">
        {unpublish.error ? (
          <InlineError>{unpublish.error.message}</InlineError>
        ) : null}
        {published ? (
          <BotRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconUsersGroup />
              </ItemMedia>
              <ItemContent className="min-w-0">
                {/*
                 * Every name is read, so the line wraps instead of being cut at one. An address
                 * has nowhere to break, so it may break anywhere before it runs under the button.
                 */}
                <ItemTitle className="line-clamp-none block w-auto [overflow-wrap:anywhere]">
                  {publishedTo(published, teams)}
                </ItemTitle>
                <ItemDescription>
                  {published.visibleToTeam
                    ? "Each person's conversations with it are private."
                    : "Other people can't see it until it has a real name and a description."}
                </ItemDescription>
              </ItemContent>
              {agent.mine ? (
                // On a phone the names keep the row's width and the button goes under them.
                <ItemActions className="max-sm:basis-full">
                  <Button
                    disabled={unpublish.isPending}
                    onClick={() => unpublish.mutate(agent.id)}
                    size="sm"
                    variant="secondary"
                  >
                    Unpublish
                  </Button>
                </ItemActions>
              ) : null}
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconLink />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Link</ItemTitle>
                <ItemDescription>
                  Opens a private conversation with it.
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(teamBotLink(agent.id))
                      .then(() => setCopied(true))
                  }
                  size="sm"
                  variant="secondary"
                >
                  {copied ? "Copied" : "Copy link"}
                </Button>
              </ItemActions>
            </Item>
          </BotRows>
        ) : (
          /*
           * One row that says where it stands and holds the one thing to do about it. It used to be
           * an empty-state poster above a second card whose only row opened the same dialog.
           */
          <BotRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconShare />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {agent.visibility === "public"
                    ? "Not published to the organization"
                    : "Not published"}
                </ItemTitle>
                <ItemDescription>
                  {agent.visibility === "public"
                    ? "It's public, so everyone on Supabots can already use it."
                    : agent.mine
                      ? "Only you can use it."
                      : "Its owner hasn't published it."}
                </ItemDescription>
              </ItemContent>
              {canPublish ? (
                <ItemActions>
                  {/* The page's one bold action. */}
                  <PrimaryButton
                    className="shrink-0 font-medium"
                    onClick={() => setPublishing(true)}
                    size="sm"
                  >
                    Publish
                  </PrimaryButton>
                </ItemActions>
              ) : null}
            </Item>
          </BotRows>
        )}
        {canPublish && !published ? (
          <p className="mt-3 text-pretty text-muted-foreground text-sm leading-relaxed">
            Only the people and teams you publish it to can use it. You can
            unpublish at any time.
          </p>
        ) : null}
      </PageSection>
      {canPublish && published ? (
        <PageSection
          description="Only the people and teams you publish it to can use it. You can unpublish at any time."
          title="Who it is published to"
        >
          {/* More than one value (an audience, then people and teams), so a summary row and a
              dialog, not a form on the page. */}
          <BotRows>
            <Item
              render={
                <button onClick={() => setPublishing(true)} type="button" />
              }
              size="sm"
            >
              <ItemMedia variant="icon">
                <IconUsersGroup />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Audience</ItemTitle>
                <ItemDescription>{audienceSummary(published)}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </BotRows>
        </PageSection>
      ) : null}
      {publishing ? (
        <PublishDialog
          botId={agent.id}
          current={published}
          onClose={() => setPublishing(false)}
        />
      ) : null}
      {isOrganizationAdmin(me?.role) && published ? (
        <PageSection
          description="Pins this Bot at the top of the Bots list for everyone in a team, or for everyone in the organization."
          title="Assigned to"
        >
          <Assignments bot={published} teams={teams} />
        </PageSection>
      ) : null}
    </>
  );
}

/** A team's name, by its id. One the list doesn't hold (deleted since, or not read yet) has none. */
function teamName(
  teams: readonly TeamSummary[] | undefined,
  teamId: string,
): string | undefined {
  return teams?.find((team) => team.id === teamId)?.name;
}

/**
 * Who a published Bot reaches, by name: people by their address, teams by their name, and the
 * directory groups it was published to before there were teams. Teams whose names aren't known are
 * counted, never shown by id.
 */
function publishedTo(
  published: TeamBot,
  teams: readonly TeamSummary[] | undefined,
): string {
  if (published.audience === "team")
    return `To ${EVERYONE_WORDS.toLowerCase()}`;
  const named: string[] = [];
  let unnamed = 0;
  for (const teamId of published.teams ?? []) {
    const name = teamName(teams, teamId);
    if (name) named.push(name);
    else unnamed += 1;
  }
  const reached = [
    ...(published.people ?? []),
    ...named,
    ...(unnamed > 0
      ? [countLabel(unnamed, "other team", "other teams", "")]
      : []),
    ...(published.groups ?? []).map((group) => `group ${group}`),
  ];
  return reached.length ? `To ${reached.join(", ")}` : "To nobody yet";
}

/** The current answer on the Audience row: who it is published to, as a count. */
function audienceSummary(current: TeamBot | undefined): string {
  if (!current) return "Not published";
  if (current.audience === "team") return EVERYONE_WORDS;
  const parts = [
    countLabel(current.people?.length ?? 0, "person", "people", ""),
    countLabel(current.teams?.length ?? 0, "team", "teams", ""),
    countLabel(current.groups?.length ?? 0, "group", "groups", ""),
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "Specific people or teams";
}

/** Who it is published to, both answers on show. Labels short enough to sit side by side. */
const AUDIENCES = [
  { label: EVERYONE_WORDS, value: "team" },
  { label: "People or teams", value: "people" },
] as const;

/**
 * Who a Bot is published to: everyone in the organization, or named people and teams. Mounted only
 * while open, so each opening starts from the current answer and not from an abandoned edit.
 */
function PublishDialog({
  botId,
  current,
  onClose,
}: {
  botId: string;
  current?: TeamBot;
  onClose: () => void;
}) {
  const formId = useId();
  const publish = useMutation(publishTeamBotMutationOptions(queryClient));
  const teams = useQuery(teamListQueryOptions());
  const [audience, setAudience] = useState<"team" | "people">(
    current?.audience ?? "team",
  );
  const [emails, setEmails] = useState((current?.people ?? []).join(", "));
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () => new Set(current?.teams ?? []),
  );
  // Published to before there were teams. Kept as they are: shown, sent back, never typed.
  const groups = current?.groups ?? [];
  const toggle = (teamId: string) =>
    setChosen((previous) => {
      const next = new Set(previous);
      if (!next.delete(teamId)) next.add(teamId);
      return next;
    });
  return (
    <FormDialog
      description="Only the people and teams you publish it to can use it. You can unpublish at any time."
      error={publish.error?.message}
      onClose={onClose}
      onSubmit={() => {
        const named = audience === "people";
        return publish.mutateAsync({
          botId,
          audience,
          emails: named ? list(emails) : [],
          groups: named ? groups : [],
          teams: named ? [...chosen] : [],
        });
      }}
      pending={publish.isPending}
      pendingLabel="Publishing…"
      submitLabel={current ? "Update" : "Publish"}
      title={current ? "Who It Is Published To" : "Publish Bot"}
    >
      {/* Two answers, so both are on show: a list that opens would hide one behind a press. */}
      <SegmentedTabs
        aria-label="Published to"
        className="w-full"
        onValueChange={setAudience}
        options={AUDIENCES}
        value={audience}
      />
      {audience === "people" ? (
        <FieldGroup>
          {/*
           * A `fieldset` because that is what a group of tickboxes is, named by the heading above
           * it. `min-w-0` undoes the min-content floor a fieldset brings, which a long team name
           * would push the dialog out to.
           */}
          <fieldset
            aria-labelledby={`${formId}-teams`}
            className="flex min-w-0 flex-col gap-2"
          >
            <p
              className="font-medium text-sm leading-none"
              id={`${formId}-teams`}
            >
              Teams
            </p>
            {teams.isPending ? (
              <RowsShimmer label="Loading teams" media="none" rows={2} />
            ) : teams.error ? (
              <InlineError
                className="mt-0"
                onRetry={() => void teams.refetch()}
                retrying={teams.isFetching}
              >
                Couldn't load the teams.
              </InlineError>
            ) : teams.data.teams.length === 0 ? (
              <p className="text-pretty text-muted-foreground text-sm">
                There are no teams yet. An admin creates them on the Teams page.
              </p>
            ) : (
              <div className="max-h-48 space-y-2 overflow-y-auto">
                {teams.data.teams.map((team) => (
                  // A long name wraps under itself: cut short, two teams could read alike.
                  <div className="flex items-start gap-2" key={team.id}>
                    <Checkbox
                      checked={chosen.has(team.id)}
                      className="mt-0.5"
                      id={`${formId}-team-${team.id}`}
                      onCheckedChange={() => toggle(team.id)}
                    />
                    <label
                      className="min-w-0 break-words text-sm"
                      htmlFor={`${formId}-team-${team.id}`}
                    >
                      {team.name}
                    </label>
                  </div>
                ))}
              </div>
            )}
          </fieldset>
          <Field>
            <FieldLabel htmlFor={`${formId}-people`}>
              People, by email
            </FieldLabel>
            <Input
              className="h-10"
              id={`${formId}-people`}
              onChange={(event) => setEmails(event.target.value)}
              placeholder="Comma separated"
              value={emails}
            />
          </Field>
          {groups.length > 0 ? (
            <Field>
              <p className="font-medium text-sm leading-none">
                Directory groups
              </p>
              <FieldDescription>
                It stays published to {groups.join(", ")}. To reach more people,
                choose a team.
              </FieldDescription>
            </Field>
          ) : null}
        </FieldGroup>
      ) : null}
      <SharedAppNotice botId={botId} reason="publish" />
    </FormDialog>
  );
}

/** What an assignment is called: everyone, a team by its name, or a directory group by its own. */
function assignmentName(
  value: string,
  teams: readonly TeamSummary[] | undefined,
): string {
  if (value === EVERYONE) return EVERYONE_WORDS;
  const teamId = teamOfValue(value);
  if (teamId === null) return `Group ${value}`;
  return teamName(teams, teamId) ?? "A team that was deleted";
}

/**
 * Who an admin has pinned this Bot for: one row each with a Remove, and a row that opens a dialog
 * to add one.
 */
function Assignments({
  bot,
  teams,
}: {
  bot: TeamBot;
  teams: readonly TeamSummary[] | undefined;
}) {
  const remove = useMutation(assignTeamBotMutationOptions(queryClient));
  const [assigning, setAssigning] = useState(false);
  const assigned = bot.assignedGroups ?? [];
  return (
    <>
      {remove.error ? <InlineError>{remove.error.message}</InlineError> : null}
      <BotRows>
        {assigned.map((value) => {
          const name = assignmentName(value, teams);
          return (
            <Fragment key={value}>
              <Item size="sm">
                <ItemMedia variant="icon">
                  {value === EVERYONE ? <IconUsers /> : <IconUsersGroup />}
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{name}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Button
                    aria-label={`Remove ${name}`}
                    disabled={remove.isPending}
                    onClick={() =>
                      remove.mutate({
                        botId: bot.botId,
                        group: value,
                        remove: true,
                      })
                    }
                    size="sm"
                    variant="ghost"
                  >
                    Remove
                  </Button>
                </ItemActions>
              </Item>
              <Separator />
            </Fragment>
          );
        })}
        <Item
          render={<button onClick={() => setAssigning(true)} type="button" />}
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconPlus />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Assign to a team or everyone</ItemTitle>
            {/* The empty state, said in the row that fixes it rather than in a box above it. */}
            {assigned.length === 0 ? (
              <ItemDescription>Not assigned to anyone yet.</ItemDescription>
            ) : null}
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </BotRows>
      {assigning ? (
        <AssignDialog
          bot={bot}
          onClose={() => setAssigning(false)}
          teams={teams ?? []}
        />
      ) : null}
    </>
  );
}

/** One team to pin this Bot for, or everyone in the organization. What it already has is left out. */
function AssignDialog({
  bot,
  teams,
  onClose,
}: {
  bot: TeamBot;
  teams: readonly TeamSummary[];
  onClose: () => void;
}) {
  const formId = useId();
  const assign = useMutation(assignTeamBotMutationOptions(queryClient));
  const taken = new Set(bot.assignedGroups ?? []);
  const choices: Record<string, string> = Object.fromEntries(
    [
      [EVERYONE, EVERYONE_WORDS] as const,
      ...teams.map((team) => [teamValue(team.id), team.name] as const),
    ].filter(([value]) => !taken.has(value)),
  );
  const [group, setGroup] = useState<string | null>(null);
  return (
    <FormDialog
      description="It's pinned at the top of their Bots list, and they can't hide it."
      disabled={group === null}
      error={assign.error?.message}
      onClose={onClose}
      onSubmit={() =>
        group === null
          ? undefined
          : assign.mutateAsync({ botId: bot.botId, group })
      }
      pending={assign.isPending}
      pendingLabel="Assigning…"
      submitLabel="Assign"
      title={`Assign ${bot.name}`}
    >
      <Field>
        <FieldLabel htmlFor={`${formId}-group`}>Assign to</FieldLabel>
        <Select
          items={choices}
          onValueChange={(value) => setGroup(String(value))}
          value={group}
        >
          <SelectTrigger className="h-10 w-full" id={`${formId}-group`}>
            <SelectValue placeholder="Choose a team or everyone" />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(choices).map(([value, name]) => (
              <SelectItem key={value} value={value}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </FormDialog>
  );
}

/** Compact dialog wrapper around `SharingSections` opened from the Bot sidebar's Share button. */
export function BotShareDialog({
  agent,
  open,
  onOpenChange,
}: {
  agent: AgentProfile;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Share {agent.name}</DialogTitle>
          <DialogDescription>
            Publish this Bot to your team or copy its link.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="max-h-[70vh] gap-5 overflow-y-auto pt-1">
          {open ? <SharingSections agent={agent} /> : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
