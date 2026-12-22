import { IconListCheck, IconTrash } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { GuidanceBacktestField } from "@/components/approvals/guidance-backtest";
import {
  COMPOSER_TEXTAREA,
  ComposerField,
} from "@/components/boundaries/describe-rule";
import { InsetNotice } from "@/components/boundaries/inset";
import { ReadingStatus } from "@/components/boundaries/rule-reading";
import { TeamPage, YourOwnApprovals } from "@/components/edition/for-a-team";
import {
  PageCard,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  Loading,
  PrimaryButton,
  ShimmerBar,
  ShimmerText,
  useConfirm,
} from "@/components/liquid";
import { InlineNotice, surface } from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Textarea } from "@/components/ui/textarea";
import {
  backtestReviewerGuidance,
  checkReviewerGuidance,
  GUIDANCE_LIMIT,
  type GuidanceReading,
} from "@/lib/reviewer-guidance/check";
import {
  removeReviewerGuidanceMutationOptions,
  saveReviewerGuidanceMutationOptions,
} from "@/lib/reviewer-guidance/mutations";
import {
  guidanceBacktestPreviewQueryOptions,
  reviewerGuidanceQueryOptions,
} from "@/lib/reviewer-guidance/queries";
import { requireWorkspaceAdmin } from "@/lib/settings/admin-guard";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/settings/approvals_/guidance")({
  beforeLoad: ({ context }) => requireWorkspaceAdmin(context.queryClient),
  component: ReviewerGuidancePageInEveryEdition,
});

const BACK = {
  label: "Approvals",
  linkProps: { to: "/settings/approvals" as const },
};

/**
 * Guidance for auto-review, in the admin's words, with the describe screen's pattern: write it, check
 * it, test it on recent decisions, then save it.
 *
 * Check hands the words to a call that sees nothing else, which says what they change and whether they
 * read as guidance at all. The replay costs one model call a request, so it runs only when the admin
 * presses for it, after being told how many. Save reads the words again on the server, and only
 * guidance that still reads as guidance is saved, on the trail, with the words.
 */
function ReviewerGuidancePage() {
  const navigate = Route.useNavigate();
  const saved = useQuery(reviewerGuidanceQueryOptions());
  const preview = useQuery(guidanceBacktestPreviewQueryOptions());
  const save = useMutation(saveReviewerGuidanceMutationOptions(queryClient));
  const remove = useMutation(
    removeReviewerGuidanceMutationOptions(queryClient),
  );
  const check = useMutation({ mutationFn: checkReviewerGuidance });
  const backtest = useMutation({ mutationFn: backtestReviewerGuidance });
  /* Null until the admin types, so the saved guidance shows once it has loaded. */
  const [draft, setDraft] = useState<string | null>(null);
  const [checked, setChecked] = useState<{
    text: string;
    reading: GuidanceReading;
  } | null>(null);

  const text = (draft ?? saved.data ?? "").trim();
  const passed =
    checked !== null && checked.text === text && checked.reading.check.ok;
  const unchanged = text === (saved.data ?? "");
  const ready = passed && !unchanged;
  const { confirm, dialog } = useConfirm();
  const back = () => void navigate({ to: "/settings/approvals" });

  /* Asked first, in the glass alert: the words are gone once removed. */
  const removeGuidance = async () => {
    remove.reset();
    const agreed = await confirm({
      title: "Remove the guidance?",
      description:
        "The reviewer goes back to its own instructions from the next action it checks.",
      confirmLabel: "Remove",
    });
    if (agreed) remove.mutate(undefined, { onSuccess: back });
  };

  const runCheck = () => {
    if (!text || check.isPending) return;
    save.reset();
    check.mutate(text, {
      onSuccess: (reading) => setChecked({ text, reading }),
    });
  };

  return (
    <PageShell
      backButton={BACK}
      info={
        <>
          <p>
            Tell the reviewer what your organization needs a person for, or what
            is routine. It reads your guidance with every action it checks.
            Nothing changes until you save.
          </p>
          <p className="mt-2">
            Built-in safety always comes first. Deleting, sending, sharing,
            posting, paying and changing account settings ask first. Changing a
            password on a website is always left to the person. Guidance can't
            change that.
          </p>
        </>
      }
      title="Guidance for auto-review"
    >
      {saved.isPending ? (
        // The card the form will be: a label, the box and the buttons, so nothing moves when it lands.
        <Loading
          className={cn(surface.card, "flex flex-col gap-3 p-4 md:p-5")}
          label="Loading the guidance"
        >
          <ShimmerText w={96} />
          <ShimmerText w="70%" />
          <ShimmerBar h={120} radius={8} />
          <div className="mt-3 flex justify-end gap-2">
            <ShimmerBar h={40} round w={84} />
            <ShimmerBar h={40} round w={132} />
          </div>
        </Loading>
      ) : saved.error ? (
        <InlineNotice
          onRetry={() => void saved.refetch()}
          retrying={saved.isRefetching}
          title="Couldn't load the guidance"
        >
          {saved.error.message}
        </InlineNotice>
      ) : (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) save.mutate(text, { onSuccess: back });
          }}
        >
          <PageCard
            footer={
              <>
                <Button
                  className="h-10 px-4"
                  render={(props) => (
                    <Link {...props} to="/settings/approvals" />
                  )}
                  variant="outline"
                >
                  Cancel
                </Button>
                <PrimaryButton
                  disabled={!ready || save.isPending}
                  size="md"
                  type="submit"
                >
                  {save.isPending ? "Saving…" : "Save guidance"}
                </PrimaryButton>
              </>
            }
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="reviewer-guidance">Guidance</FieldLabel>
                <FieldDescription>
                  Write it the way you'd brief a colleague.
                </FieldDescription>
                <ComposerField
                  action={
                    <Button
                      aria-busy={check.isPending}
                      disabled={!text || check.isPending}
                      onClick={runCheck}
                      size="sm"
                      type="button"
                      variant="secondary"
                    >
                      <IconListCheck />
                      {check.isPending ? "Checking…" : "Check guidance"}
                    </Button>
                  }
                  hint="Check it before you save"
                >
                  <Textarea
                    className={cn(COMPOSER_TEXTAREA, "min-h-28")}
                    id="reviewer-guidance"
                    maxLength={GUIDANCE_LIMIT}
                    onChange={(event) => setDraft(event.target.value)}
                    placeholder="Anything that emails someone outside the company needs a person"
                    rows={4}
                    value={draft ?? saved.data ?? ""}
                  />
                </ComposerField>
                {check.error ? (
                  <InsetNotice>{check.error.message}</InsetNotice>
                ) : null}
              </Field>
              {checked ? (
                <ReadingStatus
                  check={checked.reading.check}
                  edited={
                    checked.text !== text
                      ? "You've changed the guidance since it was checked. Check it again before you save."
                      : null
                  }
                  explanation={checked.reading.explanation}
                  failed="Supabots won't save this."
                  heading="What this changes"
                  passed="Reads as guidance. Built-in safety still comes first."
                  warning={null}
                />
              ) : null}
              {passed ? (
                <GuidanceBacktestField
                  preview={preview.data}
                  run={backtest}
                  text={text}
                />
              ) : null}
            </FieldGroup>
            {save.error ? (
              <InsetNotice className="mt-5">{save.error.message}</InsetNotice>
            ) : null}
          </PageCard>
        </form>
      )}
      {saved.data ? (
        // No heading: the row names itself, and the gap above sets it apart from the form.
        <PageSection>
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconTrash />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Remove the guidance</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  The reviewer goes back to its own instructions from the next
                  action it checks.
                </ItemDescription>
              </ItemContent>
              <ItemActions className="max-sm:basis-full max-sm:pl-11">
                <Button
                  aria-busy={remove.isPending}
                  disabled={remove.isPending}
                  onClick={() => void removeGuidance()}
                  size="sm"
                  variant="destructive"
                >
                  {remove.isPending ? "Removing…" : "Remove guidance"}
                </Button>
              </ItemActions>
            </Item>
          </PageRows>
          {remove.error ? (
            <InlineNotice className="mt-3">{remove.error.message}</InlineNotice>
          ) : null}
        </PageSection>
      ) : null}
      {dialog}
    </PageShell>
  );
}

/** The personal edition shows this page's title, and that it applies to a team. */
function ReviewerGuidancePageInEveryEdition() {
  return (
    <TeamPage
      description="Tell the reviewer what your organization needs a person for, or what is routine. It reads your guidance with every action it checks. Nothing changes until you save."
      backButton={BACK}
      more={<YourOwnApprovals />}
      title="Guidance for auto-review"
    >
      <ReviewerGuidancePage />
    </TeamPage>
  );
}
