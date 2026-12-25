import { IconSelector } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { ShimmerBar } from "@/components/liquid";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useAnythingCut } from "@/hooks/use-anything-cut";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useOrganizationChoicesState } from "@/lib/organizations/queries";
import { OpenBotVersion } from "../layout/openbot-version";

function UserAvatar() {
  const { data: currentUser, isPending } = useQuery(currentUserQueryOptions());
  // The photo that failed to load, so a broken one falls back to initials and a new one is tried.
  const [failedImage, setFailedImage] = useState<string | null>(null);
  if (isPending && !currentUser) {
    return <ShimmerBar h={28} round w={28} />;
  }
  const initials =
    currentUser?.name
      ?.trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") ?? currentUser?.email.slice(0, 2).toUpperCase();
  const image =
    currentUser?.image && currentUser.image !== failedImage
      ? currentUser.image
      : null;

  return (
    <div className="liquid-inset flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full font-medium text-muted-foreground text-xs">
      {image ? (
        // no-referrer: Google's photo host refuses hotlinked requests that carry a Referer.
        <img
          alt={currentUser?.name ?? ""}
          className="size-full object-cover"
          onError={() => setFailedImage(image)}
          referrerPolicy="no-referrer"
          src={image}
        />
      ) : (
        initials
      )}
    </div>
  );
}

/** The person's name, and the organization they are working in where OpenBot lists them. */
function useAccountNames() {
  const { data: currentUser, isPending } = useQuery(currentUserQueryOptions());
  const { choices, pending: organizationPending } =
    useOrganizationChoicesState();
  const organization = choices?.organizations.find(
    (one) => one.id === choices.currentId,
  );
  return {
    person: currentUser?.name || currentUser?.email,
    organization: organization?.name,
    organizationPending,
    isPending,
  };
}

/**
 * The sidebar's account row: the person's avatar, their name, and the release the server runs at
 * the right. The version is as wide as its words, so a build's `main-20261113-9` or
 * `internal-<commit>` reads whole, as a release's `v1.0.2` always did, and the name is what gets
 * cut short when the sidebar is narrow. account-version-layout.test.tsx measures it in a browser.
 *
 * Where OpenBot lists the person's organizations, they read the one they are working in under their
 * name, since the menu this opens is where they change it. Nobody else has that line. It runs the
 * row's whole width, under the version as well as the name: the version sits on the name's line
 * only, so a build's long one never cuts the organization short.
 */
export function AccountLabel() {
  const { person, organization, organizationPending, isPending } =
    useAccountNames();
  return (
    <>
      <UserAvatar />
      <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 text-left">
        {!person && isPending ? (
          <span className="flex h-4 items-center">
            <ShimmerBar h={12} w={92} />
          </span>
        ) : (
          <span className="truncate font-medium text-[12.5px] leading-[16px]">
            {person}
          </span>
        )}
        <OpenBotVersion className="text-right text-[11px] text-muted-foreground/75 leading-[14px] tabular-nums" />
        {organization ? (
          <span className="col-span-2 truncate text-[11px] text-muted-foreground/75 leading-[14px]">
            {organization}
          </span>
        ) : organizationPending ? (
          // A team edition still reading its organizations: the line's room is held, so the name
          // above it does not slide up from the row's centre when the organization arrives.
          <span className="col-span-2 flex h-4 items-center">
            <ShimmerBar h={10} w={72} />
          </span>
        ) : null}
      </span>
    </>
  );
}

/**
 * The account menu's popup: at least as wide as the account row, and wider where a row's words need
 * it (an organization's long name), up to 24rem and never past the window's edge.
 */
export const accountMenuClassName =
  "w-max min-w-(--anchor-width) max-w-[min(24rem,var(--available-width))] p-1.5";
/** The spacing of each of the account menu's rows. */
export const accountMenuItemClassName = "gap-2 px-2 py-1.5";

/**
 * The account row as the sidebar draws it: a button that opens the account menu (`children`, the
 * menu's content). When the person's name or their organization's is cut short, it reads whole in
 * a tooltip, on hover and on keyboard focus alike, and never while the menu is open.
 */
export function AccountMenu({ children }: { children: ReactNode }) {
  const { person, organization } = useAccountNames();
  const { ref, cut } = useAnythingCut<HTMLButtonElement>();
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <DropdownMenu onOpenChange={setMenuOpen} open={menuOpen}>
      <Tooltip disabled={!cut || menuOpen}>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              ref={ref}
              render={
                <SidebarMenuButton className="h-11 gap-2.5 px-3 max-md:h-12" />
              }
            />
          }
        >
          <AccountLabel />
          <IconSelector
            aria-hidden="true"
            className="ml-auto size-3.5 shrink-0 text-muted-foreground/70"
            stroke={1.75}
          />
        </TooltipTrigger>
        <TooltipContent align="start" side="top" sideOffset={8}>
          <span className="grid min-w-0 *:break-words">
            <span>{person}</span>
            {organization ? (
              <span className="text-popover-foreground/75">{organization}</span>
            ) : null}
          </span>
        </TooltipContent>
      </Tooltip>
      {children}
    </DropdownMenu>
  );
}
