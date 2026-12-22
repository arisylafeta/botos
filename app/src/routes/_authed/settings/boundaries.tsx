import { IconChevronRight, IconPlus, IconShieldX } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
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
import { PrimaryButton } from "@/components/liquid";
import { InlineNotice } from "@/components/manage/liquid-parts";
import { BoundariesPermissionsTabs } from "@/components/settings/boundaries-tabs";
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
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { ruleLabel } from "@/lib/boundaries/rules";
import { saveActionPolicyMutationOptions } from "@/lib/computers/mutations";
import { actionPolicyQueryOptions } from "@/lib/computers/queries";
import { requireWorkspaceAdmin } from "@/lib/settings/admin-guard";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authed/settings/boundaries")({
  beforeLoad: ({ context }) => requireWorkspaceAdmin(context.queryClient),
  component: BoundariesRoute,
});

function BoundariesRoute() {
  return (
    <BotListScopeProvider scope="organization">
      <BoundariesPage />
    </BotListScopeProvider>
  );
}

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
      <Link to="/settings/boundaries/new">
        <IconPlus aria-hidden="true" className="size-4" />
        Add rule
      </Link>
    </PrimaryButton>
  );

  if (!policy) {
    return (
      <PageShell
        description={DESCRIPTION}
        descriptionAsTooltip
        title="Boundaries & Permissions"
      >
        <div className="mb-2">
          <BoundariesPermissionsTabs active="boundaries" />
        </div>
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
      descriptionAsTooltip
      title="Boundaries & Permissions"
    >
      <div className="mb-2">
        <BoundariesPermissionsTabs active="boundaries" />
      </div>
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
                        to="/settings/boundaries/$index"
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

      <PageSection
        info="Trial mode lets matching actions through and records them in Activity, so you can see what a rule catches before it stops anything. Allow rules are checked after the list above."
        title="How rules apply"
      >
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Trial mode</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {trial
                  ? "On · matches are recorded, not stopped"
                  : "Off · matching actions are stopped"}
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
            render={(props) => <Link {...props} to="/settings/activity" />}
            size="sm"
          >
            <ItemContent>
              <ItemTitle>Stopped actions</ItemTitle>
              <ItemDescription>Filter Activity by Blocked</ItemDescription>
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
            <ItemContent className="min-w-0">
              <ItemTitle>Everything else</ItemTitle>
              <ItemDescription
                className={cn(
                  "line-clamp-none",
                  allowsEverythingElse ? undefined : "font-mono",
                )}
              >
                {allowsEverythingElse
                  ? "Allowed, within each Bot's permissions"
                  : policy.allow.length === 0
                    ? "Refused · nothing else is allowed"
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
