import {
  IconArrowDown,
  IconArrowUp,
  IconCirclePlus,
  IconSearch,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import type * as React from "react";
import { useMemo, useState } from "react";
import { PageEmpty } from "@/components/layout/page-shell";
import { StatusPill } from "@/components/manage/liquid-parts";
import { TableSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { type AuditOutcome, outcomeOf } from "@/lib/audit/outcome";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { cn } from "@/lib/utils";
import {
  type AuditEvent,
  botText,
  DecisionCell,
  OUTCOME_MARK,
  OUTCOME_ROW,
  searchTextOf,
  startedByText,
  WhatCell,
  WhenCell,
  WhoCell,
} from "./audit-cells";

/**
 * The audit log as a table: newest first, sortable by time, searchable across everything a row
 * shows. Sorting and search act on the events already loaded; the saved views above it are what
 * ask the server for a different set.
 *
 * One rounded card holds it, and the card's own container is the scroller. No rule runs the width of
 * it: the header is a tonal strip, and rows are parted by a hairline that stops short of both edges.
 *
 * Under 640px the same table is drawn as stacked events: each row is a small grid of what happened
 * with its time beside it, then the Bot, then the decision, so nothing scrolls sideways. It stays one
 * `<table>` in the document, laid out differently, so a row reads the same at every width.
 */
type NameFor = (botId: string) => string;

const OUTCOME_LABEL: Record<AuditOutcome, string> = {
  allowed: "Allowed",
  refused: "Blocked",
  "did-not-happen": "Did not happen",
};

/**
 * The columns a toolbar button narrows by, each matching any of the values ticked. Like search, they
 * act on the rows already loaded.
 */
const FACETS = [
  { id: "mark", title: "Outcome" },
  { id: "bot", title: "Bot" },
  { id: "startedBy", title: "Started by" },
] as const;

type FacetId = (typeof FACETS)[number]["id"];

const VISIBLE_COLUMNS = 5;

type IndexedAuditRow = {
  event: AuditEvent;
  outcome: AuditOutcome;
  mark: string;
  when: number;
  bot: string;
  startedBy: string;
  search: string;
};

export function AuditTable({
  deploymentName = "this deployment",
  empty,
  events,
  footer,
  loading = false,
  moreToLoad = false,
  nameFor,
  query,
  rowAction,
  storedNames = false,
  toolbar,
}: {
  /** What OpenBot itself is called in a row it started: "this deployment" in Admin. */
  deploymentName?: string;
  /** Drawn where the table would be when there are no events at all. */
  empty?: React.ReactNode;
  events: AuditEvent[];
  /** The first page is still on its way: the toolbar is drawn, and bars stand in for the rows. */
  loading?: boolean;
  /** Drawn under the last row, inside the scroll: where older events are asked for. */
  footer?: React.ReactNode;
  /** Whether the server has older events than `events`, so the count says these are the newest. */
  moreToLoad?: boolean;
  nameFor: NameFor;
  query: string;
  /** Whether a row's What shows the trail's stored name on hover: Admin's, not a person's. */
  storedNames?: boolean;
  /** Drawn under a row's Decision: Admin's "Why?" on the rows a control decided. */
  rowAction?: (event: AuditEvent) => React.ReactNode;
  /**
   * Drawn above the table, given how many rows it shows ("3 events", "1 of 3 events", "Newest 50
   * events" while older ones are still to load) and the filter buttons to place beside the search.
   * It stays put; only the rows under it scroll.
   */
  toolbar: (parts: {
    count: string;
    filters: React.ReactNode;
  }) => React.ReactNode;
}) {
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");
  const [facetFilters, setFacetFilters] = useState<Record<FacetId, string[]>>({
    mark: [],
    bot: [],
    startedBy: [],
  });
  // The person reading the page: a row they started says "you", not their email.
  const viewer = useQuery(currentUserQueryOptions()).data?.email ?? null;

  const indexed = useMemo<IndexedAuditRow[]>(
    () =>
      events.map((event) => {
        const outcome = outcomeOf(event);
        return {
          event,
          outcome,
          mark: OUTCOME_LABEL[outcome],
          when: Date.parse(event.createdAt),
          bot: botText(event, nameFor) || "None",
          startedBy: startedByText(event, nameFor, deploymentName, viewer),
          search: searchTextOf(event, nameFor, deploymentName, viewer),
        };
      }),
    [events, nameFor, deploymentName, viewer],
  );

  const facetOptions = useMemo(
    () => ({
      mark: tally(indexed, (row) => row.mark),
      bot: tally(indexed, (row) => row.bot),
      startedBy: tally(indexed, (row) => row.startedBy),
    }),
    [indexed],
  );

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = indexed.filter((row) => {
      if (needle && !row.search.includes(needle)) return false;
      if (
        facetFilters.mark.length > 0 &&
        !facetFilters.mark.includes(row.mark)
      ) {
        return false;
      }
      if (facetFilters.bot.length > 0 && !facetFilters.bot.includes(row.bot)) {
        return false;
      }
      if (
        facetFilters.startedBy.length > 0 &&
        !facetFilters.startedBy.includes(row.startedBy)
      ) {
        return false;
      }
      return true;
    });
    return filtered.sort((a, b) =>
      sortDir === "asc" ? a.when - b.when : b.when - a.when,
    );
  }, [indexed, query, facetFilters, sortDir]);

  return (
    <>
      {toolbar({
        count: countLabel(rows.length, events.length, moreToLoad),
        filters: FACETS.map((facet) => (
          <Facet
            key={facet.id}
            onChange={(next) =>
              setFacetFilters((prev) => ({ ...prev, [facet.id]: next }))
            }
            options={facetOptions[facet.id]}
            selected={facetFilters[facet.id]}
            title={facet.title}
          />
        )),
      })}
      {loading ? (
        <TableSkeleton
          className="mx-4 mb-4 flex-1"
          columns={VISIBLE_COLUMNS}
          label="Loading events"
          lines={2}
          rows={8}
        />
      ) : rows.length === 0 ? (
        <div className="px-4 pb-4">
          {events.length === 0 ? (
            empty
          ) : (
            <>
              <PageEmpty icon={IconSearch} title="No matches">
                Nothing loaded matches this search and these filters.
              </PageEmpty>
              {footer}
            </>
          )}
        </div>
      ) : (
        <div className="mx-4 mb-4 flex min-h-0 flex-1 flex-col">
          {/*
           * The table's own container is the card and the scroller: no second card around it. It
           * lands in the shimmer's place without a fade: the bars and the rows share one geometry,
           * and a fade here left the card empty for a beat beside the toolbar's glass tabs.
           */}
          <Table
            className="max-sm:block"
            containerClassName="min-h-0 flex-1 rounded-card"
          >
            <TableHeader className="max-sm:sr-only">
              <TableRow className="border-0 hover:bg-transparent">
                <TableHead className="h-9 w-8 pr-0 pl-4 font-medium text-xs">
                  <span className="sr-only">Outcome</span>
                </TableHead>
                <TableHead className="h-9 font-medium text-xs">
                  <button
                    className="liquid-focus -mx-1 inline-flex items-center gap-1 rounded-xs px-1 hover:text-foreground"
                    onClick={() =>
                      setSortDir((dir) => (dir === "desc" ? "asc" : "desc"))
                    }
                    type="button"
                  >
                    When
                    {sortDir === "asc" ? (
                      <IconArrowUp className="size-3.5" />
                    ) : (
                      <IconArrowDown className="size-3.5" />
                    )}
                    <span className="sr-only">
                      {sortDir === "asc" ? ", oldest first" : ", newest first"}
                    </span>
                  </button>
                </TableHead>
                <TableHead className="h-9 font-medium text-xs">What</TableHead>
                <TableHead className="h-9 font-medium text-xs">Bot</TableHead>
                <TableHead className="h-9 pr-4 font-medium text-xs">
                  Decision
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="max-sm:block">
              {rows.map(({ event, outcome }) => (
                <TableRow
                  className={cn(ROW, ROW_STACKED, OUTCOME_ROW[outcome])}
                  data-outcome={outcome}
                  key={event.id}
                >
                  <TableCell
                    className="w-8 py-2.5 pr-0 pl-4 max-sm:hidden"
                    data-column="mark"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "mt-1.5 block size-2 rounded-full",
                        OUTCOME_MARK[outcome],
                      )}
                    />
                  </TableCell>
                  <TableCell
                    className="whitespace-nowrap py-2.5 text-[0.8125rem] text-muted-foreground tabular-nums max-sm:col-start-2 max-sm:row-span-2 max-sm:row-start-1 max-sm:block max-sm:p-0 max-sm:text-right"
                    data-column="when"
                  >
                    <WhenCell event={event} />
                  </TableCell>
                  <TableCell
                    className="py-2.5 max-sm:col-start-1 max-sm:row-start-1 max-sm:block max-sm:p-0"
                    data-column="what"
                  >
                    <WhatCell event={event} storedName={storedNames} />
                  </TableCell>
                  {/* Room for a Bot's name and "Started by a person" on a line each; a longer
                      name wraps. Without it the column gave way to Decision's longer lines. */}
                  <TableCell
                    className="min-w-40 py-2.5 xl:min-w-52 max-sm:col-start-1 max-sm:row-start-2 max-sm:flex max-sm:min-w-0 max-sm:flex-wrap max-sm:items-baseline max-sm:gap-x-2 max-sm:p-0 max-sm:[&>div:empty]:hidden"
                    data-column="bot"
                  >
                    <WhoCell
                      deployment={deploymentName}
                      event={event}
                      nameFor={nameFor}
                      viewer={viewer}
                    />
                  </TableCell>
                  {/* Room for a reason line such as "Stopped by: Bots may not visit social
                      media sites" on a line or two. Without it the column got what What, whose
                      longest rows never wrap, left over: about 150px at 1280, and the rule's
                      name ran to three lines. */}
                  <TableCell
                    className="min-w-64 py-2.5 pr-4 max-sm:col-span-2 max-sm:col-start-1 max-sm:row-start-3 max-sm:block max-sm:min-w-0 max-sm:p-0"
                    data-column="decision"
                  >
                    <DecisionCell event={event} storedNames={storedNames} />
                    {rowAction?.(event)}
                  </TableCell>
                </TableRow>
              ))}
              {footer ? (
                <TableRow className="border-0 hover:bg-transparent max-sm:block">
                  <TableCell
                    className="p-0 max-sm:block"
                    colSpan={VISIBLE_COLUMNS}
                  >
                    {footer}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}

/**
 * A row's own separator: a hairline drawn as the row's background, 12px short of both edges, so no
 * rule runs the width of the card. The first row has the header above it and draws none.
 */
const ROW =
  "border-0 bg-[linear-gradient(var(--glass-hairline),var(--glass-hairline))] bg-[length:calc(100%-1.5rem)_1px] bg-[position:0.75rem_0] bg-no-repeat first:bg-none";

/** Under 640px a row is a grid: what happened and the time; the Bot and the decision under. */
const ROW_STACKED =
  "max-sm:grid max-sm:h-auto max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-x-3 max-sm:gap-y-1.5 max-sm:px-4 max-sm:py-3 max-sm:active:bg-surface-pressed";

/** Each value a column holds across the loaded events, with how many rows have it, most first. */
function tally<T>(
  items: readonly T[],
  valueFor: (item: T) => string,
): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const value = valueFor(item);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** A button that opens a list of a column's values to tick, as in a data table's toolbar. */
function Facet({
  title,
  options,
  selected,
  onChange,
}: {
  title: string;
  options: { value: string; count: number }[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" variant="outline" />}>
        <IconCirclePlus className="text-muted-foreground" />
        {title}
        {selected.length > 0 ? (
          <StatusPill className="-mr-1" tone="accent">
            {selected.length === 1
              ? selected[0]
              : `${selected.length} selected`}
          </StatusPill>
        ) : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-52">
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            checked={selected.includes(option.value)}
            key={option.value}
            onCheckedChange={(next) =>
              onChange(
                next
                  ? [...selected, option.value]
                  : selected.filter((value) => value !== option.value),
              )
            }
          >
            <span className="truncate">{option.value}</span>
            <span className="ml-auto text-muted-foreground text-xs tabular-nums">
              {option.count}
            </span>
          </DropdownMenuCheckboxItem>
        ))}
        {selected.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onChange([])}>
              Clear filter
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * How many rows the table is showing, for the toolbar. While the server has older events than those
 * loaded, the count names them the newest, so it never reads as the size of the whole trail.
 */
function countLabel(
  shown: number,
  loaded: number,
  moreToLoad: boolean,
): string {
  const noun = loaded === 1 ? "event" : "events";
  if (moreToLoad) {
    return shown === loaded
      ? `Newest ${loaded} ${noun}`
      : `${shown} of the newest ${loaded} ${noun}`;
  }
  return shown === loaded
    ? `${loaded} ${noun}`
    : `${shown} of ${loaded} ${noun}`;
}
