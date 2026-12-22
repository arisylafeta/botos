import { IconShieldOff, IconTrash } from "@tabler/icons-react";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  DescribeRule,
  type WrittenRule,
} from "@/components/boundaries/describe-rule";
import { DryRunChanges } from "@/components/boundaries/dry-run-changes";
import {
  BoundariesNotSetUp,
  boundariesNotSetUp,
  InsetNotice,
  ReadFailure,
} from "@/components/boundaries/inset";
import { RulePreview } from "@/components/boundaries/rule-preview";
import { RuleReading } from "@/components/boundaries/rule-reading";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageCard,
  PageEmpty,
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
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Textarea } from "@/components/ui/textarea";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import {
  ruleLabel,
  withoutRule,
  withRuleReplaced,
} from "@/lib/boundaries/rules";
import { saveActionPolicyMutationOptions } from "@/lib/computers/mutations";
import {
  type ActionPolicy,
  actionPolicyQueryOptions,
  policyDryRunQueryOptions,
} from "@/lib/computers/queries";
import { requireWorkspaceAdmin } from "@/lib/settings/admin-guard";
import { cn } from "@/lib/utils";

/** How long the rule has to rest before it is replayed, as on Add rule. */
const PREVIEW_DELAY_MS = 400;

export const Route = createFileRoute("/_authed/settings/boundaries_/$index")({
  beforeLoad: ({ context }) => requireWorkspaceAdmin(context.queryClient),
  component: RuleRoute,
});

function RuleRoute() {
  return (
    <BotListScopeProvider scope="organization">
      <RulePage />
    </BotListScopeProvider>
  );
}

const BACK = {
  label: "Boundaries",
  linkProps: { to: "/settings/boundaries" as const },
};

/**
 * One rule: what it is called, what it is made of, and what it has stopped lately.
 *
 * Addressed by position because a rule has no id of its own, only its text. A position that no
 * longer holds a rule, because it was removed elsewhere, says so rather than showing a neighbour.
 */
function RulePage() {
  const { index } = Route.useParams();
  const stored = useQuery(actionPolicyQueryOptions());
  const policy = stored.data;
  const rule = policy?.deny[Number(index)];

  if (!policy) {
    return (
      <PageShell backButton={BACK} title="Rule">
        {boundariesNotSetUp(stored.error) ? (
          <BoundariesNotSetUp />
        ) : stored.error ? (
          <ReadFailure
            onRetry={() => void stored.refetch()}
            retrying={stored.isRefetching}
          >
            {stored.error.message}
          </ReadFailure>
        ) : (
          // The rule's card: the box to describe it in, then the rule itself.
          <Loading
            className={cn(surface.card, "flex flex-col gap-3 p-4 md:p-5")}
            label="Loading the rule"
          >
            <ShimmerText w={120} />
            <ShimmerBar h={96} radius={8} />
            <ShimmerText w={48} />
            <ShimmerBar h={96} radius={8} />
          </Loading>
        )}
      </PageShell>
    );
  }
  if (rule === undefined) {
    return (
      <PageShell backButton={BACK} title="Rule">
        <PageEmpty
          action={
            <Button
              render={(props) => <Link {...props} to="/settings/boundaries" />}
              size="sm"
              variant="secondary"
            >
              See all rules
            </Button>
          }
          icon={IconShieldOff}
          title="This rule isn't in place anymore"
        >
          It may have been removed.
        </PageEmpty>
      </PageShell>
    );
  }
  // Keyed by the rule, so a saved change starts the editor and its preview afresh from what is stored.
  return <RuleDetail key={rule} policy={policy} rule={rule} />;
}

function RuleDetail({ policy, rule }: { policy: ActionPolicy; rule: string }) {
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const savePolicy = useMutation(saveActionPolicyMutationOptions(queryClient));
  const { confirm, dialog } = useConfirm();
  const label = ruleLabel(policy, rule);

  /*
   * What this rule has stopped, read as the difference it makes: the policy without it, replayed
   * over recent actions, would have allowed exactly the ones it stopped. A Bot's computer actions
   * and its app calls alike, so a rule about an app shows the calls it stopped.
   */
  const reach = useQuery(policyDryRunQueryOptions(withoutRule(policy, rule)));

  /* Asked first, in the glass alert: the rule and its name go together and are not kept anywhere. */
  const remove = async () => {
    savePolicy.reset();
    const agreed = await confirm({
      title: `Remove “${label.name}”?`,
      description: "Every Bot can do this again from its next action.",
      confirmLabel: "Remove",
    });
    if (!agreed) return;
    savePolicy.mutate(withoutRule(policy, rule), {
      onSuccess: () => void navigate({ to: "/settings/boundaries" }),
    });
  };

  return (
    <PageShell
      backButton={BACK}
      description={label.description || undefined}
      title={label.name}
    >
      {policy.mode === "dry-run" ? (
        <InlineNotice tone="warning">
          Trial mode is on, so this rule records matching actions without
          stopping them.
        </InlineNotice>
      ) : null}

      <PageSection
        description="Written in CEL. It is checked before every action a Bot takes."
        title="Rule"
      >
        <RuleEditor policy={policy} rule={rule} />
      </PageSection>

      <PageSection title="Recently stopped">
        {reach.isPending ? (
          <LoadingRows label="Loading recent actions" rows={2} />
        ) : reach.error ? (
          <InlineNotice
            className="mt-3"
            onRetry={() => void reach.refetch()}
            retrying={reach.isRefetching}
          >
            {reach.error.message}
          </InlineNotice>
        ) : reach.data.scanned === 0 ? (
          <p className="mt-1 text-muted-foreground text-sm leading-relaxed">
            No recorded actions yet. What this rule stops will show here once
            Bots have acted.
          </p>
        ) : (
          <>
            <p className="mt-1 mb-3 text-muted-foreground text-sm leading-relaxed">
              {reach.data.wouldAllow === 0
                ? `It stopped none of the last ${reach.data.scanned} recorded actions.`
                : `It stopped ${reach.data.wouldAllow} of the last ${reach.data.scanned} recorded actions.`}
            </p>
            <DryRunChanges
              changes={reach.data.changes.filter(
                (change) => change.would === "allowed",
              )}
              surface="card"
              total={reach.data.wouldAllow}
              verdict="Stopped"
            />
          </>
        )}
      </PageSection>

      {/* No heading: the row names itself, and the gap above sets it apart from the rule's own. */}
      <PageSection>
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconTrash />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Remove this rule</ItemTitle>
              <ItemDescription className="line-clamp-none">
                Bots can do this again from their next action.
              </ItemDescription>
            </ItemContent>
            <ItemActions className="max-sm:basis-full max-sm:pl-11">
              <Button
                aria-busy={savePolicy.isPending}
                disabled={savePolicy.isPending}
                onClick={() => void remove()}
                size="sm"
                variant="destructive"
              >
                {savePolicy.isPending ? "Removing…" : "Remove rule"}
              </Button>
            </ItemActions>
          </Item>
        </PageRows>
        {savePolicy.error ? (
          <InlineNotice className="mt-3">
            {savePolicy.error.message}
          </InlineNotice>
        ) : null}
      </PageSection>

      {dialog}
    </PageShell>
  );
}

/**
 * The rule, editable in CEL or rewritten from a description, and saved only by Save rule.
 *
 * A changed rule is replayed on its own as it rests, as Add rule replays a new one, so what the new
 * version would have stopped sits right above what the rule in force has stopped. Saved, it takes
 * the old rule's place and name.
 */
function RuleEditor({ policy, rule }: { policy: ActionPolicy; rule: string }) {
  const queryClient = useQueryClient();
  const savePolicy = useMutation(saveActionPolicyMutationOptions(queryClient));
  const [draft, setDraft] = useState(rule);
  const [written, setWritten] = useState<WrittenRule | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const trimmed = draft.trim();
  const changed = trimmed !== rule;
  const duplicate = changed && policy.deny.includes(trimmed);
  // The model's rule, unedited, that the compiler refused: its error is already under the rule.
  const broken = Boolean(
    written && !written.compile.ok && written.rule.trim() === trimmed,
  );
  const ready = changed && Boolean(trimmed) && !duplicate && !broken;

  const [settled, setSettled] = useState(rule);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(trimmed), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [trimmed]);
  const candidate: ActionPolicy | null =
    settled && settled !== rule && !policy.deny.includes(settled) && !broken
      ? { mode: policy.mode, deny: [settled], allow: ["true"] }
      : null;
  const preview = useQuery({
    ...policyDryRunQueryOptions(
      candidate ?? { mode: "enforce", deny: [], allow: [] },
    ),
    enabled: candidate !== null,
    placeholderData: keepPreviousData,
  });

  /* The model's rule goes into the CEL field, where the preview picks it up as it would any edit. */
  const takeWritten = (next: WrittenRule) => {
    setWritten(next);
    setDraft(next.rule);
  };

  const reset = () => {
    setDraft(rule);
    setWritten(null);
    setProblem(null);
  };

  const save = () => {
    if (!ready) return;
    setProblem(null);
    savePolicy.mutate(
      {
        ...withRuleReplaced(policy, rule, trimmed),
        ...(written
          ? { authoring: { source: "english" as const, text: written.text } }
          : {}),
      },
      { onError: (thrown: Error) => setProblem(thrown.message) },
    );
  };

  return (
    <form
      className="mt-3"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <PageCard
        footer={
          changed ? (
            <>
              <Button
                className="h-10 px-4"
                onClick={reset}
                type="button"
                variant="outline"
              >
                Cancel
              </Button>
              <PrimaryButton
                disabled={!ready || savePolicy.isPending}
                size="md"
                type="submit"
              >
                {savePolicy.isPending ? "Saving…" : "Save rule"}
              </PrimaryButton>
            </>
          ) : undefined
        }
      >
        <FieldGroup>
          <DescribeRule onWritten={takeWritten} />
          <Field>
            <FieldLabel htmlFor="rule-expression">Rule</FieldLabel>
            <Textarea
              autoCapitalize="off"
              autoCorrect="off"
              className="min-h-24 font-mono text-xs leading-relaxed md:text-xs"
              id="rule-expression"
              onChange={(event) => setDraft(event.target.value)}
              spellCheck={false}
              value={draft}
            />
            {duplicate ? (
              <p className="text-destructive text-sm">
                This rule is already in place.
              </p>
            ) : null}
            {written ? <RuleReading rule={draft} written={written} /> : null}
          </Field>
          {changed && candidate && !duplicate ? (
            <RulePreview preview={preview} />
          ) : null}
        </FieldGroup>

        {/* A save refused for the reason the preview already gives says nothing twice. */}
        {problem && problem !== preview.error?.message ? (
          <InsetNotice className="mt-5">{problem}</InsetNotice>
        ) : null}
      </PageCard>
    </form>
  );
}
