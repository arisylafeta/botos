import {
  IconBan,
  IconChevronRight,
  IconCircleCheck,
  IconFlask,
  IconListSearch,
  IconPlus,
  IconShieldX,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { PrimaryButton } from "@/components/liquid";
import {
  BoundariesNotSetUp,
  boundariesNotSetUp,
  ReadFailure,
} from "@/components/boundaries/inset";
import { ruleIcon } from "@/components/boundaries/rule-icon";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { InlineNotice } from "@/components/manage/liquid-parts";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { ruleLabel } from "@/lib/boundaries/rules";
import { saveActionPolicyMutationOptions } from "@/lib/computers/mutations";
import { actionPolicyQueryOptions } from "@/lib/computers/queries";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authed/admin/boundaries")({
  component: BoundariesPage,
});

const DESCRIPTION =
  "Define actions that Bots must never take. Supabots checks these rules before a Bot acts on its computer or in a connected app.";

/**
 * The deployment's boundaries, read as a list of things Bots may never do.
 *
 * It used to be one screen that was also the editor: the rule language explained in a paragraph of
 * attribute names, rules shown as raw CEL, and ready-made rules drawn as buttons. Nobody could tell
 * from it what the page was for. Now each rule is a row with a name, adding one is its own screen
 * (`boundaries_.new.tsx`) and a rule opens to what it has stopped (`boundaries_.$index.tsx`).
 */
function BoundariesPage() {
  const queryClient = useQueryClient();
  const stored = useQuery(actionPolicyQueryOptions());
  const savePolicy = useMutation(saveActionPolicyMutationOptions(queryClient));
  /* What the server stored wins once a save lands: it normalises what it keeps. */
  const policy = savePolicy.data ?? stored.data ?? null;

  /* The page's one primary action: in the header over a list, in the empty state when there is none. */
  const addRule = (
    <PrimaryButton size="sm" asChild>
      <Link to="/admin/boundaries/new">
        <IconPlus aria-hidden="true" className="size-4" />
        Add rule
      </Link>
    </PrimaryButton>
  );

  if (!policy) {
    return (
      <PageShell description={DESCRIPTION} title="Boundaries">
        {/* The rows' shape until the policy is known: a rule list that guesses is worse than a wait. */}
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
          <PageSection title="Bots may never">
            <LoadingRows label="Loading rules" rows={3} />
          </PageSection>
        )}
      </PageShell>
    );
  }

  const trial = policy.mode === "dry-run";
  const allowsEverythingElse =
    policy.allow.length === 1 && policy.allow[0] === "true";

  return (
    <PageShell
      action={policy.deny.length === 0 ? undefined : addRule}
      description={DESCRIPTION}
      title="Boundaries"
    >
      <PageSection title="Bots may never">
        {policy.deny.length === 0 ? (
          <PageEmpty action={addRule} icon={IconShieldX} title="No rules yet">
            Bots can do anything their own permissions allow.
          </PageEmpty>
        ) : (
          <PageRows>
            {policy.deny.map((rule, index) => {
              const label = ruleLabel(policy, rule);
              const RuleIcon = ruleIcon(rule);
              return (
                <StaggerItem index={index} key={rule}>
                  <Item
                    render={(props) => (
                      <Link
                        {...props}
                        params={{ index: String(index) }}
                        to="/admin/boundaries/$index"
                      />
                    )}
                    size="sm"
                  >
                    <ItemMedia variant="icon">
                      <RuleIcon />
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      <ItemTitle>{label.name}</ItemTitle>
                      {label.description ? (
                        <ItemDescription>{label.description}</ItemDescription>
                      ) : (
                        // A rule nobody named is still told apart from the next by what it says.
                        <ItemDescription className="line-clamp-1 font-mono">
                          {rule}
                        </ItemDescription>
                      )}
                    </ItemContent>
                    <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </Item>
                  {index !== policy.deny.length - 1 && <Separator />}
                </StaggerItem>
              );
            })}
          </PageRows>
        )}
      </PageSection>

      <PageSection title="How rules apply">
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconFlask />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Trial mode</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {trial
                  ? "On. A matching action goes ahead and is recorded in Activity, so you can see what a rule catches before it stops anything."
                  : "Off. A matching action is stopped, and the Bot is told which rule stopped it."}
              </ItemDescription>
            </ItemContent>
            <ItemActions className="max-sm:self-start max-sm:pt-0.5">
              <Switch
                aria-label="Trial mode"
                checked={trial}
                disabled={savePolicy.isPending}
                onCheckedChange={(checked) =>
                  savePolicy.mutate({
                    ...policy,
                    mode: checked ? "dry-run" : "enforce",
                  })
                }
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item
            render={(props) => <Link {...props} to="/admin/audit" />}
            size="sm"
          >
            <ItemMedia variant="icon">
              <IconListSearch />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Stopped actions</ItemTitle>
              <ItemDescription className="max-sm:line-clamp-none">
                In Activity, choose Blocked to see every action a rule stopped
                and which rule it was.
              </ItemDescription>
            </ItemContent>
            <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </Item>
          <Separator />
          {/*
           * Read-only, and only interesting when it is not the default. Allow rules are checked after
           * the list above and an empty list refuses everything, so a deployment that narrowed them
           * in configuration needs to see that here rather than wonder why every action is refused.
           */}
          <Item size="sm">
            <ItemMedia variant="icon">
              {policy.allow.length === 0 ? <IconBan /> : <IconCircleCheck />}
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle>Everything else</ItemTitle>
              <ItemDescription
                className={cn(
                  "line-clamp-none",
                  allowsEverythingElse ? undefined : "font-mono",
                )}
              >
                {allowsEverythingElse
                  ? "Allowed. A Bot can do anything no rule above stops, within its own permissions."
                  : policy.allow.length === 0
                    ? "Nothing else is allowed. Every action is refused."
                    : `Only what these allow: ${policy.allow.join(" · ")}`}
              </ItemDescription>
            </ItemContent>
          </Item>
        </PageRows>
        {savePolicy.error ? (
          <InlineNotice className="mt-3">
            {savePolicy.error.message}
          </InlineNotice>
        ) : null}
      </PageSection>
    </PageShell>
  );
}
