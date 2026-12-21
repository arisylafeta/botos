import { isOpenBotActor } from "@openbot/shared/openbot-actor";
import {
  IconAlertTriangle,
  IconBan,
  IconDeviceDesktop,
  IconDownload,
  IconEyeOff,
  IconList,
  IconRefresh,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { AskTheTrail, AuditAnswerNote } from "@/components/audit/ask-the-trail";
import type { AuditEvent } from "@/components/audit/audit-cells";
import {
  AuditFilterChips,
  type ChipFilters,
  sameFilters,
  withFilters,
} from "@/components/audit/audit-filters";
import { AuditTable } from "@/components/audit/audit-table";
import { PageEmpty, PageShell } from "@/components/layout/page-shell";
import { SegmentedTabs } from "@/components/liquid";

import { InlineNotice } from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { explainable, WhyButton } from "@/components/what-if/why-button";
import { useBotNames } from "@/lib/agents/bot-names";
import type { AuditAnswer, AuditFilterLabels } from "@/lib/audit/ask";
import {
  CALLS_RECORDED_AS_CHANGES,
  COMPUTER_ACTION_EVENT_TYPES,
  DID_NOT_HAPPEN_EVENT_TYPES,
  eventTypeFilter,
  OPENBOT_WORKING_EVENT_TYPES,
  oneRowPerAction,
  REFUSED_EVENT_TYPES,
} from "@/lib/audit/outcome";
import {
  auditEventsQueryOptions,
  auditVocabularyQueryOptions,
  exportAuditTrail,
} from "@/lib/audit/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useManagePaths } from "@/lib/manage-paths";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { organizationMembersQueryOptions } from "@/lib/organizations/queries";
import { skillListQueryOptions } from "@/lib/skills/queries";
import { cn } from "@/lib/utils";

/**
 * Read surface for policy, computer, component, MCP, and credential audit events.
 */

/*
 * The saved views, built from the same lists the row label and colour are decided by.
 *
 * Written out by hand here and again below, they had already drifted: a refusal on one list and not
 * the other is a row drawn as "Allowed" or a row missing from the view somebody clicks to ask what
 * this deployment refused. See `@/lib/audit/outcome`, which is now the only place either question is
 * answered.
 */
const FILTERS = [
  { label: "Everything", icon: IconList, search: "" },
  {
    label: "Computer actions",
    icon: IconDeviceDesktop,
    search: eventTypeFilter(COMPUTER_ACTION_EVENT_TYPES),
  },
  {
    label: "Blocked",
    icon: IconBan,
    search: eventTypeFilter(REFUSED_EVENT_TYPES),
  },
  {
    label: "Did not happen",
    icon: IconAlertTriangle,
    search: eventTypeFilter(DID_NOT_HAPPEN_EVENT_TYPES),
  },
  {
    label: "Nobody watching",
    icon: IconEyeOff,
    search: "?initiatorKind=routine,handoff,responsibility,memory",
  },
] as const;

/** The saved views as the segmented tabs take them: by label, each with its icon. */
const VIEW_TABS = FILTERS.map((filter) => ({
  value: filter.label,
  label: filter.label,
  icon: <filter.icon />,
}));

/** A saved view's query with one Bot's rows asked for too, for the table and the export alike. */
export function withBot(search: string, bot: string | undefined): string {
  if (!bot) return search;
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  params.set("bot", bot);
  return `?${params.toString()}`;
}

/**
 * A view's query as the personal edition's Activity asks it: without OpenBot's own working, asked of
 * the server so the page still holds a full page of rows. The export asks the same, so the file is
 * the table.
 */
export function withoutOpenBotWorking(search: string): string {
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  params.set("excludeEventType", OPENBOT_WORKING_EVENT_TYPES.join(","));
  // A Routines call whose routine change has its own row: one action, drawn once.
  params.set("excludeCalls", CALLS_RECORDED_AS_CHANGES.join(","));
  return `?${params.toString()}`;
}

/**
 * Each row about a skill with the title the skill's page shows, so "Give a Bot a skill" names
 * "Write a skill" and not `skill-creator`, on rows written before and after. A skill since deleted
 * has no title to find, and reads as its slug in words.
 */
function withSkillTitles(
  events: AuditEvent[],
  skills: readonly { slug: string; title: string }[] | undefined,
): AuditEvent[] {
  if (!skills?.length) return events;
  const titles = new Map(skills.map((skill) => [skill.slug, skill.title]));
  return events.map((event) => {
    const title =
      event.targetType === "skill" && event.targetId
        ? titles.get(event.targetId)
        : undefined;
    return title ? { ...event, subjectTitle: title } : event;
  });
}

/** What a row's payload calls somebody nobody could put a name to. */
const NOBODY = new Set(["unattributed", "unknown"]);

/**
 * Each row a person started with the person named, where the row says only who by id.
 *
 * A Bot's actions are recorded on its person's authority (`actorUserId`) and carry no address of
 * theirs, and many rows name the person only as the payload's `actor`: an address (an app given to
 * a Bot, a routine switched on) or a person's id (a tool called for them). They read "Started by a
 * person" with no name, while an organization's own rows named the address they recorded. The
 * organization's members are what the page knows people by, and the signed-in person is always one
 * of them. A person no longer a member, named by id alone, keeps "a person": the page has no name
 * for them to give.
 */
export function withPeopleNamed(
  events: AuditEvent[],
  people: ReadonlyMap<string, string>,
): AuditEvent[] {
  return events.map((event) => {
    if ((event.initiatorKind ?? "person") !== "person") return event;
    const by = event.payload?.by;
    if (typeof by === "string" && by.trim()) return event;
    const actor =
      typeof event.payload?.actor === "string"
        ? event.payload.actor.trim()
        : "";
    const fromPayload =
      actor && !NOBODY.has(actor) && !isOpenBotActor(actor)
        ? actor.includes("@")
          ? actor
          : people.get(actor)
        : undefined;
    const named =
      (event.actorUserId ? people.get(event.actorUserId) : undefined) ??
      fromPayload;
    return named ? { ...event, startedBy: named } : event;
  });
}

/** Admin's "Why?" on a row one of OpenBot's controls decided: see `what-if/why-button.tsx`. */
const whyFor = (event: AuditEvent) =>
  explainable(event) ? <WhyButton event={event} /> : null;

/** What the page says under its title in Admin, where an admin reviews every Bot against policy. */
const ADMIN_DESCRIPTION =
  "Review Bot actions and actions blocked by this organization’s policy.";

/** The page's two views in Admin: the log, and what else is recorded and where it is exported. */
const PAGE_VIEWS = [
  { value: "events", label: "Events" },
  { value: "recording", label: "Recording" },
] as const;

/**
 * `recording` is the team edition's Admin view beside the log: the admin's controls for what else is
 * recorded and where it goes. Given, the page has two views, Events and Recording, switched beside
 * its title, so those settings are a press away and not under however many rows the log holds.
 *
 * `children` are sections drawn below the log, in one scroller with it. The personal edition's
 * Settings renders this page with neither, and with its own `description`, because a page anybody
 * can open does not talk about a deployment.
 *
 * `bot` narrows every view to one Bot's rows, asked of the server; `onClearBot` takes it off.
 */
const NO_LABELS: AuditFilterLabels = {
  bots: {},
  people: {},
  apps: {},
  rules: {},
};

export function AuditPage({
  ask = false,
  bot,
  children,
  description = ADMIN_DESCRIPTION,
  onClearBot,
  recording,
}: {
  /**
   * Admin's Ask and its filter chips: questions in English, and the trail's own filters by app,
   * tool, effect, action and rule. The personal edition's Activity has neither.
   */
  ask?: boolean;
  bot?: string;
  children?: ReactNode;
  description?: string;
  onClearBot?: () => void;
  recording?: ReactNode;
} = {}) {
  const paths = useManagePaths();
  const [pageView, setPageView] =
    useState<(typeof PAGE_VIEWS)[number]["value"]>("events");
  const [view, setView] = useState<string>(FILTERS[0].search);
  /*
   * Admin's filters, as chips: asked of the server beside the view, from an answer or added by hand.
   * A Bot's own Activity page links here with `bot`, which arrives as that Bot's chip, so the one Bot
   * filter there is the chip, and taking it off takes it out of the address too.
   */
  const [chips, setChipState] = useState<ChipFilters>(() =>
    ask && bot ? { bot } : {},
  );
  useEffect(() => {
    if (ask && bot)
      setChipState((current) =>
        current.bot === bot ? current : { ...current, bot },
      );
  }, [ask, bot]);
  const setChips = (next: ChipFilters) => {
    setChipState(next);
    if (bot && next.bot !== bot) onClearBot?.();
  };
  const [answer, setAnswer] = useState<
    (AuditAnswer & { question: string }) | null
  >(null);
  // This deployment's Bots, apps and rules, asked for the first time a chip menu opens.
  const [vocabularyWanted, setVocabularyWanted] = useState(false);
  const vocabulary = useQuery({
    ...auditVocabularyQueryOptions(),
    enabled: ask && vocabularyWanted,
  }).data;
  // The stored event names and OpenBot's own working are Admin's to read; the personal edition's
  // Activity is anybody's page. Its route has the edition loaded before this draws.
  const edition = useQuery(deploymentCapabilitiesQueryOptions()).data?.edition;
  const asked = ask ? withFilters(view, chips) : withBot(view, bot);
  const search = edition === "personal" ? withoutOpenBotWorking(asked) : asked;
  const [query, setQuery] = useState("");
  // A page at a time, newest first; "Show older events" under the last row asks for the next.
  /*
   * The rows already shown stay while the next filters' rows load, so the toolbar and the chip menu
   * open in it are not taken down and drawn again on every tick. Only the first load draws nothing.
   */
  const events = useInfiniteQuery({
    ...auditEventsQueryOptions(search),
    placeholderData: keepPreviousData,
  });
  // Activity names a skill by the title its page shows; the trail keeps only its slug.
  const skills = useQuery({
    ...skillListQueryOptions(),
    enabled: edition === "personal",
  }).data;
  // Who started each row, by the address the People page shows: the members, and the reader.
  const organization = useCurrentOrganizationId();
  const members = useQuery({
    ...organizationMembersQueryOptions(organization ?? ""),
    enabled: edition === "team" && organization !== undefined,
  }).data;
  const reader = useQuery(currentUserQueryOptions()).data;
  const people = useMemo(
    () =>
      new Map([
        ...(members ?? []).map((member) => [member.id, member.email] as const),
        ...(reader ? [[reader.id, reader.email] as const] : []),
      ]),
    [members, reader],
  );
  const rows = withPeopleNamed(
    withSkillTitles(
      oneRowPerAction(events.data?.pages.flatMap((page) => page.events) ?? []),
      skills,
    ),
    people,
  );
  const nameFor = useBotNames();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportCapped, setExportCapped] = useState<number | null>(null);

  /*
   * The same filtered query as the table, downloaded as a file. The server walks every
   * matching page up to its cap, so this stays a single request no matter how many pages
   * the filter matches; the filename carries the day it was pulled.
   */
  async function exportCsv() {
    if (exporting) return;
    setExporting(true);
    setExportError(null);
    setExportCapped(null);
    try {
      const file = await exportAuditTrail(search);
      // A file that stopped early must say so, or it reads as the whole trail.
      if (file.truncatedAt) setExportCapped(file.truncatedAt);
      const blob = new Blob([file.csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `audit-events-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(
        error instanceof Error
          ? error.message
          : "Couldn't export these events. Try again.",
      );
    } finally {
      setExporting(false);
    }
  }

  const filtered = view !== FILTERS[0].search || Object.keys(chips).length > 0;

  return (
    /*
     * THE ONE FULL-WIDTH PAGE IN ADMIN, and the one that keeps a table. The page is the window's
     * height; the title stays put and the rows scroll inside the log's card. Recording is a view of
     * its own with its own scroller, so the log always has the whole panel.
     */
    <PageShell
      action={
        recording ? (
          <SegmentedTabs
            aria-label="Activity views"
            onValueChange={setPageView}
            options={PAGE_VIEWS}
            value={pageView}
          />
        ) : undefined
      }
      description={description}
      title={paths.auditLabel}
      width="full"
    >
      {recording && pageView === "recording" ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-16">
          <div className="max-w-3xl [&>section:first-child]:mt-0">
            {recording}
          </div>
        </div>
      ) : (
        /* With sections below the log, the page scrolls and the log keeps its own bounded
           viewport. Without any, the table fills the panel. */
        <div
          className={children ? "min-h-0 flex-1 overflow-y-auto" : "contents"}
        >
          <div
            className={
              children ? "flex h-[60vh] min-h-80 flex-col" : "contents"
            }
          >
            {/*
             * Above the table, not in its toolbar: a question being typed and its answer outlast
             * anything the table draws again. The answer's chips are the toolbar's, beside the view.
             */}
            {ask ? (
              <div className="flex shrink-0 flex-col gap-2 px-4 pb-3">
                <AskTheTrail
                  onAnswer={(next) => {
                    setAnswer(next);
                    // The answer is the whole question, so it starts from every event. One the trail
                    // can't give clears the chips too, so no earlier filters stand under it as its rows.
                    setView(FILTERS[0].search);
                    setChips(next.filters);
                  }}
                />
                {answer ? (
                  <AuditAnswerNote
                    answer={answer}
                    edited={
                      answer.answerable !== "no" &&
                      !sameFilters(chips, answer.filters)
                    }
                  />
                ) : null}
              </div>
            ) : null}
            {events.isError && !events.isFetchNextPageError ? (
              <div className="px-4">
                <InlineNotice
                  onRetry={() => events.refetch()}
                  retrying={events.isRefetching}
                  title="Couldn't load these events"
                >
                  Check that Supabots is running, then try again.
                </InlineNotice>
              </div>
            ) : (
              <AuditTable
                deploymentName={paths.deploymentName}
                empty={
                  <PageEmpty icon={IconSearch} title="No matches">
                    {filtered
                      ? "No events match this filter yet."
                      : "Nothing has been recorded yet. What your Bots do shows here."}
                  </PageEmpty>
                }
                events={rows}
                footer={
                  events.hasNextPage ? (
                    <div className="flex flex-col items-center gap-2 px-4 py-3">
                      {events.isFetchNextPageError ? (
                        <p className="text-destructive text-sm" role="alert">
                          Couldn't load older events. Try again.
                        </p>
                      ) : null}
                      <Button
                        aria-busy={events.isFetchingNextPage}
                        disabled={events.isFetchingNextPage}
                        onClick={() => events.fetchNextPage()}
                        size="sm"
                        variant="secondary"
                      >
                        Show older events
                      </Button>
                    </div>
                  ) : null
                }
                loading={events.isPending}
                moreToLoad={events.hasNextPage}
                nameFor={nameFor}
                query={query}
                storedNames={edition !== "personal"}
                {...(ask ? { rowAction: whyFor } : {})}
                toolbar={({ count, filters }) => (
                  <div className="flex shrink-0 flex-col gap-2 px-4 pb-3">
                    {/*
                     * Two lines. Finding and taking away: the search, then Refresh and Export at the
                     * far end. Then what is shown: the view, the filters, and how many rows that is.
                     */}
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="relative min-w-0 flex-1 sm:max-w-72">
                        <IconSearch className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          aria-label="Search events"
                          className="h-8 pl-9"
                          onChange={(event) => setQuery(event.target.value)}
                          placeholder="Search events…"
                          type="search"
                          value={query}
                        />
                      </div>
                      <div className="ml-auto flex items-center gap-2">
                        <Button
                          aria-busy={events.isRefetching}
                          onClick={() => events.refetch()}
                          size="sm"
                          variant="outline"
                        >
                          <IconRefresh
                            className={cn(
                              events.isRefetching &&
                                "animate-spin motion-reduce:animate-none",
                            )}
                          />
                          <span className="max-sm:sr-only">Refresh</span>
                        </Button>
                        <Button
                          disabled={exporting}
                          onClick={exportCsv}
                          size="sm"
                          variant="outline"
                        >
                          <IconDownload />
                          {/* Named for a screen reader on a phone, where the row has no room for it. */}
                          <span className="max-sm:sr-only">
                            {exporting ? "Exporting…" : "Export CSV"}
                          </span>
                        </Button>
                      </div>
                      <div className="flex basis-full flex-wrap items-center gap-2">
                        {/*
                         * The saved views are one control with one answer, so they are the kit's
                         * segmented tabs, by label: "Everything" asks for no filter, and a tab's value
                         * can't be empty. Five do not fit a phone or a narrow window, where the same
                         * choice is a menu.
                         */}
                        <div className="hidden xl:flex">
                          <SegmentedTabs
                            aria-label="View"
                            onValueChange={(next) =>
                              setView(
                                FILTERS.find((filter) => filter.label === next)
                                  ?.search ?? FILTERS[0].search,
                              )
                            }
                            options={VIEW_TABS}
                            size="sm"
                            value={
                              FILTERS.find((filter) => filter.search === view)
                                ?.label ?? FILTERS[0].label
                            }
                          />
                        </div>
                        <div className="xl:hidden">
                          {/* By label: "Everything" asks for no filter, and a menu's value can't be empty. */}
                          <Select
                            onValueChange={(next) =>
                              setView(
                                FILTERS.find((filter) => filter.label === next)
                                  ?.search ?? FILTERS[0].search,
                              )
                            }
                            value={
                              FILTERS.find((filter) => filter.search === view)
                                ?.label ?? FILTERS[0].label
                            }
                          >
                            <SelectTrigger aria-label="View" className="h-8">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {FILTERS.map((filter) => (
                                <SelectItem
                                  key={filter.label}
                                  value={filter.label}
                                >
                                  {filter.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        {/* Beside the other filters, on the line that wraps: it narrows what is asked for. */}
                        {bot && !ask ? (
                          <Button
                            aria-label={`Show every Bot, not only ${nameFor(bot)}`}
                            onClick={onClearBot}
                            size="sm"
                            variant="outline"
                          >
                            Only {nameFor(bot)}
                            <IconX />
                          </Button>
                        ) : null}
                        {/*
                         * Admin's one set of filters: the answer's chips and Add filter, asked of the
                         * server. Anywhere else, the buttons that narrow the rows already loaded.
                         */}
                        {ask ? (
                          <AuditFilterChips
                            filters={chips}
                            labels={answer?.labels ?? NO_LABELS}
                            nameFor={nameFor}
                            onChange={setChips}
                            onOpen={() => setVocabularyWanted(true)}
                            vocabulary={vocabulary}
                          />
                        ) : (
                          filters
                        )}
                        <span
                          className="ml-auto text-muted-foreground text-xs tabular-nums"
                          data-audit-count
                        >
                          {events.isPending ? null : count}
                        </span>
                      </div>
                    </div>
                    {exportError ? (
                      <InlineNotice>{exportError}</InlineNotice>
                    ) : null}
                    {exportCapped ? (
                      <div role="status">
                        <InlineNotice tone="info">
                          The file has the newest{" "}
                          {exportCapped.toLocaleString()} events, not all of
                          them. Narrow the filter or dates to export the rest.
                        </InlineNotice>
                      </div>
                    ) : null}
                  </div>
                )}
              />
            )}
          </div>
          {children ? <div className="px-4 pb-16">{children}</div> : null}
        </div>
      )}
    </PageShell>
  );
}
