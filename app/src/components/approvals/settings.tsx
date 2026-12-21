import {
  IconChecklist,
  IconEyeCheck,
  IconHandStop,
  IconTerminal2,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useId, useState } from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { GlassSwitch } from "@/components/liquid";
import { GroupedListSkeleton } from "@/components/skeletons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  approvalInboxOptions,
  approvalPreferencesMutationOptions,
  createApprovalRuleMutationOptions,
  revokeApprovalRuleMutationOptions,
  ruleCoversBot,
  updateApprovalRuleMutationOptions,
} from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import {
  ALWAYS_ASKS,
  ASK_FIRST_DESCRIPTION,
  ASK_FIRST_TITLE,
  HANDED_TO_YOU,
} from "./ask-first-copy";
import {
  HOST_LABELS,
  LabelSelect,
  RuleForm,
  RuleRow,
  SELECT_ACTIONS,
} from "./rules";

/**
 * A long section description cut to three lines behind "Read more", so the first control is not
 * pushed below the fold on a phone. The whole text stays in the page for a screen reader.
 */
function ReadMore({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <span className={open ? "block" : "line-clamp-3"} id={id}>
        {children}
      </span>
      <button
        aria-controls={id}
        aria-expanded={open}
        className="mt-1 rounded-xs font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
        onClick={() => setOpen((prior) => !prior)}
        type="button"
      >
        {open ? "Show less" : "Read more"}
      </button>
    </>
  );
}

/**
 * What always asks, whatever the settings say (server/src/approvals/policy.ts), in the same words as
 * onboarding's Welcome (ask-first-copy.ts). A Bot's own workspace is left out of what always asks on
 * purpose: deleting a file there is an ordinary change, as the last sentence says. Drawn while the
 * settings load too, so the rows land under it without the section moving.
 */
function BeforeABotActsDescription() {
  return (
    <ReadMore>
      {ALWAYS_ASKS} They also ask before every edit or command in a folder on
      your own computer. {HANDED_TO_YOU} Bots can create, edit, and delete files
      in their own workspace without asking, unless your settings or rules say
      so.
    </ReadMore>
  );
}

const BEFORE_A_BOT_ACTS = "Before a Bot acts";

/**
 * The person's own approval settings: whether their Bots ask before changing things, and the rules
 * that apply to every one of their Bots. Team rules are listed so the person can see them, locked;
 * administrators change them in Admin → Approvals. Rules for a single Bot are on that Bot's page.
 */
export function ApprovalSettings() {
  const inbox = useQuery(approvalInboxOptions());
  const me = useQuery(currentUserQueryOptions()).data;
  // The personal edition has no team for team settings to govern, so no team rules to point at.
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const agents = useQuery(agentListQueryOptions());
  const hiddenAgents = useQuery(agentListQueryOptions(true));
  const preferences = useMutation(
    approvalPreferencesMutationOptions(queryClient),
  );
  const addRule = useMutation(createApprovalRuleMutationOptions(queryClient));
  const changeRule = useMutation(
    updateApprovalRuleMutationOptions(queryClient),
  );
  const revoke = useMutation(revokeApprovalRuleMutationOptions(queryClient));
  const error =
    inbox.error ?? preferences.error ?? changeRule.error ?? revoke.error;
  if (inbox.isPending && !error) {
    return (
      <PageSection
        description={<BeforeABotActsDescription />}
        title={BEFORE_A_BOT_ACTS}
      >
        <GroupedListSkeleton
          label="Loading your approval settings"
          rows={3}
          trailing="switch"
        />
      </PageSection>
    );
  }
  const enforced = inbox.data?.team?.enforceAutoReview ?? false;
  const rulesOff = inbox.data?.team?.customRulesEnabled === false;
  const everyBot = (inbox.data?.rules ?? []).filter(
    (rule) => rule.botId === "*",
  );
  /*
   * Rules that name no Bot this person can open — a Bot since deleted, or a name typed where an id
   * belonged. They are still enforced, so they are listed here where they can be removed.
   */
  const reachable = [...(agents.data ?? []), ...(hiddenAgents.data ?? [])];
  const otherBots = (inbox.data?.rules ?? []).filter(
    (rule) =>
      rule.botId !== "*" &&
      (agents.data === undefined ||
        !reachable.some((agent) => ruleCoversBot(rule.botId, agent.id))),
  );
  const teamRules = inbox.data?.teamRules ?? [];
  const canAdd = Boolean(inbox.data?.preferences) && !rulesOff;
  const saved = teamRules.length + everyBot.length;

  return (
    <>
      {error ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}
      {isOrganizationAdmin(me?.role) && !personal ? (
        <p className="mt-6 text-muted-foreground text-sm">
          Organization settings and shared account requests are in{" "}
          <Link
            className="underline underline-offset-4 rounded-xs outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
            to="/admin/approvals"
          >
            Admin → Approvals
          </Link>
          .
        </p>
      ) : null}
      <PageSection
        description={<BeforeABotActsDescription />}
        title={BEFORE_A_BOT_ACTS}
      >
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconHandStop />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{ASK_FIRST_TITLE}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {ASK_FIRST_DESCRIPTION}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <GlassSwitch
                aria-label={ASK_FIRST_TITLE}
                checked={inbox.data?.enabled ?? false}
                disabled={inbox.isLoading || preferences.isPending}
                onCheckedChange={(enabled) => preferences.mutate({ enabled })}
              />
            </ItemActions>
          </Item>
          {inbox.data?.preferences ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconEyeCheck />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle id="auto-review-title">Auto-review</ItemTitle>
                  <ItemDescription
                    className="line-clamp-none"
                    id="auto-review-description"
                  >
                    {enforced ? "An admin requires this. " : ""}
                    Before a Bot does something that could affect your accounts
                    or share information, Supabots checks it against your
                    request and your rules. If it can't tell, it asks you.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <GlassSwitch
                    // Named by its title alone and described by the sentence beside it, so the name
                    // stays short however long the description grows.
                    aria-describedby="auto-review-description"
                    aria-labelledby="auto-review-title"
                    checked={enforced || inbox.data.preferences.autoReview}
                    disabled={enforced || preferences.isPending}
                    onCheckedChange={(autoReview) =>
                      preferences.mutate({ autoReview })
                    }
                  />
                </ItemActions>
              </Item>
              <Separator />
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconTerminal2 />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>Commands on your computer</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {inbox.data.hostCommands &&
                    inbox.data.hostCommands !==
                      inbox.data.preferences.hostCommands
                      ? `An admin limits this to "${HOST_LABELS[inbox.data.hostCommands]}". `
                      : ""}
                    The Supabots desktop app still shows you each command before
                    it runs.
                  </ItemDescription>
                </ItemContent>
                <ItemActions className={SELECT_ACTIONS}>
                  <LabelSelect
                    disabled={preferences.isPending}
                    label="Commands on your computer"
                    labels={HOST_LABELS}
                    onChange={(hostCommands) =>
                      preferences.mutate({ hostCommands })
                    }
                    value={inbox.data.preferences.hostCommands}
                  />
                </ItemActions>
              </Item>
            </>
          ) : null}
        </PageRows>
      </PageSection>
      <PageSection
        description={
          <>
            The strictest matching rule wins. An "ask" rule beats an "allow"
            rule.{personal ? " " : " Organization rules are locked. "}Rules for
            one Bot are on{" "}
            <Link
              className="underline underline-offset-4 rounded-xs outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
              to="/bots"
            >
              that Bot's page
            </Link>
            .
            {rulesOff
              ? " An admin has turned off personal rules. Yours are kept but don't apply."
              : ""}
          </>
        }
        title="Rules for every Bot"
      >
        {saved === 0 && !canAdd ? (
          <PageEmpty icon={IconChecklist} title="No rules yet" />
        ) : null}
        {saved > 0 || canAdd ? (
          <PageRows>
            {teamRules.map((rule, index) => (
              <Fragment key={rule.id}>
                {index > 0 ? <Separator /> : null}
                <RuleRow
                  disabled
                  locked
                  onChange={() => {}}
                  onRevoke={() => {}}
                  rule={rule}
                  team
                />
              </Fragment>
            ))}
            {everyBot.map((rule, index) => (
              <Fragment key={rule.id}>
                {teamRules.length + index > 0 ? <Separator /> : null}
                <RuleRow
                  disabled={revoke.isPending || changeRule.isPending}
                  locked={rulesOff}
                  onChange={(behaviour) =>
                    changeRule.mutate({ id: rule.id, behaviour })
                  }
                  onRevoke={() => revoke.mutate(rule.id)}
                  rule={rule}
                />
              </Fragment>
            ))}
            {canAdd ? (
              <>
                {saved > 0 ? <Separator /> : null}
                <RuleForm
                  botField={false}
                  description={
                    saved === 0
                      ? "No rules yet. Add a tool or app, and what a Bot does before using it."
                      : undefined
                  }
                  label="Add a rule"
                  save={addRule}
                />
              </>
            ) : null}
          </PageRows>
        ) : null}
      </PageSection>
      {agents.data !== undefined && otherBots.length > 0 ? (
        <PageSection
          description="These don't match a Bot you can open. They still apply to any Bot they match. Remove the ones you don't want."
          title="Rules for other Bots"
        >
          <PageRows>
            {otherBots.map((rule, index) => (
              <Fragment key={rule.id}>
                {index > 0 ? <Separator /> : null}
                <RuleRow
                  disabled={revoke.isPending || changeRule.isPending}
                  locked={rulesOff}
                  onChange={(behaviour) =>
                    changeRule.mutate({ id: rule.id, behaviour })
                  }
                  onRevoke={() => revoke.mutate(rule.id)}
                  rule={rule}
                />
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
    </>
  );
}
