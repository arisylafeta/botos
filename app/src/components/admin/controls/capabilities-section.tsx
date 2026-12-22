import {
  IconBellRinging,
  IconBox,
  IconBrandSlack,
  IconBrowser,
  IconChecklist,
  IconChevronRight,
  IconDeviceLaptop,
  IconKey,
  IconPlug,
  IconRobot,
  IconSparkles,
  IconTerminal2,
  IconToggleRight,
  IconUsers,
  IconUsersGroup,
  IconWorld,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  InlineNotice,
  StatusPill,
  surface,
} from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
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
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { setCapabilityMutationOptions } from "@/lib/enterprise/mutations";
import type {
  CapabilityKey,
  CapabilitySetting,
  EnterpriseOverview,
} from "@/lib/enterprise/queries";
import { MISSING_TEAM } from "@/lib/teams/names";
import { teamListQueryOptions } from "@/lib/teams/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { ControlsSection } from "./controls-section";

/** The mark beside each permission, so a card of switches is told apart at a glance. */
const CAPABILITY_ICON: Record<
  CapabilityKey,
  React.ComponentType<{ className?: string }>
> = {
  useBots: IconRobot,
  teamBots: IconUsers,
  isolatedComputers: IconBox,
  proactive: IconBellRinging,
  cloudBrowser: IconBrowser,
  cloudNetwork: IconWorld,
  cloudComputer: IconTerminal2,
  localComputer: IconDeviceLaptop,
  slackTeams: IconBrandSlack,
  ownerApps: IconPlug,
  passwordManager: IconKey,
  customRules: IconChecklist,
};

/**
 * The permissions in the three groups an admin thinks of them in. A dozen switches in one card read
 * as one long column; under a heading each, the one somebody came for is found by its subject.
 */
const GROUPS: { title: string; capabilities: CapabilityKey[] }[] = [
  {
    title: "Bots",
    capabilities: ["useBots", "teamBots", "isolatedComputers", "proactive"],
  },
  {
    title: "Computers",
    capabilities: [
      "cloudComputer",
      "cloudBrowser",
      "cloudNetwork",
      "localComputer",
    ],
  },
  {
    title: "Apps and sign-ins",
    capabilities: ["ownerApps", "slackTeams", "passwordManager", "customRules"],
  },
];

/** The server's switches under the headings above; one this file does not know yet goes last. */
function grouped(
  capabilities: CapabilitySetting[],
): { title: string; capabilities: CapabilitySetting[] }[] {
  const known = new Set(GROUPS.flatMap((group) => group.capabilities));
  const groups = GROUPS.map((group) => ({
    title: group.title,
    capabilities: group.capabilities.flatMap((key) =>
      capabilities.filter((capability) => capability.capability === key),
    ),
  }));
  const rest = capabilities.filter(
    (capability) => !known.has(capability.capability),
  );
  if (rest.length > 0) groups.push({ title: "More", capabilities: rest });
  return groups.filter((group) => group.capabilities.length > 0);
}

const overridesOf = (capability: CapabilitySetting) =>
  Object.keys(capability.roles).length +
  Object.keys(capability.teams).length +
  Object.keys(capability.groups).length;

/**
 * Admin, Permissions: what people may do, for the whole organization, in a card for each subject,
 * with the row that opens the overrides for roles and teams.
 */
export function CapabilitiesSection() {
  const [overridesOpen, setOverridesOpen] = useState(false);
  return (
    <ControlsSection loadingRows={4}>
      {({ data, setCapability, saving }) => {
        const overrideCount = data.capabilities.reduce(
          (count, capability) => count + overridesOf(capability),
          0,
        );
        return (
          <>
            {grouped(data.capabilities).map((group, at) => (
              <PageSection
                // The first heading sits where the page's content starts, under the title block.
                className={at === 0 ? "mt-0 md:mt-0" : undefined}
                key={group.title}
                title={group.title}
              >
                <PageRows>
                  {group.capabilities.map((capability, index) => {
                    const effective =
                      capability.organization ?? capability.default;
                    const Icon =
                      CAPABILITY_ICON[capability.capability] ?? IconToggleRight;
                    const overrides = overridesOf(capability);
                    return (
                      <Fragment key={capability.capability}>
                        {index > 0 ? <Separator /> : null}
                        <Item size="sm">
                          <ItemMedia variant="icon">
                            <Icon />
                          </ItemMedia>
                          <ItemContent>
                            <ItemTitle>{capability.title}</ItemTitle>
                            <ItemDescription className="max-sm:line-clamp-none">
                              {effective
                                ? capability.description
                                : "Off for everybody, unless a role or team turns it on."}
                            </ItemDescription>
                          </ItemContent>
                          {/* On a phone the switch sits on its label's line, above the sentence. */}
                          <ItemActions className="max-sm:self-start max-sm:pt-0.5">
                            {/* A role or team that differs is said on the row, and opens the overrides. */}
                            {overrides > 0 ? (
                              <button
                                aria-label={`${overrides} ${overrides === 1 ? "exception" : "exceptions"} for ${capability.title}`}
                                className={cn(
                                  surface.focus,
                                  "rounded-full max-sm:hidden",
                                )}
                                onClick={() => setOverridesOpen(true)}
                                type="button"
                              >
                                <StatusPill tone="accent">
                                  {overrides}{" "}
                                  {overrides === 1 ? "exception" : "exceptions"}
                                </StatusPill>
                              </button>
                            ) : null}
                            <Switch
                              aria-label={capability.title}
                              checked={effective}
                              disabled={saving}
                              onCheckedChange={(checked) =>
                                setCapability(capability.capability, checked)
                              }
                            />
                          </ItemActions>
                        </Item>
                      </Fragment>
                    );
                  })}
                </PageRows>
              </PageSection>
            ))}
            <PageSection title="Exceptions">
              <PageRows>
                <Item
                  render={
                    <button
                      onClick={() => setOverridesOpen(true)}
                      type="button"
                    />
                  }
                  size="sm"
                >
                  <ItemMedia variant="icon">
                    <IconUsersGroup />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>Role and team overrides</ItemTitle>
                    <ItemDescription>
                      {overrideCount === 0
                        ? "None. Everybody gets the switches above"
                        : `${overrideCount} set`}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <IconChevronRight className="size-4 text-muted-foreground" />
                  </ItemActions>
                </Item>
                <Separator />
                <Item
                  render={<Link to="/settings/permissions/describe" />}
                  size="sm"
                >
                  <ItemMedia variant="icon">
                    <IconSparkles />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>Describe it in words</ItemTitle>
                    <ItemDescription>
                      Say who may use what, and your model writes the changes.
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <IconChevronRight className="size-4 text-muted-foreground" />
                  </ItemActions>
                </Item>
              </PageRows>
            </PageSection>
            <OverridesDialog
              data={data}
              onOpenChange={setOverridesOpen}
              open={overridesOpen}
            />
          </>
        );
      }}
    </ControlsSection>
  );
}

type Tri = "inherit" | "on" | "off";

/** Whose switches the dialog is showing: a role's, a team's, or a directory group's. */
type Scope = { kind: "role" | "team" | "group"; id: string; label: string };

const scopeKey = (scope: Scope) => `${scope.kind}:${scope.id}`;

/** What a scope set a permission to, or undefined where it sets nothing. */
function storedAt(
  capability: CapabilitySetting,
  scope: Scope,
): boolean | undefined {
  if (scope.kind === "role")
    return capability.roles[scope.id as "admin" | "member"];
  return (scope.kind === "team" ? capability.teams : capability.groups)[
    scope.id
  ];
}

const SCOPE_HINTS: Record<Scope["kind"], string> = {
  role: "A role's setting replaces the organization switch for everybody with that role.",
  team: "A team can only add. Grant gives the people in it, and in the teams beneath it, the permission even when the organization has it off.",
  group:
    "This rule is for a directory group. You can remove it here. Make new rules for a team.",
};

/**
 * The switches a role or a team sets over the organization's.
 *
 * A team is picked by name from the organization's teams, and its id is what a switch is saved
 * under. Two kinds of rule are listed only because they are already there, so that nothing is lost
 * and each can be removed: a directory group's, from before there were teams, and one for a team
 * that has since been deleted. Neither can be given a new permission here.
 */
function OverridesDialog({
  data,
  open,
  onOpenChange,
}: {
  data: EnterpriseOverview;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const setCapability = useMutation(setCapabilityMutationOptions(queryClient));
  const teams = useQuery({ ...teamListQueryOptions(), enabled: open });
  const known = teams.data?.teams ?? [];
  const named = (level: "teams" | "groups") => [
    ...new Set(
      data.capabilities.flatMap((capability) => Object.keys(capability[level])),
    ),
  ];
  const scopes: Scope[] = [
    { kind: "role", id: "admin", label: "Admins" },
    { kind: "role", id: "member", label: "Members" },
    ...known.map((team) => ({
      kind: "team" as const,
      id: team.id,
      label: `Team: ${team.name}`,
    })),
    // Only once the teams are known: until then a team with a rule can't be told from a deleted one.
    ...(teams.data
      ? named("teams")
          .filter((id) => !known.some((team) => team.id === id))
          .map((id) => ({ kind: "team" as const, id, label: MISSING_TEAM }))
      : []),
    ...named("groups").map((group) => ({
      kind: "group" as const,
      id: group,
      label: `Group: ${group}`,
    })),
  ];
  const [chosen, setChosen] = useState("role:admin");
  // A scope whose last rule was removed is no longer listed, so the dialog goes back to the first.
  const scope =
    scopes.find((candidate) => scopeKey(candidate) === chosen) ??
    (scopes[0] as Scope);
  /* Whether the scope is listed for the rules it already has, and not to be given new ones. */
  const onlyItsRules =
    scope.kind === "group" ||
    (scope.kind === "team" && !known.some((team) => team.id === scope.id));
  /* A rule-only scope lists just the permissions it has a rule for, each removable. */
  const rows = onlyItsRules
    ? data.capabilities.filter(
        (capability) => storedAt(capability, scope) !== undefined,
      )
    : data.capabilities;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Role and team overrides</DialogTitle>
          <DialogDescription>
            Each change is saved as you make it.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 flex flex-col gap-4 overflow-y-auto">
          <Field>
            <FieldLabel htmlFor="override-scope">Applies to</FieldLabel>
            <Select
              onValueChange={(value) => setChosen(String(value))}
              value={scopeKey(scope)}
            >
              {/* As wide as the dialog, as a team is picked on every other screen: the list is as wide
                  as its trigger, and a team's name is longer than "Admins". */}
              <SelectTrigger
                aria-label="Scope"
                className="w-full"
                id="override-scope"
              >
                <SelectValue>{scope.label}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {scopes.map((candidate) => (
                    // A long name wraps under itself: cut short, two teams could read alike.
                    <SelectItem
                      className="*:first:whitespace-normal"
                      key={scopeKey(candidate)}
                      value={scopeKey(candidate)}
                    >
                      {candidate.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription>
              {scope.kind === "team" && onlyItsRules
                ? "This team no longer exists. You can remove its rules here."
                : SCOPE_HINTS[scope.kind]}
            </FieldDescription>
          </Field>
          {teams.error ? (
            <InlineNotice
              onRetry={() => void teams.refetch()}
              retrying={teams.isRefetching}
            >
              Couldn't load teams.
            </InlineNotice>
          ) : null}
          {rows.length > 0 ? (
            <div className={cn(surface.inset, "flex flex-col p-1")}>
              {rows.map((capability, index) => {
                const stored = storedAt(capability, scope);
                const value: Tri =
                  stored === undefined ? "inherit" : stored ? "on" : "off";
                const labels: Record<string, string> = {
                  inherit: "Inherit",
                  on: scope.kind === "role" ? "On" : "Grant",
                  off: "Off",
                };
                return (
                  <Fragment key={capability.capability}>
                    {index > 0 ? <div className={surface.divider} /> : null}
                    <div className="flex min-h-11 items-center justify-between gap-3 px-3 py-1.5">
                      <span className="min-w-0 font-medium text-sm leading-snug">
                        {capability.title}
                      </span>
                      <Select
                        items={labels}
                        onValueChange={(next) =>
                          setCapability.mutate({
                            scopeKind: scope.kind,
                            scopeId: scope.id,
                            capability: capability.capability,
                            allowed: next === "inherit" ? null : next === "on",
                          })
                        }
                        value={value}
                      >
                        <SelectTrigger
                          aria-label={`${capability.title} for ${scope.label}`}
                          className={cn(
                            "w-28 shrink-0",
                            value === "inherit" && "text-muted-foreground",
                          )}
                          size="sm"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectItem value="inherit">Inherit</SelectItem>
                            <SelectItem value="on">
                              {scope.kind === "role" ? "On" : "Grant"}
                            </SelectItem>
                            {scope.kind === "role" ? (
                              <SelectItem value="off">Off</SelectItem>
                            ) : null}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </div>
                  </Fragment>
                );
              })}
            </div>
          ) : null}
          {setCapability.error ? (
            <InlineNotice>{setCapability.error.message}</InlineNotice>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            onClick={() => onOpenChange(false)}
            size="sm"
            type="button"
            variant="secondary"
          >
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
