import {
  IconArrowDown,
  IconArrowUp,
  IconCirclePlus,
  IconSearch,
} from "@tabler/icons-react";
import {
  type ColumnDef,
  type ColumnFiltersState,
  columnFilteringFeature,
  createFilteredRowModel,
  createSortedRowModel,
  globalFilteringFeature,
  rowSortingFeature,
  type SortingState,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";
import type * as React from "react";
import { useMemo, useState } from "react";
import { PageEmpty } from "@/components/layout/page-shell";
import { Loading, ShimmerBar } from "@/components/liquid";
import { StatusPill, surface } from "@/components/manage/liquid-parts";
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
  whatText,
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
const features = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
});

type NameFor = (botId: string) => string;

/** Only the hidden `search` column takes part in search; it holds every visible word of the row. */
const SEARCHABLE = new Set(["search"]);

/**
 * Columns that exist to be searched or filtered by and are not drawn as columns of their own. Who
 * started a row is drawn under its Bot (`WhoCell`), and still has a column for the Started by filter.
 */
const UNDRAWN = new Set(["search", "startedBy"]);

const INITIAL_SORT: SortingState = [{ id: "when", desc: true }];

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
  const [sorting, setSorting] = useState<SortingState>(INITIAL_SORT);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  // The person reading the page: a row they started says "you", not their email.
  const viewer = useQuery(currentUserQueryOptions()).data?.email ?? null;
  const columns = useMemo(
    () => auditColumns(nameFor, storedNames, deploymentName, viewer, rowAction),
    [nameFor, storedNames, deploymentName, viewer, rowAction],
  );
  const table = useTable({
    features,
    columns,
    data: events,
    getRowId: (event) => event.id,
    state: { sorting, globalFilter: query, columnFilters },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    enableSortingRemoval: false,
    globalFilterFn: (row, _columnId, value: string) =>
      row
        .getValue<string>("search")
        .includes(String(value).trim().toLowerCase()),
    getColumnCanGlobalFilter: (column) => SEARCHABLE.has(column.id),
  });
  const rows = table.getRowModel().rows;

  return (
    <>
      {toolbar({
        count: countLabel(rows.length, events.length, moreToLoad),
        filters: FACETS.map((facet) => {
          const column = table.getColumn(facet.id);
          const selected = (column?.getFilterValue() as string[]) ?? [];
          return (
            <Facet
              key={facet.id}
              onChange={(next) =>
                column?.setFilterValue(next.length > 0 ? next : undefined)
              }
              options={tally(events, (event) =>
                String(column?.accessorFn?.(event, 0) ?? ""),
              )}
              selected={selected}
              title={facet.title}
            />
          );
        }),
      })}
      {loading ? (
        <AuditTableShimmer />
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
              {table.getHeaderGroups().map((group) => (
                <TableRow
                  className="border-0 hover:bg-transparent"
                  key={group.id}
                >
                  {group.headers
                    .filter((header) => !UNDRAWN.has(header.column.id))
                    .map((header) => (
                      <TableHead
                        className={cn(
                          "h-9 font-medium text-xs",
                          header.column.id === "mark" && "w-8 pr-0 pl-4",
                          header.column.id === "decision" && "pr-4",
                        )}
                        key={header.id}
                      >
                        {header.isPlaceholder ? null : (
                          <table.FlexRender header={header} />
                        )}
                      </TableHead>
                    ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody className="max-sm:block">
              {rows.map((row) => {
                const outcome = outcomeOf(row.original);
                return (
                  <TableRow
                    className={cn(ROW, ROW_STACKED, OUTCOME_ROW[outcome])}
                    data-outcome={outcome}
                    key={row.id}
                  >
                    {row
                      .getAllCells()
                      .filter((cell) => !UNDRAWN.has(cell.column.id))
                      .map((cell) => (
                        <TableCell
                          className={cn(
                            "py-2.5 max-sm:block max-sm:p-0",
                            // On a phone the decision's pill carries the outcome's colour, so
                            // the dot gives its width back to the words.
                            cell.column.id === "mark" &&
                              "w-8 pr-0 pl-4 max-sm:hidden",
                            cell.column.id === "when" &&
                              "whitespace-nowrap text-[0.8125rem] text-muted-foreground tabular-nums max-sm:col-start-2 max-sm:row-span-2 max-sm:row-start-1 max-sm:text-right",
                            cell.column.id === "what" &&
                              "max-sm:col-start-1 max-sm:row-start-1",
                            // Room for a Bot's name and "Started by a person" on a line each; a longer
                            // name wraps. Without it the column gave way to Decision's longer lines.
                            cell.column.id === "bot" &&
                              "min-w-40 xl:min-w-52 max-sm:col-start-1 max-sm:row-start-2 max-sm:flex max-sm:min-w-0 max-sm:flex-wrap max-sm:items-baseline max-sm:gap-x-2 max-sm:[&>div:empty]:hidden",
                            // Room for a reason line such as "Stopped by: Bots may not visit social
                            // media sites" on a line or two. Without it the column got what What, whose
                            // longest rows never wrap, left over: about 150px at 1280, and the rule's
                            // name ran to three lines.
                            cell.column.id === "decision" &&
                              "min-w-64 pr-4 max-sm:col-span-2 max-sm:col-start-1 max-sm:row-start-3 max-sm:min-w-0",
                          )}
                          data-column={cell.column.id}
                          key={cell.id}
                        >
                          <table.FlexRender cell={cell} />
                        </TableCell>
                      ))}
                  </TableRow>
                );
              })}
              {footer ? (
                <TableRow className="border-0 hover:bg-transparent max-sm:block">
                  <TableCell
                    className="p-0 max-sm:block"
                    colSpan={columns.length - UNDRAWN.size}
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

const SHIMMER_ROWS = [
  { what: 132, on: 88, decision: 168 },
  { what: 168, on: 120, decision: 96 },
  { what: 112, on: 72, decision: 204 },
  { what: 148, on: 104, decision: 132 },
  { what: 124, on: 96, decision: 180 },
  { what: 176, on: 64, decision: 112 },
  { what: 136, on: 112, decision: 156 },
  { what: 120, on: 80, decision: 196 },
] as const;

/**
 * The table before its first page arrives: the same card, header strip and two-line rows, so the
 * rows land where the bars were.
 */
function AuditTableShimmer() {
  return (
    <Loading
      className={cn(
        surface.card,
        "mx-4 mb-4 flex min-h-0 flex-1 flex-col overflow-hidden",
      )}
      label="Loading events"
    >
      <div
        aria-hidden="true"
        className="grid h-9 shrink-0 grid-cols-[0.5rem_5.5rem_minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.5fr)] items-center gap-x-6 px-4 shadow-[inset_0_-1px_0_var(--glass-hairline)] max-sm:hidden"
      >
        <span />
        <ShimmerBar h={8} w={36} />
        <ShimmerBar h={8} w={32} />
        <ShimmerBar h={8} w={24} />
        <ShimmerBar h={8} w={52} />
      </div>
      {SHIMMER_ROWS.map((row, index) => (
        <div
          className={cn(
            ROW,
            "grid shrink-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 px-4 py-3 sm:grid-cols-[0.5rem_5.5rem_minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.5fr)] sm:gap-x-6 sm:py-2.5",
          )}
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
          key={index}
        >
          <ShimmerBar className="mt-1.5 max-sm:hidden" h={8} round w={8} />
          <div className="flex flex-col gap-2 py-1 max-sm:order-3 max-sm:items-end">
            <ShimmerBar h={10} w={60} />
            <ShimmerBar h={8} w={76} />
          </div>
          <div className="flex min-w-0 flex-col gap-2 py-1">
            <ShimmerBar h={10} w={row.what} />
            <ShimmerBar h={8} w={row.on} />
          </div>
          <div className="flex flex-col gap-2 py-1 max-sm:hidden">
            <ShimmerBar h={10} w={72} />
            <ShimmerBar h={8} w={104} />
          </div>
          <div className="py-1 max-sm:order-4 max-sm:col-span-2">
            <ShimmerBar className="max-sm:hidden" h={10} w={row.decision} />
            <ShimmerBar
              className="sm:hidden"
              h={20}
              radius={10}
              w={row.on + 24}
            />
          </div>
        </div>
      ))}
    </Loading>
  );
}

/** A row passes when its value is one of those ticked. */
function anyOf(
  row: { getValue: <T>(id: string) => T },
  columnId: string,
  value: string[],
): boolean {
  return value.includes(row.getValue<string>(columnId));
}

/** Each value a column holds across the loaded events, with how many rows have it, most first. */
function tally(
  events: AuditEvent[],
  valueFor: (event: AuditEvent) => string,
): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const event of events) {
    const value = valueFor(event);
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

function auditColumns(
  nameFor: NameFor,
  storedNames: boolean,
  deployment: string,
  viewer: string | null,
  rowAction?: (event: AuditEvent) => React.ReactNode,
): ColumnDef<typeof features, AuditEvent>[] {
  return [
    {
      id: "mark",
      accessorFn: (event) => OUTCOME_LABEL[outcomeOf(event)],
      filterFn: anyOf,
      header: () => <span className="sr-only">Outcome</span>,
      cell: ({ row }) => (
        <span
          aria-hidden
          className={cn(
            "mt-1.5 block size-2 rounded-full",
            OUTCOME_MARK[outcomeOf(row.original)],
          )}
        />
      ),
      enableSorting: false,
    },
    {
      id: "when",
      accessorFn: (event) => Date.parse(event.createdAt),
      header: ({ column }) => {
        const sorted = column.getIsSorted();
        return (
          <button
            className="liquid-focus -mx-1 inline-flex items-center gap-1 rounded-xs px-1 hover:text-foreground"
            onClick={column.getToggleSortingHandler()}
            type="button"
          >
            When
            {sorted === "asc" ? (
              <IconArrowUp className="size-3.5" />
            ) : (
              <IconArrowDown className="size-3.5" />
            )}
            <span className="sr-only">
              {sorted === "asc" ? ", oldest first" : ", newest first"}
            </span>
          </button>
        );
      },
      cell: ({ row }) => <WhenCell event={row.original} />,
      sortFn: (a, b, id) => a.getValue<number>(id) - b.getValue<number>(id),
    },
    {
      id: "what",
      accessorFn: (event) => whatText(event),
      header: "What",
      cell: ({ row }) => (
        <WhatCell event={row.original} storedName={storedNames} />
      ),
      enableSorting: false,
    },
    {
      id: "bot",
      accessorFn: (event) => botText(event, nameFor) || "None",
      filterFn: anyOf,
      header: "Bot",
      cell: ({ row }) => (
        <WhoCell
          deployment={deployment}
          event={row.original}
          nameFor={nameFor}
          viewer={viewer}
        />
      ),
      enableSorting: false,
    },
    {
      id: "startedBy",
      accessorFn: (event) => startedByText(event, nameFor, deployment, viewer),
      filterFn: anyOf,
      header: () => null,
      cell: () => null,
      enableSorting: false,
    },
    {
      id: "decision",
      header: "Decision",
      cell: ({ row }) => (
        <>
          <DecisionCell event={row.original} storedNames={storedNames} />
          {rowAction?.(row.original)}
        </>
      ),
      enableSorting: false,
    },
    {
      id: "search",
      accessorFn: (event) => searchTextOf(event, nameFor, deployment, viewer),
      header: () => null,
      cell: () => null,
      enableSorting: false,
    },
  ];
}
