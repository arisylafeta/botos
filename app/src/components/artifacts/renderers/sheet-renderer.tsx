import {
  IconAlertCircle,
  IconArrowDown,
  IconArrowsSort,
  IconArrowUp,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconSearch,
  IconTable,
  IconX,
} from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import {
  type ParsedSheet,
  type ParsedWorkbook,
  parseSpreadsheet,
  sheetToCsv,
} from "./sheet-parser";
import type { ArtifactRendererProps } from "./types";

type SortDirection = "asc" | "desc";

interface SortState {
  columnIndex: number;
  direction: SortDirection;
}

interface IndexedRow {
  id: string;
  cells: string[];
}

interface IndexedColumn {
  id: string;
  index: number;
  label: string;
  isNumeric: boolean;
}

export const SHEET_PAGE_SIZE = 200;
export const SHEET_MAX_VISIBLE_COLS = 200;

const NUMERIC_PATTERN =
  /^[+-]?[$€£¥]?[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;

/**
 * Parses a spreadsheet cell string as a finite number when it represents a
 * plain number, currency figure, comma-grouped number, or percentage.
 */
export function parseNumericValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || !NUMERIC_PATTERN.test(trimmed)) {
    return null;
  }
  const normalized = trimmed.replace(/[$€£¥,%]/g, "");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function sanitizeFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\.[a-z0-9]{1,6}$/i, "")
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "spreadsheet";
}

function formatSummaryLabel(
  visibleRows: number,
  totalRows: number,
  colCount: number,
  isFiltered: boolean,
): string {
  const colLabel = `${colCount} ${colCount === 1 ? "col" : "cols"}`;
  if (isFiltered) {
    return `${visibleRows} / ${totalRows} ${totalRows === 1 ? "row" : "rows"} · ${colLabel}`;
  }
  return `${totalRows} ${totalRows === 1 ? "row" : "rows"} · ${colLabel}`;
}

export function SheetRenderer({ snapshot }: ArtifactRendererProps) {
  const [workbook, setWorkbook] = useState<ParsedWorkbook | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [activeSheetIndex, setActiveSheetIndex] = useState<number>(0);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [sortState, setSortState] = useState<SortState | null>(null);
  const [pageIndex, setPageIndex] = useState<number>(0);
  const [copiedCellKey, setCopiedCellKey] = useState<string | null>(null);

  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevArtifactIdRef = useRef<string>(snapshot.id);

  // Reset interactive view state cleanly whenever the user switches artifacts.
  useEffect(() => {
    if (prevArtifactIdRef.current !== snapshot.id) {
      prevArtifactIdRef.current = snapshot.id;
      setActiveSheetIndex(0);
      setSearchQuery("");
      setSortState(null);
      setPageIndex(0);
      setCopiedCellKey(null);
    }
  }, [snapshot.id]);

  // Clean up any pending copy-feedback timer on unmount.
  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current !== null) {
        clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  // Parse workbook whenever snapshot content changes.
  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);

    parseSpreadsheet(snapshot)
      .then((parsed) => {
        if (cancelled) return;
        setWorkbook(parsed);
        setActiveSheetIndex((current) =>
          parsed.sheets.length > 0 && current < parsed.sheets.length
            ? current
            : 0,
        );
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setWorkbook(null);
        setError(
          err instanceof Error
            ? err.message
            : "Unable to parse this spreadsheet.",
        );
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [snapshot]);

  const sheetTabs = useMemo(
    () =>
      (workbook?.sheets ?? []).map((sheet, index) => ({
        id: `${sheet.name}-${index}`,
        name: sheet.name,
        index,
      })),
    [workbook],
  );

  const activeSheet: ParsedSheet | null = useMemo(() => {
    if (!workbook || workbook.sheets.length === 0) return null;
    return workbook.sheets[activeSheetIndex] ?? workbook.sheets[0] ?? null;
  }, [workbook, activeSheetIndex]);

  const { columns, totalColCount } = useMemo(() => {
    if (!activeSheet) {
      return { columns: [] as IndexedColumn[], totalColCount: 0 };
    }
    let maxCols = activeSheet.headers.length;
    for (const row of activeSheet.rows) {
      if (row.length > maxCols) {
        maxCols = row.length;
      }
    }
    const visibleColCount = Math.min(maxCols, SHEET_MAX_VISIBLE_COLS);
    const result: IndexedColumn[] = [];
    for (let i = 0; i < visibleColCount; i++) {
      const label = activeSheet.headers[i] ?? `Column ${i + 1}`;
      let nonEmptyCount = 0;
      let numericCount = 0;
      for (const row of activeSheet.rows) {
        const val = row[i] ?? "";
        if (val.trim().length > 0) {
          nonEmptyCount += 1;
          if (parseNumericValue(val) !== null) {
            numericCount += 1;
          }
        }
      }
      const isNumeric =
        nonEmptyCount > 0 && numericCount / nonEmptyCount >= 0.8;
      result.push({
        id: `col-${i}`,
        index: i,
        label,
        isNumeric,
      });
    }
    return { columns: result, totalColCount: maxCols };
  }, [activeSheet]);

  const indexedRows: IndexedRow[] = useMemo(() => {
    if (!activeSheet) return [];
    return activeSheet.rows.map((cells, idx) => ({
      id: `row-${idx}`,
      cells,
    }));
  }, [activeSheet]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const displayedRows: IndexedRow[] = useMemo(() => {
    const filtered = normalizedQuery
      ? indexedRows.filter((entry) =>
          entry.cells.some((cell) =>
            cell.toLowerCase().includes(normalizedQuery),
          ),
        )
      : indexedRows;

    if (!sortState) {
      return filtered;
    }

    const { columnIndex, direction } = sortState;
    const multiplier = direction === "asc" ? 1 : -1;

    return [...filtered].sort((a, b) => {
      const rawA = (a.cells[columnIndex] ?? "").trim();
      const rawB = (b.cells[columnIndex] ?? "").trim();

      const emptyA = rawA.length === 0;
      const emptyB = rawB.length === 0;
      if (emptyA && emptyB) return 0;
      if (emptyA) return 1;
      if (emptyB) return -1;

      const numA = parseNumericValue(rawA);
      const numB = parseNumericValue(rawB);
      if (numA !== null && numB !== null) {
        if (numA !== numB) {
          return (numA - numB) * multiplier;
        }
        return 0;
      }

      return (
        rawA.localeCompare(rawB, undefined, {
          numeric: true,
          sensitivity: "base",
        }) * multiplier
      );
    });
  }, [indexedRows, normalizedQuery, sortState]);

  const handleToggleSort = useCallback((columnIndex: number) => {
    setPageIndex(0);
    setSortState((prev) => {
      if (!prev || prev.columnIndex !== columnIndex) {
        return { columnIndex, direction: "asc" };
      }
      if (prev.direction === "asc") {
        return { columnIndex, direction: "desc" };
      }
      return null;
    });
  }, []);

  const handleSelectSheet = useCallback((index: number) => {
    setActiveSheetIndex(index);
    setSortState(null);
    setPageIndex(0);
    setCopiedCellKey(null);
  }, []);

  const handleSearchChange = useCallback((value: string) => {
    setSearchQuery(value);
    setPageIndex(0);
  }, []);

  const handleCopyCell = useCallback((cellKey: string, value: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(value).catch(() => {
        // Ignore clipboard permission errors in restricted contexts.
      });
    }
    setCopiedCellKey(cellKey);
    if (copyTimeoutRef.current !== null) {
      clearTimeout(copyTimeoutRef.current);
    }
    copyTimeoutRef.current = setTimeout(() => {
      setCopiedCellKey(null);
      copyTimeoutRef.current = null;
    }, 1500);
  }, []);

  const handleExportCsv = useCallback(() => {
    if (!activeSheet) return;
    const csv = sheetToCsv(activeSheet);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const baseName = sanitizeFilename(
      workbook && workbook.sheets.length > 1
        ? `${snapshot.title || "spreadsheet"}-${activeSheet.name}`
        : snapshot.title || activeSheet.name,
    );
    link.href = objectUrl;
    link.download = `${baseName}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }, [activeSheet, snapshot.title, workbook]);

  if (isLoading) {
    return (
      <div
        aria-label="Loading spreadsheet"
        className="flex min-h-0 flex-1 flex-col gap-3 bg-background p-4"
        data-slot="sheet-renderer-loading"
        role="status"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="h-9 w-48 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
          <div className="flex items-center gap-2">
            <div className="h-8 w-28 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
            <div className="h-8 w-24 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
          </div>
        </div>
        <div className="flex flex-1 flex-col gap-2 rounded-xl border border-border/35 bg-card/40 p-2">
          <div className="h-7 w-full animate-pulse rounded-[4px] bg-muted motion-reduce:animate-none" />
          <div className="h-7 w-full animate-pulse rounded-[4px] bg-muted/70 motion-reduce:animate-none" />
          <div className="h-7 w-5/6 animate-pulse rounded-[4px] bg-muted/50 motion-reduce:animate-none" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 bg-background p-6 text-center"
        data-slot="sheet-renderer-error"
        role="alert"
      >
        <IconAlertCircle
          aria-hidden="true"
          className="size-7 text-destructive"
        />
        <p className="font-medium text-foreground text-sm">
          Couldn&apos;t render spreadsheet
        </p>
        <p className="max-w-md text-muted-foreground text-xs leading-relaxed">
          {error}
        </p>
      </div>
    );
  }

  const isEmpty =
    !activeSheet || (columns.length === 0 && activeSheet.rows.length === 0);

  if (isEmpty) {
    return (
      <div
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 bg-background p-6 text-center"
        data-slot="sheet-renderer-empty"
      >
        <IconTable
          aria-hidden="true"
          className="size-7 text-muted-foreground/70"
        />
        <p className="font-medium text-foreground text-sm">
          This spreadsheet is empty
        </p>
        <p className="text-muted-foreground text-xs">
          No columns or rows were found in this file.
        </p>
      </div>
    );
  }

  const totalRows = indexedRows.length;
  const isFiltered = normalizedQuery.length > 0;
  const summaryLabel = formatSummaryLabel(
    displayedRows.length,
    totalRows,
    totalColCount,
    isFiltered,
  );
  const isColumnsCapped = totalColCount > SHEET_MAX_VISIBLE_COLS;
  const hasMultipleSheets = sheetTabs.length > 1;
  const totalPages = Math.max(
    1,
    Math.ceil(displayedRows.length / SHEET_PAGE_SIZE),
  );
  const clampedPageIndex = Math.min(pageIndex, totalPages - 1);
  const pageStart = clampedPageIndex * SHEET_PAGE_SIZE;
  const pageEnd = Math.min(pageStart + SHEET_PAGE_SIZE, displayedRows.length);
  const pageRows = displayedRows.slice(pageStart, pageEnd);
  const isPaginated = displayedRows.length > SHEET_PAGE_SIZE;

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground"
      data-slot="sheet-renderer"
    >
      {/* Top toolbar: search input, row × col summary pill, Export CSV button */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-border/35 border-b bg-card/40 px-3 py-2">
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <IconSearch
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            aria-label="Search rows"
            className={cn(
              "liquid-field h-11 w-full rounded-full border border-input bg-background pr-11 pl-8 text-base text-foreground sm:h-8 sm:pr-8 sm:text-xs",
              "placeholder:text-muted-foreground",
              "transition-colors motion-reduce:transition-none",
              "focus-visible:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/20",
            )}
            onChange={(event) => handleSearchChange(event.target.value)}
            placeholder="Search rows…"
            type="text"
            value={searchQuery}
          />
          {searchQuery.length > 0 ? (
            <button
              aria-label="Clear search"
              className="absolute top-1/2 right-0 flex size-11 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none sm:right-1.5 sm:size-6"
              onClick={() => handleSearchChange("")}
              type="button"
            >
              <IconX aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isColumnsCapped ? (
            <span
              className="inline-flex items-center rounded-full border border-border bg-muted px-2.5 py-1 font-medium text-muted-foreground text-xs tabular-nums"
              data-slot="sheet-col-cap-pill"
            >
              Showing {SHEET_MAX_VISIBLE_COLS} of {totalColCount} columns
            </span>
          ) : null}

          <output
            aria-live="polite"
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary px-2.5 py-1 font-medium text-muted-foreground text-xs tabular-nums"
            data-slot="sheet-summary-pill"
          >
            {copiedCellKey ? (
              <span className="inline-flex items-center gap-1 text-foreground">
                <IconCheck aria-hidden="true" className="size-3 text-ring" />
                Copied
              </span>
            ) : (
              summaryLabel
            )}
          </output>

          <button
            className={cn(
              "inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border bg-secondary px-3 font-medium text-foreground text-xs sm:min-h-8",
              "transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none",
            )}
            onClick={handleExportCsv}
            type="button"
          >
            <IconDownload aria-hidden="true" className="size-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Multi-sheet tab bar */}
      {hasMultipleSheets ? (
        <div
          aria-label="Workbook sheets"
          className="flex items-center gap-1 overflow-x-auto border-border/35 border-b bg-card/20 px-3 py-1.5"
          data-slot="sheet-tab-bar"
          role="tablist"
        >
          {sheetTabs.map((tab) => {
            const isSelected = tab.index === activeSheetIndex;
            return (
              <button
                aria-selected={isSelected}
                className={cn(
                  "inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-xs transition-colors sm:min-h-7",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none",
                  isSelected
                    ? "border border-border bg-accent font-medium text-foreground"
                    : "border border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
                key={tab.id}
                onClick={() => handleSelectSheet(tab.index)}
                role="tab"
                type="button"
              >
                {tab.name}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Scrollable interactive grid */}
      <div
        className="min-h-0 min-w-0 flex-1 overflow-auto"
        data-slot="sheet-grid-scroll"
      >
        {displayedRows.length === 0 && isFiltered ? (
          <div
            className="flex flex-col items-center justify-center gap-2.5 p-8 text-center"
            data-slot="sheet-search-empty"
          >
            <p className="text-muted-foreground text-sm">
              No rows match &ldquo;{searchQuery.trim()}&rdquo;.
            </p>
            <button
              className="inline-flex min-h-11 items-center rounded-full border border-border bg-secondary px-3.5 font-medium text-foreground text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none sm:min-h-8"
              onClick={() => handleSearchChange("")}
              type="button"
            >
              Clear search
            </button>
          </div>
        ) : (
          <table
            className="w-full border-separate border-spacing-0 text-xs"
            data-slot="sheet-table"
          >
            <thead>
              <tr>
                <th
                  aria-label="Row number"
                  className="sticky top-0 left-0 z-20 w-11 min-w-11 border-border/35 border-r border-b bg-card px-2 py-1.5 text-right font-medium text-muted-foreground tabular-nums"
                  scope="col"
                >
                  #
                </th>
                {columns.map((col) => {
                  const isSorted = sortState?.columnIndex === col.index;
                  const direction = isSorted ? sortState.direction : null;
                  const ariaSort =
                    direction === "asc"
                      ? "ascending"
                      : direction === "desc"
                        ? "descending"
                        : "none";

                  return (
                    <th
                      aria-sort={ariaSort}
                      className="sticky top-0 z-10 border-border/35 border-r border-b bg-card p-0 last:border-r-0"
                      key={col.id}
                      scope="col"
                    >
                      <button
                        className={cn(
                          "flex min-h-11 w-full items-center gap-1.5 px-2.5 font-medium text-[12px] text-foreground transition-colors sm:h-8 sm:min-h-8",
                          "hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset motion-reduce:transition-none",
                          col.isNumeric
                            ? "justify-end text-right"
                            : "justify-between text-left",
                        )}
                        onClick={() => handleToggleSort(col.index)}
                        type="button"
                      >
                        <span className="truncate">{col.label}</span>
                        <span
                          aria-hidden="true"
                          className={cn(
                            "inline-flex shrink-0 items-center",
                            isSorted ? "text-ring" : "text-muted-foreground/50",
                          )}
                        >
                          {direction === "asc" ? (
                            <IconArrowUp className="size-3.5" />
                          ) : direction === "desc" ? (
                            <IconArrowDown className="size-3.5" />
                          ) : (
                            <IconArrowsSort className="size-3.5" />
                          )}
                        </span>
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {pageRows.map((rowEntry, displayIdx) => (
                <tr
                  className="group transition-colors hover:bg-muted/40 motion-reduce:transition-none"
                  key={rowEntry.id}
                >
                  <th
                    className="sticky left-0 z-10 border-border/35 border-r border-b bg-card px-2 py-1.5 text-right font-normal text-muted-foreground tabular-nums group-hover:bg-muted"
                    scope="row"
                  >
                    {pageStart + displayIdx + 1}
                  </th>
                  {columns.map((col) => {
                    const value = rowEntry.cells[col.index] ?? "";
                    const cellKey = `${rowEntry.id}-${col.id}`;
                    const isCopied = copiedCellKey === cellKey;
                    const isNumericCell =
                      col.isNumeric || parseNumericValue(value) !== null;

                    return (
                      <td
                        className="max-w-72 border-border/35 border-r border-b p-0 last:border-r-0"
                        key={col.id}
                      >
                        <button
                          aria-label={
                            value
                              ? `Copy ${col.label}: ${value}`
                              : `Empty cell in ${col.label}`
                          }
                          className={cn(
                            "flex w-full items-center gap-1.5 px-3 py-1.5 text-foreground transition-colors max-md:min-h-11",
                            "hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset motion-reduce:transition-none",
                            isNumericCell
                              ? "justify-end text-right tabular-nums"
                              : "justify-start text-left",
                            isCopied && "bg-ring/10",
                          )}
                          onClick={() => handleCopyCell(cellKey, value)}
                          title={value || undefined}
                          type="button"
                        >
                          <span className="truncate">{value}</span>
                          {isCopied ? (
                            <IconCheck
                              aria-hidden="true"
                              className="size-3 shrink-0 text-ring"
                            />
                          ) : null}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination controls when row count exceeds SHEET_PAGE_SIZE */}
      {isPaginated ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-border/35 border-t bg-card/40 px-3 py-2 text-xs"
          data-slot="sheet-pagination"
        >
          <span className="text-muted-foreground tabular-nums">
            Showing {pageStart + 1}–{pageEnd} of {displayedRows.length} rows
          </span>
          <div className="flex items-center gap-1.5">
            <button
              aria-label="Previous page"
              className={cn(
                "inline-flex min-h-11 items-center gap-1 rounded-full border border-border bg-secondary px-3 font-medium text-foreground text-xs sm:min-h-8",
                "transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none",
                "disabled:pointer-events-none disabled:opacity-45",
              )}
              disabled={clampedPageIndex === 0}
              onClick={() =>
                setPageIndex((prev) =>
                  Math.max(0, Math.min(prev, totalPages - 1) - 1),
                )
              }
              type="button"
            >
              <IconChevronLeft aria-hidden="true" className="size-3.5" />
              <span>Prev</span>
            </button>
            <span className="px-1.5 font-medium text-muted-foreground tabular-nums">
              Page {clampedPageIndex + 1} of {totalPages}
            </span>
            <button
              aria-label="Next page"
              className={cn(
                "inline-flex min-h-11 items-center gap-1 rounded-full border border-border bg-secondary px-3 font-medium text-foreground text-xs sm:min-h-8",
                "transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none",
                "disabled:pointer-events-none disabled:opacity-45",
              )}
              disabled={clampedPageIndex >= totalPages - 1}
              onClick={() =>
                setPageIndex((prev) =>
                  Math.min(totalPages - 1, Math.min(prev, totalPages - 1) + 1),
                )
              }
              type="button"
            >
              <span>Next</span>
              <IconChevronRight aria-hidden="true" className="size-3.5" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
