import type { LearningPersonalReview } from "@openbot/shared/learning";
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronRight,
  IconShare,
  IconSparkles,
  IconUserCheck,
  IconVideo,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { LearnedSkillDialog } from "@/components/learning/learned-skill-dialog";
import { ProposalDialog } from "@/components/learning/proposal-dialog";
import { QuietRow } from "@/components/learning/quiet-row";
import { InlineNotice } from "@/components/manage/liquid-parts";
import { GroupedListSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { skillTitle } from "@/lib/learning/display";
import {
  decideSharingMutationOptions,
  reviewPersonProposalMutationOptions,
  savePersonalReviewMutationOptions,
} from "@/lib/learning/mutations";
import {
  learnedSkillQueryOptions,
  learningSettingsQueryOptions,
  peopleProposalsQueryOptions,
  personProposalQueryOptions,
  sharingRequestsQueryOptions,
} from "@/lib/learning/queries";
import { queryClient } from "@/query-client";

const CHOICES: {
  value: LearningPersonalReview;
  title: string;
  description: string;
}[] = [
  {
    value: "admins",
    title: "Admins",
    description:
      "A skill learned from a person's recordings waits for an admin.",
  },
  {
    value: "people",
    title: "Each person, for their own Bots",
    description:
      "Each person approves the skills learned from their own recordings. Those skills reach only that person's Bots until an admin shares them.",
  },
];

/**
 * What a section says when the settings it depends on did not load.
 *
 * The three sections here share one read and sit on one view, so only the first says it as a notice
 * with a way to try again (`onRetry`). The others say it in a line, so one failure is not three
 * banners.
 */
function SettingsError({
  message,
  onRetry,
  retrying,
}: {
  message?: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const said = message ?? "Couldn't load Learning settings.";
  return onRetry ? (
    <InlineNotice className="mt-4" onRetry={onRetry} retrying={retrying}>
      {said}
    </InlineNotice>
  ) : (
    <QuietRow icon={IconAlertTriangle} title={said} />
  );
}

const LABEL = "Who approves skills learned from people's recordings";

/** Admin, Automatic learning: who approves the skills learned from a person's own recordings. */
export function WhoApprovesSection() {
  const [open, setOpen] = useState(false);
  const settings = useQuery(learningSettingsQueryOptions());
  if (settings.isPending)
    return (
      <PageSection title="Approval">
        <LoadingRows label="Loading who approves" rows={1} />
      </PageSection>
    );
  if (settings.error || !settings.data)
    return (
      <PageSection title="Approval">
        <SettingsError message={settings.error?.message} />
      </PageSection>
    );
  const current = settings.data.personalReview ?? "admins";
  return (
    <PageSection title="Approval">
      <PageRows>
        <Item
          className="text-left"
          render={<button onClick={() => setOpen(true)} type="button" />}
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconUserCheck />
          </ItemMedia>
          <ItemContent>
            {/* A long question: on a phone it takes two lines, and reads from the left. */}
            <ItemTitle className="line-clamp-2">{LABEL}</ItemTitle>
            <ItemDescription>
              {CHOICES.find((choice) => choice.value === current)?.title}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
      {open ? (
        <WhoApprovesDialog current={current} onClose={() => setOpen(false)} />
      ) : null}
    </PageSection>
  );
}

function WhoApprovesDialog({
  current,
  onClose,
}: {
  current: LearningPersonalReview;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(current);
  const save = useMutation(savePersonalReviewMutationOptions(queryClient));
  return (
    <Dialog
      // Closing mid-save would unmount the dialog and lose whether it worked.
      onOpenChange={(open) => !open && !save.isPending && onClose()}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{LABEL}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          <PageRows>
            {CHOICES.map((choice, index) => (
              <Fragment key={choice.value}>
                {index > 0 ? <Separator /> : null}
                <Item
                  className="text-left"
                  render={
                    <button
                      aria-pressed={draft === choice.value}
                      onClick={() => setDraft(choice.value)}
                      type="button"
                    />
                  }
                  size="sm"
                  variant="muted"
                >
                  <ItemContent>
                    <ItemTitle>{choice.title}</ItemTitle>
                    <ItemDescription className="line-clamp-none">
                      {choice.description}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {draft === choice.value ? (
                      <IconCheck
                        aria-hidden="true"
                        className="size-4 text-foreground"
                      />
                    ) : null}
                  </ItemActions>
                </Item>
              </Fragment>
            ))}
          </PageRows>
          {save.error ? (
            <InlineNotice className="mt-3">{save.error.message}</InlineNotice>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            disabled={save.isPending}
            onClick={onClose}
            size="sm"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            disabled={save.isPending}
            onClick={() => save.mutate(draft, { onSuccess: onClose })}
            size="sm"
          >
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Admin, Automatic learning: the skills proposed from each person's own recordings, while admins
 * are the ones who approve them. Hidden once each person approves their own.
 */
export function PeopleProposalsSection() {
  const settings = useQuery(learningSettingsQueryOptions());
  const admins = (settings.data?.personalReview ?? "admins") === "admins";
  const people = useQuery({
    ...peopleProposalsQueryOptions(),
    enabled: admins && !settings.isPending && !settings.error,
  });
  const review = useMutation(reviewPersonProposalMutationOptions(queryClient));
  const [open, setOpen] = useState<{
    userId: string;
    containerId: string;
    proposalId: string;
  } | null>(null);
  // Admins approve by default, so the section is drawn while the setting is read.
  if (settings.isPending)
    return (
      <PageSection
        title="From people's recordings"
        description="Approve a skill to publish it to the Bots of the person who taught it."
        descriptionAsTooltip
      >
        <GroupedListSkeleton
          label="Loading skills from people's recordings"
          rows={2}
        />
      </PageSection>
    );
  if (settings.error)
    return (
      <PageSection title="From people's recordings">
        <SettingsError
          message={settings.error.message}
          onRetry={() => void settings.refetch()}
          retrying={settings.isRefetching}
        />
      </PageSection>
    );
  if (!admins) return null;
  const rows = (people.data?.people ?? []).flatMap((person) =>
    (person.proposals ?? [])
      .filter((proposal) => proposal.status === "pending_review")
      .map((proposal) => ({ person, proposal })),
  );
  const unreadable = (people.data?.people ?? []).filter(
    (person) => person.proposals === null,
  );
  return (
    <PageSection
      title="From people's recordings"
      description="Approve a skill to publish it to the Bots of the person who taught it."
      descriptionAsTooltip
    >
      {people.isPending ? (
        <LoadingRows label="Loading skills from people's recordings" rows={2} />
      ) : people.error ? (
        <InlineNotice
          className="mt-4"
          onRetry={() => void people.refetch()}
          retrying={people.isRefetching}
        >
          {people.error.message}
        </InlineNotice>
      ) : (
        <>
          {unreadable.map((person) => (
            <InlineNotice
              className="mt-4"
              key={person.personId}
              onRetry={() => void people.refetch()}
              retrying={people.isRefetching}
            >
              {`Couldn't read ${person.name}'s skills.`}
            </InlineNotice>
          ))}
          {rows.length === 0 ? (
            unreadable.length > 0 ? null : (
              <PageEmpty icon={IconVideo} title="Nothing to review">
                Skills learned from people's recordings appear here when they
                are ready.
              </PageEmpty>
            )
          ) : (
            <PageRows>
              {rows.map(({ person, proposal }, index) => (
                <Fragment key={`${person.personId}:${proposal.id}`}>
                  {index > 0 ? <Separator /> : null}
                  <Item
                    className="text-left"
                    render={
                      <button
                        onClick={() =>
                          setOpen({
                            userId: person.personId,
                            containerId: person.containerId,
                            proposalId: proposal.id,
                          })
                        }
                        type="button"
                      />
                    }
                    size="sm"
                  >
                    <ItemMedia variant="icon">
                      <IconSparkles />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>
                        {skillTitle(proposal.title, proposal.description)}
                      </ItemTitle>
                      <ItemDescription>{person.name}</ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <IconChevronRight className="size-4 text-muted-foreground" />
                    </ItemActions>
                  </Item>
                </Fragment>
              ))}
            </PageRows>
          )}
        </>
      )}
      {open ? (
        <ProposalDialog
          decided={review.data?.status}
          deciding={review.isPending}
          error={review.error}
          load={personProposalQueryOptions(
            open.userId,
            open.containerId,
            open.proposalId,
          )}
          onClose={() => {
            setOpen(null);
            review.reset();
          }}
          onDecide={(decision) => review.mutate({ ...open, decision })}
          publishedNote="Published. Their Bots use it from their next conversation."
        />
      ) : null}
    </PageSection>
  );
}

/**
 * Admin, Automatic learning: people's requests to open a skill they learned to every Bot. Shown
 * while each person approves their own skills, and whenever a request is waiting.
 */
export function SharingRequestsSection() {
  const settings = useQuery(learningSettingsQueryOptions());
  const requests = useQuery(sharingRequestsQueryOptions());
  const decide = useMutation(decideSharingMutationOptions(queryClient));
  const [open, setOpen] = useState<{
    requestId: string;
    userId: string;
    skillName: string;
    requestedAt: string;
  } | null>(null);
  const skill = useQuery({
    ...learnedSkillQueryOptions(
      { kind: "person", userId: open?.userId ?? "" },
      open?.skillName ?? "",
    ),
    enabled: open !== null,
  });
  const rows = requests.data ?? [];
  const people = settings.data?.personalReview === "people";
  /*
   * Hidden unless people approve their own skills or a request waits. While the setting is read,
   * `people` is false, so the section shows only once a waiting request says it will: no
   * placeholder for a section that usually stays hidden (the one above holds the place).
   */
  if (!people && rows.length === 0 && !requests.error && !settings.error)
    return null;
  // After a refused decision the list is read again; its request and stamp, not the ones from opening, are current.
  const current = rows.find(
    (request) =>
      request.personId === open?.userId &&
      request.skillName === open?.skillName,
  );
  const requestedAt = current?.requestedAt ?? open?.requestedAt;
  const requestId = current?.id ?? open?.requestId;
  // Deciding means having seen the skill, and on the version the request is about.
  const cannotDecide =
    decide.isPending || !skill.data || requests.isFetching || !requestedAt;
  const close = () => {
    setOpen(null);
    decide.reset();
  };
  return (
    <PageSection
      title="Sharing requests"
      description="Approve a request to open a skill to every Bot."
      descriptionAsTooltip
    >
      {settings.error ? (
        <SettingsError message={settings.error.message} />
      ) : null}
      {requests.isPending ? (
        <LoadingRows label="Loading sharing requests" rows={1} />
      ) : requests.error ? (
        <InlineNotice
          className="mt-4"
          onRetry={() => void requests.refetch()}
          retrying={requests.isRefetching}
        >
          {requests.error.message}
        </InlineNotice>
      ) : rows.length === 0 ? (
        // The view's second list, so one line: the empty state belongs to the list above it.
        <QuietRow icon={IconShare} title="No requests to share">
          Requests appear here when people send them.
        </QuietRow>
      ) : (
        <PageRows>
          {rows.map((request, index) => (
            <Fragment key={request.id}>
              {index > 0 ? <Separator /> : null}
              <Item
                className="text-left"
                render={
                  <button
                    onClick={() =>
                      setOpen({
                        requestId: request.id,
                        userId: request.personId,
                        skillName: request.skillName,
                        requestedAt: request.requestedAt,
                      })
                    }
                    type="button"
                  />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconShare />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{skillTitle(request.skillName)}</ItemTitle>
                  <ItemDescription>{request.name}</ItemDescription>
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
        footer={
          open ? (
            <>
              <Button
                disabled={cannotDecide}
                onClick={() =>
                  decide.mutate(
                    {
                      requestId: requestId ?? open.requestId,
                      requestedAt: requestedAt ?? open.requestedAt,
                      decision: "decline",
                    },
                    { onSuccess: close },
                  )
                }
                size="sm"
                variant="outline"
              >
                Decline
              </Button>
              <Button
                disabled={cannotDecide}
                onClick={() =>
                  decide.mutate(
                    {
                      requestId: requestId ?? open.requestId,
                      requestedAt: requestedAt ?? open.requestedAt,
                      decision: "approve",
                    },
                    { onSuccess: close },
                  )
                }
                size="sm"
              >
                {decide.isPending ? "Saving…" : "Approve sharing"}
              </Button>
            </>
          ) : undefined
        }
        name={open?.skillName ?? null}
        notice={
          decide.error ? (
            <InlineNotice>{decide.error.message}</InlineNotice>
          ) : undefined
        }
        title={open ? skillTitle(open.skillName) : undefined}
        onClose={close}
        source={{ kind: "person", userId: open?.userId ?? "" }}
      />
    </PageSection>
  );
}
