import { useRouterState } from "@tanstack/react-router";
import { Shimmer, ShimmerGroup } from "@/components/liquid/shimmer";
import {
  BotCardSkeleton,
  CardGridSkeleton,
  GroupedListSkeleton,
  PageHeaderSkeleton,
  TableSkeleton,
  TranscriptSkeleton,
} from "@/components/skeletons";
import { useOptionalSidebar } from "@/components/ui/sidebar";
import { PageColumn } from "./page-parts";
import { SidebarToggle, useSidebarToggleVisible } from "./sidebar-toggle";

export type PageSkeletonKind =
  | "home"
  | "channel"
  | "bots"
  | "bot-profile"
  | "routines"
  | "skills"
  | "connections"
  | "memory"
  | "voice-chats"
  | "browser"
  | "settings-general"
  | "settings-models"
  | "settings-activity"
  | "settings-people"
  | "settings-tabs"
  | "settings-list"
  | "subpage";

/** A conversation's route: the direct Bot chat, a channel, a group, or a new chat being started. */
export function isChatPath(pathname: string): boolean {
  return (
    pathname === "/bot" ||
    pathname.startsWith("/bot/") ||
    pathname.startsWith("/channel/") ||
    pathname.startsWith("/group/") ||
    pathname.startsWith("/start/") ||
    pathname.startsWith("/s/")
  );
}

/**
 * Maps every route to its exact skeleton archetype, mirroring `index.html`'s 0ms `#boot-shell`
 * (`data-boot-page`) so the transition from 0ms HTML → 150ms `RoutePending` → loaded page has zero
 * layout shift.
 */
export function resolvePageSkeletonKind(pathname: string): PageSkeletonKind {
  const clean =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.slice(0, -1)
      : pathname;
  if (clean === "/" || clean === "/bots") return "channel";
  if (isChatPath(clean)) return "channel";
  const segments = clean.split("/").filter(Boolean);
  if (segments[0] === "bots" && segments.length === 2) return "bot-profile";
  if (segments[0] === "bots" && segments.length > 2) return "subpage";
  if (clean === "/routines") return "routines";
  if (clean === "/skills") return "skills";
  if (clean === "/connections") return "connections";
  if (clean === "/memory") return "memory";
  if (clean === "/voice-chats") return "voice-chats";
  if (clean === "/browser") return "browser";
  if (clean === "/settings" || clean === "/admin") return "settings-general";
  if (clean === "/settings/models") return "settings-models";
  if (clean === "/settings/activity") return "settings-activity";
  if (clean === "/settings/people") return "settings-people";
  if (clean === "/settings/boundaries" || clean === "/settings/permissions") {
    return "settings-tabs";
  }
  if (
    (segments[0] === "routines" ||
      segments[0] === "skills" ||
      segments[0] === "connections") &&
    segments.length > 1
  ) {
    return "subpage";
  }
  if (segments[0] === "settings" && segments.length > 2) {
    return "subpage";
  }
  return "settings-list";
}

/**
 * What a route shows while its code or data loads: the page's own frame (`PageColumn`'s bar,
 * measure, header, tabs/search, and body silhouette), faded in after 150ms.
 */
export function RoutePending() {
  const inShell = useOptionalSidebar() !== null;
  if (!inShell) {
    return (
      <div
        aria-busy="true"
        className="flex h-dvh w-full overflow-hidden bg-background text-foreground max-md:fixed max-md:inset-0 max-md:h-auto"
        data-slot="route-pending"
        role="status"
      >
        <span className="sr-only">Loading</span>
      </div>
    );
  }
  return <ShellPending />;
}

function ShellPending() {
  const sidebarToggleBar = useSidebarToggleVisible();
  // The location being loaded: `location` moves to it as soon as the navigation starts.
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const kind = resolvePageSkeletonKind(pathname);

  if (kind === "channel") return <TranscriptSkeleton />;
  if (kind === "home") {
    return (
      <div
        aria-busy="true"
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        data-slot="route-pending"
        role="status"
      >
        <span className="sr-only">Loading</span>
      </div>
    );
  }

  if (kind === "settings-activity") {
    return (
      <ShimmerGroup
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        label="Loading activity"
      >
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col px-4 pt-6 pb-6 sm:px-6"
          data-slot="route-pending"
        >
          <PageHeaderSkeleton nested />
          <Shimmer className="mb-4 max-w-full" h={34} round w={320} />
          <TableSkeleton columns={4} nested rows={6} />
        </div>
      </ShimmerGroup>
    );
  }

  const width =
    kind === "connections" || kind === "skills" || kind === "settings-models"
      ? "wide"
      : "prose";
  const hasBackBar = kind === "bot-profile" || kind === "subpage";
  const showBar = sidebarToggleBar || hasBackBar;

  return (
    <ShimmerGroup
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      label="Loading this page"
    >
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        data-slot="route-pending"
      >
        <PageColumn
          bar={showBar}
          barContent={
            showBar ? (
              <>
                <SidebarToggle />
                {hasBackBar ? <Shimmer h={28} round w={72} /> : null}
              </>
            ) : undefined
          }
          width={width}
        >
          {kind === "bots" ? (
            <>
              <PageHeaderSkeleton action nested />
              <BotCardSkeleton nested rows={4} variant="roster" />
            </>
          ) : kind === "bot-profile" ? (
            <>
              <PageHeaderSkeleton description={false} nested />
              <BotCardSkeleton nested rows={3} variant="profile" />
            </>
          ) : kind === "routines" ? (
            <>
              <PageHeaderSkeleton action nested />
              <GroupedListSkeleton
                nested
                rows={4}
                trailing="pill"
                withTabs="sm"
              />
            </>
          ) : kind === "skills" ? (
            <>
              <PageHeaderSkeleton action nested />
              <GroupedListSkeleton nested rows={4} withTabs="md" />
            </>
          ) : kind === "connections" ? (
            <>
              <PageHeaderSkeleton action nested />
              <Shimmer className="mb-4" h={36} round />
              <CardGridSkeleton cols={2} count={6} nested variant="compact" />
            </>
          ) : kind === "memory" ? (
            <>
              <PageHeaderSkeleton action nested />
              <GroupedListSkeleton
                media="none"
                nested
                rows={4}
                trailing="switch"
                withTabs="sm"
              />
            </>
          ) : kind === "voice-chats" ? (
            <>
              <PageHeaderSkeleton nested />
              <GroupedListSkeleton
                media="avatar"
                nested
                rows={4}
                trailing="pill"
                withSearch
              />
            </>
          ) : kind === "settings-general" ? (
            <>
              <PageHeaderSkeleton description={false} nested />
              <div className="flex flex-col gap-6">
                <GroupedListSkeleton nested rows={2} />
                <div className="flex flex-col gap-3">
                  <Shimmer h={12} round w={96} />
                  <div className="liquid-surface rounded-card p-4">
                    <Shimmer className="mb-3" h={14} round w={120} />
                    <div className="grid grid-cols-3 gap-2">
                      <Shimmer h={44} radius={10} />
                      <Shimmer h={44} radius={10} />
                      <Shimmer h={44} radius={10} />
                    </div>
                  </div>
                </div>
              </div>
            </>
          ) : kind === "settings-models" ? (
            <>
              <PageHeaderSkeleton description={false} nested />
              <Shimmer className="mb-3 max-w-full" h={32} round w={300} />
              <Shimmer className="mb-4" h={36} round />
              <CardGridSkeleton cols={2} count={6} nested variant="compact" />
            </>
          ) : kind === "settings-people" ? (
            <>
              <PageHeaderSkeleton description={false} nested />
              <GroupedListSkeleton media="avatar" nested rows={5} withSearch />
            </>
          ) : kind === "settings-tabs" ? (
            <>
              <PageHeaderSkeleton description={false} nested />
              <GroupedListSkeleton nested rows={4} withTabs="sm" />
            </>
          ) : (
            <>
              <PageHeaderSkeleton nested />
              <GroupedListSkeleton nested rows={4} />
            </>
          )}
        </PageColumn>
      </div>
    </ShimmerGroup>
  );
}
