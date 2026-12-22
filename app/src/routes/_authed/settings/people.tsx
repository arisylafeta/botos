import {
  IconDeviceDesktopOff,
  IconDots,
  IconLock,
  IconLockOpen,
  IconSearch,
  IconUser,
  IconUserShield,
  IconUsers,
} from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { TeamPage } from "@/components/edition/for-a-team";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { InfoTip, SearchField } from "@/components/liquid";
import {
  CodeChip,
  InlineNotice,
  StatusPill,
} from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { terminateMemberComputersMutationOptions } from "@/lib/enterprise/mutations";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import {
  setPersonAccessMutationOptions,
  setPersonRoleMutationOptions,
} from "@/lib/people/mutations";
import { type Person, peopleListQueryOptions } from "@/lib/people/queries";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { requireWorkspaceAdmin } from "@/lib/settings/admin-guard";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/settings/people")({
  beforeLoad: ({ context }) => requireWorkspaceAdmin(context.queryClient),
  component: PeoplePageInEveryEdition,
});

/** What each provider is called, since the id it registers under is not a name. */
const PROVIDER_NAMES: Record<string, string> = {
  google: "Google",
  microsoft: "Microsoft",
  okta: "Okta",
};

/**
 * The second line of a person's row: how they got here, and when they were last here.
 *
 * The address is the title, so this is everything else worth knowing at a glance while deciding
 * whether somebody should still have access.
 */
function describe(person: Person, organization: string | undefined): string {
  const providers = person.providers
    .map((provider) => PROVIDER_NAMES[provider] ?? provider)
    .join(", ");
  const when = person.lastSignedInAt
    ? `last signed in ${new Date(person.lastSignedInAt).toLocaleDateString()}`
    : "never signed in";

  if (person.revoked)
    return `${organization ? `Removed from ${organization}` : "Access removed"} · ${providers || "no provider"} · ${when}`;
  if (person.configuredAdmin) {
    return `Admin by configuration · ${when}`;
  }
  // An owner's row carries an Owner badge on its title line, so this line doesn't repeat it.
  return `${providers || "no provider"} · ${when}`;
}

/** Without `items` the trigger draws the raw value, so the role read "member". */
const ROLE_LABEL = { member: "Member", admin: "Admin" } as const;

/** Up to two initials from a name, or the first letter of an address. */
function initialsOf(person: Person): string {
  const words = (person.name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return person.email.charAt(0).toUpperCase() || "?";
  const first = words[0]?.charAt(0) ?? "";
  const last = words.length > 1 ? (words.at(-1)?.charAt(0) ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

/**
 * Behind the `?` beside an owner's badge, where neither their role nor Remove can be changed: why, and where
 * ownership changes when it can. A person's own organization keeps them as its one owner. In a
 * shared one an owner gives somebody the Owner role from the Members list on Organization settings
 * (organization-settings-page.tsx). Where OpenBot offers no organizations, there is no such page.
 */
function ownerHint(
  person: Person,
  isSelf: boolean,
  organization: { personal: boolean } | undefined,
): string {
  if (organization?.personal)
    return isSelf
      ? "This is your own organization, so you're always its owner."
      : `This is ${nameOf(person)}'s own organization, so they're always its owner.`;
  if (organization)
    return "Owners are always admins. An owner can change a member's role to Owner in Organization settings.";
  return "Owners are always admins.";
}

/** The organization the person is working in, where OpenBot offers organizations. */
function useCurrentOrganization() {
  const choices = useOrganizationChoices();
  return choices?.organizations.find((one) => one.id === choices.currentId);
}

/** What a person is called: their name, or their address when they have not given one. */
function nameOf(person: Person): string {
  return person.name?.trim() || person.email;
}

/**
 * The organization a removal takes somebody out of, where that is all it does: an OpenBot where
 * everybody has an organization of their own and may create others (`canCreate`, the server's
 * verdict). There, Remove ends the person's membership of this organization alone, and their
 * account, sessions, API keys and other organizations stay theirs. Undefined where OpenBot keeps one
 * organization, where removing somebody still takes them out of OpenBot.
 */
function useRemovalOrganization(): string | undefined {
  const choices = useOrganizationChoices();
  if (!choices?.canCreate) return undefined;
  return choices.organizations.find((one) => one.id === choices.currentId)
    ?.name;
}

function PeoplePage() {
  const [search, setSearch] = useState("");
  /*
   * Debounced, so typing a name is one request rather than one per keystroke against an aggregate
   * over every user in the deployment.
   */
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const people = useInfiniteQuery(peopleListQueryOptions(query));
  const rows = people.data?.pages.flatMap((page) => page.people) ?? [];
  const currentUser = useQuery(currentUserQueryOptions());
  const setRole = useMutation(setPersonRoleMutationOptions(queryClient));
  const setAccess = useMutation(setPersonAccessMutationOptions(queryClient));
  // Offboarding: stops this person's Bots' computers, keeping their disks. Access is unchanged.
  const terminate = useMutation(terminateMemberComputersMutationOptions());
  // Kept while its dialog closes, so the question does not lose its name on the way out.
  const [removing, setRemoving] = useState<Person | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const organization = useRemovalOrganization();
  const current = useCurrentOrganization();
  /*
   * INITIAL_ADMIN_EMAILS names the admins of the deployment's first organization (`default`, as the
   * API addresses it) and of no other, so only its People page says so.
   */
  const inFirstOrganization = useCurrentOrganizationId() === "default";

  // The server refuses these too. Disabling them here is so the screen does not offer something it
  // knows will be refused, not so the rule is enforced in the browser.
  const failure = setRole.error ?? setAccess.error ?? terminate.error;

  return (
    <PageShell
      info={
        <>
          <p>
            Manage access for people who have signed in. Only admins can access
            Workspace settings.
          </p>
          {inFirstOrganization ? (
            <p className="mt-2">
              Addresses in <CodeChip>INITIAL_ADMIN_EMAILS</CodeChip> are always
              admins. You can't change them here.
            </p>
          ) : null}
        </>
      }
      title="People"
    >
      {/* The page's only section, so it has no title of its own. */}
      <PageSection>
        {/*
          Server-side search. Filtering what already arrived would only search the first page, which
          is the opposite of what somebody looking for a colleague needs.
        */}
        <SearchField
          aria-label="Search people"
          onValueChange={setSearch}
          placeholder="Search by name or address"
          value={search}
        />
        {failure ? (
          <InlineNotice className="mt-3">{failure.message}</InlineNotice>
        ) : null}
        {terminate.data ? (
          <InlineNotice className="mt-3" tone="info">
            <span role="status">
              Stopped {terminate.data.stopped.length}{" "}
              {terminate.data.stopped.length === 1 ? "computer" : "computers"}
              {terminate.data.failed.length > 0
                ? `. ${terminate.data.failed.length} couldn't be stopped`
                : ""}
              . Their disks are kept.
            </span>
          </InlineNotice>
        ) : null}

        {people.isPending ? (
          <LoadingRows label="Loading people" media="avatar" rows={5} />
        ) : people.error ? (
          <InlineNotice
            className="mt-3"
            onRetry={() => void people.refetch()}
            retrying={people.isRefetching}
            title="Couldn't load people"
          >
            Check your connection, then try again.
          </InlineNotice>
        ) : rows.length === 0 ? (
          <PageEmpty
            icon={query ? IconSearch : IconUsers}
            title={query ? "No matches" : "Nobody has signed in yet"}
          >
            {query
              ? `Nobody matches "${query}".`
              : "People show here once they do."}
          </PageEmpty>
        ) : (
          <PageRows>
            {rows.map((person, index) => {
              const isSelf = person.id === currentUser.data?.id;
              const busy = setRole.isPending || setAccess.isPending;
              /*
               * An owner governs the organization as an admin does, so their role reads Admin. Their
               * role is not this select's to change (only an owner gives ownership away, in
               * Organization settings), and the server keeps the owner, so neither a role change
               * nor Remove is offered for them.
               */
              const owner = person.role === "owner";
              const admin = isOrganizationAdmin(person.role);
              const roleLocked =
                busy || person.configuredAdmin || isSelf || owner;
              const meta = `${person.name ? `${person.email} · ` : ""}${describe(person, organization)}`;

              return (
                <StaggerItem index={index} key={person.id}>
                  <Item size="sm">
                    {/* Initials on a tile, so a column of people reads as a column of people. */}
                    <ItemMedia className="font-medium text-xs" variant="icon">
                      {person.revoked ? (
                        <IconLock />
                      ) : (
                        <span aria-hidden="true">{initialsOf(person)}</span>
                      )}
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      {/*
                       * On a phone the role pill sits on the title line, so the line under it keeps
                       * the address, the provider and the last sign-in. An address is never cut: it
                       * wraps where it has to, and the whole of it is in the tooltip.
                       */}
                      <ItemTitle className="w-full min-w-0">
                        <span
                          className={
                            person.name
                              ? "truncate"
                              : "min-w-0 [overflow-wrap:anywhere]"
                          }
                          title={nameOf(person)}
                        >
                          {nameOf(person)}
                        </span>
                        {isSelf ? (
                          <span className="shrink-0 font-normal text-muted-foreground text-xs">
                            You
                          </span>
                        ) : null}
                        {/*
                         * The locked Owner badge, and beside it why the role and Remove can't be
                         * changed here: behind a `?`, so it doesn't add a line to every owner row.
                         */}
                        {owner && !person.configuredAdmin ? (
                          <span className="inline-flex shrink-0 items-center gap-0.5 font-normal">
                            <StatusPill tone="neutral">
                              <IconLock aria-hidden="true" className="size-3" />
                              Owner
                            </StatusPill>
                            <InfoTip label={`Why ${nameOf(person)} is locked`}>
                              {ownerHint(person, isSelf, current)}
                            </InfoTip>
                          </span>
                        ) : null}
                        <StatusPill
                          className="ml-auto sm:hidden"
                          tone={admin ? "accent" : "neutral"}
                        >
                          {admin ? ROLE_LABEL.admin : ROLE_LABEL.member}
                        </StatusPill>
                      </ItemTitle>
                      <ItemDescription className="line-clamp-none" title={meta}>
                        {person.name ? (
                          <>
                            <span className="[overflow-wrap:anywhere] max-sm:block">
                              {person.email}
                            </span>
                            <span aria-hidden="true" className="max-sm:hidden">
                              {" · "}
                            </span>
                          </>
                        ) : null}
                        <span className="max-sm:block">
                          {describe(person, organization)}
                        </span>
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions className="max-sm:gap-1">
                      <Select
                        disabled={roleLocked}
                        items={ROLE_LABEL}
                        onValueChange={(role) =>
                          setRole.mutate({
                            userId: person.id,
                            role: role as "admin" | "member",
                          })
                        }
                        value={admin ? "admin" : "member"}
                      >
                        <SelectTrigger
                          aria-label={`Role: ${person.email}`}
                          className="w-28 max-sm:hidden"
                          size="sm"
                          variant="pill"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectItem value="member">Member</SelectItem>
                            <SelectItem value="admin">Admin</SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              aria-label={`More for ${person.email}`}
                              size="icon-sm"
                              type="button"
                              variant="ghost"
                            >
                              <IconDots />
                            </Button>
                          }
                        />
                        <DropdownMenuContent align="end" className="w-auto">
                          {/* The role select's other choice, where the select has no room. */}
                          <DropdownMenuItem
                            className="whitespace-nowrap sm:hidden"
                            disabled={roleLocked}
                            onClick={() =>
                              setRole.mutate({
                                userId: person.id,
                                role: admin ? "member" : "admin",
                              })
                            }
                          >
                            {admin ? <IconUser /> : <IconUserShield />}
                            {admin ? "Make member" : "Make admin"}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator className="sm:hidden" />
                          <DropdownMenuItem
                            className="whitespace-nowrap"
                            disabled={terminate.isPending}
                            onClick={() => terminate.mutate(person.id)}
                          >
                            <IconDeviceDesktopOff />
                            Stop computers
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="whitespace-nowrap"
                            disabled={
                              busy || isSelf || person.configuredAdmin || owner
                            }
                            onClick={() => {
                              // Removing is asked about first. Restoring ends nothing, so it applies at once.
                              if (person.revoked) {
                                setAccess.mutate({
                                  userId: person.id,
                                  revoked: false,
                                });
                                return;
                              }
                              setRemoving(person);
                              setRemoveOpen(true);
                            }}
                            variant={person.revoked ? "default" : "destructive"}
                          >
                            {person.revoked ? <IconLockOpen /> : <IconLock />}
                            {person.revoked
                              ? "Restore access"
                              : "Remove access"}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </ItemActions>
                  </Item>
                  {index !== rows.length - 1 && <Separator />}
                </StaggerItem>
              );
            })}
          </PageRows>
        )}

        {/*
          Only when there is one. A button that says there is more when there is not is worse than
          no button, and this list ends for most deployments on the first page.
        */}
        {people.hasNextPage ? (
          <div className="mt-4 flex justify-center">
            <Button
              aria-busy={people.isFetchingNextPage}
              disabled={people.isFetchingNextPage}
              onClick={() => people.fetchNextPage()}
              size="sm"
              variant="secondary"
            >
              Show more
            </Button>
          </div>
        ) : null}
        {removing ? (
          <RemovePersonDialog
            onOpenChange={setRemoveOpen}
            open={removeOpen}
            organization={organization}
            person={removing}
          />
        ) : null}
      </PageSection>
    </PageShell>
  );
}

/**
 * Asks before removing somebody's access, naming them and saying what ends, and then removes it.
 * A refusal stays in the dialog. Where everybody has an organization of their own (`organization`
 * given), what ends is their membership of this one; where OpenBot keeps one, it is OpenBot.
 */
function RemovePersonDialog({
  onOpenChange,
  open,
  organization,
  person,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  organization: string | undefined;
  person: Person;
}) {
  const remove = useMutation(setPersonAccessMutationOptions(queryClient));
  const { reset } = remove;
  // A refusal from a previous attempt is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const confirm = async () => {
    try {
      await remove.mutateAsync({ userId: person.id, revoked: true });
    } catch {
      // The error is on the mutation and drawn below; staying open says "not done".
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Remove {nameOf(person)} from {organization ?? "Supabots"}?
          </DialogTitle>
          {organization ? (
            <DialogDescription>
              They lose access to {organization}'s Bots and conversations, and
              the apps they connected here are disconnected. They keep their
              account, their own organization and any other they're in. Restore
              puts them back with their role and teams.
            </DialogDescription>
          ) : (
            <DialogDescription>
              They're signed out everywhere and can't sign in again. Their API
              keys, app sign-ins and connected credentials stop working. They
              keep their record and history, and Restore lets them sign in
              again.
            </DialogDescription>
          )}
        </DialogHeader>
        {remove.error ? (
          <InlineNotice>{remove.error.message}</InlineNotice>
        ) : null}
        <DialogFooter>
          <Button
            disabled={remove.isPending}
            onClick={() => onOpenChange(false)}
            variant="outline"
          >
            Cancel
          </Button>
          {/* Drawn as every destructive answer in the app is (`liquid/confirm.tsx`). */}
          <Button
            className="liquid-button-danger text-white"
            data-tone="destructive"
            disabled={remove.isPending}
            onClick={() => {
              void confirm();
            }}
          >
            {remove.isPending ? "Removing…" : "Remove"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The personal edition shows this page's title, and that it applies to a team. */
function PeoplePageInEveryEdition() {
  return (
    <BotListScopeProvider scope="organization">
      <TeamPage
        description="Manage access for people who have signed in. Only admins can access Workspace settings."
        more="Here, you're the only person, and the admin."
        title="People"
      >
        <PeoplePage />
      </TeamPage>
    </BotListScopeProvider>
  );
}
