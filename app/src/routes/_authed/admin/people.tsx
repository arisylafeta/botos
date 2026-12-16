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
import {
  CodeChip,
  InlineNotice,
  StatusPill,
} from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { terminateMemberComputersMutationOptions } from "@/lib/enterprise/mutations";
import {
  setPersonAccessMutationOptions,
  setPersonRoleMutationOptions,
} from "@/lib/people/mutations";
import { type Person, peopleListQueryOptions } from "@/lib/people/queries";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/people")({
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
function describe(person: Person): string {
  const providers = person.providers
    .map((provider) => PROVIDER_NAMES[provider] ?? provider)
    .join(", ");
  const when = person.lastSignedInAt
    ? `last signed in ${new Date(person.lastSignedInAt).toLocaleDateString()}`
    : "never signed in";

  if (person.revoked)
    return `Access removed · ${providers || "no provider"} · ${when}`;
  if (person.configuredAdmin) {
    return `Admin by configuration · ${when}`;
  }
  return `${providers || "no provider"} · ${when}`;
}

/** Without `items` the trigger draws the raw value, so the role read "user". */
const ROLE_LABEL = { user: "Member", admin: "Admin" } as const;

/** Up to two initials from a name, or the first letter of an address. */
function initialsOf(person: Person): string {
  const words = (person.name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return person.email.charAt(0).toUpperCase() || "?";
  const first = words[0]?.charAt(0) ?? "";
  const last = words.length > 1 ? (words.at(-1)?.charAt(0) ?? "") : "";
  return `${first}${last}`.toUpperCase();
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

  // The server refuses these too. Disabling them here is so the screen does not offer something it
  // knows will be refused, not so the rule is enforced in the browser.
  const failure = setRole.error ?? setAccess.error ?? terminate.error;

  return (
    <PageShell
      description="Manage access for people who have signed in. Only admins can access the Admin pages."
      title="People"
    >
      {/* The page's only section, so it has no title of its own. */}
      <PageSection>
        {/*
          Server-side search. Filtering what already arrived would only search the first page, which
          is the opposite of what somebody looking for a colleague needs.
        */}
        <div className="relative">
          <IconSearch
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label="Search people"
            className="pl-9"
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by name or address"
            type="search"
            value={search}
          />
        </div>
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
              const admin = person.role === "admin";
              const roleLocked = busy || person.configuredAdmin || isSelf;
              const meta = `${person.name ? `${person.email} · ` : ""}${describe(person)}`;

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
                      <ItemTitle className="line-clamp-none w-full min-w-0">
                        <span
                          className={
                            person.name
                              ? "truncate"
                              : "min-w-0 [overflow-wrap:anywhere]"
                          }
                          title={person.name ?? person.email}
                        >
                          {person.name ?? person.email}
                        </span>
                        {isSelf ? (
                          <span className="shrink-0 font-normal text-muted-foreground text-xs">
                            You
                          </span>
                        ) : null}
                        <StatusPill
                          className="ml-auto sm:hidden"
                          tone={admin ? "accent" : "neutral"}
                        >
                          {admin ? ROLE_LABEL.admin : ROLE_LABEL.user}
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
                        <span className="max-sm:block">{describe(person)}</span>
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions className="max-sm:gap-1">
                      <Select
                        disabled={roleLocked}
                        items={ROLE_LABEL}
                        onValueChange={(role) =>
                          setRole.mutate({
                            userId: person.id,
                            role: role as "admin" | "user",
                          })
                        }
                        value={admin ? "admin" : "user"}
                      >
                        <SelectTrigger
                          aria-label={`Role: ${person.email}`}
                          className="w-28 max-sm:hidden"
                          size="sm"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectItem value="user">Member</SelectItem>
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
                                role: admin ? "user" : "admin",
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
                            disabled={busy || isSelf || person.configuredAdmin}
                            onClick={() =>
                              setAccess.mutate({
                                userId: person.id,
                                revoked: !person.revoked,
                              })
                            }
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
        {rows.length > 0 ? (
          <p className="mt-4 text-muted-foreground text-xs leading-relaxed">
            Addresses in <CodeChip>INITIAL_ADMIN_EMAILS</CodeChip> are always
            admins. You can't change them here.
          </p>
        ) : null}
      </PageSection>
    </PageShell>
  );
}

/** The personal edition shows this page's title, and that it applies to a team. */
function PeoplePageInEveryEdition() {
  return (
    <TeamPage
      description="Manage access for people who have signed in. Only admins can access the Admin pages."
      more="Here, you're the only person, and the admin."
      title="People"
    >
      <PeoplePage />
    </TeamPage>
  );
}
