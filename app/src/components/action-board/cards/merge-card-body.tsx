import {
  type ActionCard,
  SafeHttpUrlSchema,
} from "@openbot/shared/action-card";
import {
  IconChevronDown,
  IconExternalLink,
  IconGitBranch,
} from "@tabler/icons-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { CardInlineRows } from "./card-inline-rows";

export interface MergeCardBodyProps {
  card: ActionCard;
  resolving?: boolean;
  approveLabel?: string;
  rejectLabel?: string;
  onApprove: () => void;
  onReject: () => void;
}

const MAX_VISIBLE_FILES = 5;

function isSafeExternalHttpUrl(url: string | undefined): url is string {
  return typeof url === "string" && SafeHttpUrlSchema.safeParse(url).success;
}

function fileStatusTone(status: "added" | "modified" | "deleted" | "renamed") {
  switch (status) {
    case "added":
      return { dot: "bg-emerald-500", label: "Added" };
    case "deleted":
      return { dot: "bg-destructive", label: "Deleted" };
    case "renamed":
      return { dot: "bg-sky-500", label: "Renamed" };
    default:
      return { dot: "bg-amber-500", label: "Modified" };
  }
}

export function MergeCardBody({
  card,
  resolving = false,
  approveLabel,
  rejectLabel = "Request changes",
  onApprove,
  onReject,
}: MergeCardBodyProps) {
  const [showAllFiles, setShowAllFiles] = useState(false);
  const [patchOpen, setPatchOpen] = useState(false);

  const preview = card.preview?.type === "diff" ? card.preview : null;
  const resolvedApproveLabel =
    approveLabel ??
    (card.ctaLabel && card.ctaLabel !== "Slide to confirm"
      ? card.ctaLabel
      : "Approve & Merge");

  const files = preview?.files ?? [];
  const visibleFiles = showAllFiles ? files : files.slice(0, MAX_VISIBLE_FILES);
  const hiddenFileCount = Math.max(0, files.length - MAX_VISIBLE_FILES);
  const safePrUrl = isSafeExternalHttpUrl(preview?.prUrl)
    ? preview.prUrl
    : null;

  return (
    <div className="flex flex-col gap-2.5" data-slot="merge-card-body">
      {preview ? (
        <div className="flex flex-col gap-2 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-2.5">
          {/* Branch + PR header */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 font-mono text-[11.5px] text-foreground">
              <IconGitBranch
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
                stroke={2}
              />
              <span className="truncate font-medium">{preview.branch}</span>
              {preview.baseBranch ? (
                <>
                  <span
                    aria-hidden="true"
                    className="shrink-0 text-muted-foreground"
                  >
                    →
                  </span>
                  <span className="truncate text-muted-foreground">
                    {preview.baseBranch}
                  </span>
                </>
              ) : null}
            </div>

            {safePrUrl ? (
              <a
                className="inline-flex shrink-0 items-center gap-1 rounded-full border-0 bg-foreground/[0.06] px-2 py-0.5 font-mono text-[11px] font-medium text-foreground transition-colors hover:bg-foreground/[0.11] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                href={safePrUrl}
                rel="noopener noreferrer"
                target="_blank"
              >
                <span>
                  {preview.prNumber ? `PR #${preview.prNumber}` : "PR"}
                </span>
                <IconExternalLink
                  aria-hidden="true"
                  className="size-3"
                  stroke={2}
                />
              </a>
            ) : preview.prNumber ? (
              <span className="inline-flex shrink-0 items-center rounded-full border-0 bg-foreground/[0.06] px-2 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
                PR #{preview.prNumber}
              </span>
            ) : null}
          </div>

          {/* Delta summary */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11.5px] tabular-nums">
            <span className="text-muted-foreground">
              {preview.filesChanged}{" "}
              {preview.filesChanged === 1 ? "file" : "files"}
            </span>
            {typeof preview.commitCount === "number" ? (
              <span className="text-muted-foreground">
                {preview.commitCount}{" "}
                {preview.commitCount === 1 ? "commit" : "commits"}
              </span>
            ) : null}
            <span className="font-medium text-emerald-700 dark:text-emerald-400">
              +{preview.insertions}
            </span>
            <span className="font-medium text-destructive">
              -{preview.deletions}
            </span>
          </div>

          {/* Compact file list */}
          {visibleFiles.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-1 border-t border-[var(--glass-hairline)] pt-2 p-0">
              {visibleFiles.map((file) => {
                const tone = fileStatusTone(file.status);
                return (
                  <li
                    className="flex items-center justify-between gap-2 text-[11.5px]"
                    key={`${file.status}:${file.path}`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          tone.dot,
                        )}
                        title={tone.label}
                      />
                      <span className="sr-only">{tone.label}</span>
                      <span className="min-w-0 truncate font-mono text-foreground/90">
                        {file.path}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
                      {file.additions > 0 ? (
                        <span className="text-emerald-700 dark:text-emerald-400">
                          +{file.additions}
                        </span>
                      ) : null}
                      {file.deletions > 0 ? (
                        <span className="text-destructive">
                          -{file.deletions}
                        </span>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}

          {hiddenFileCount > 0 ? (
            <button
              aria-expanded={showAllFiles}
              className="w-fit cursor-pointer rounded text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] max-md:min-h-11"
              onClick={() => setShowAllFiles((prev) => !prev)}
              type="button"
            >
              {showAllFiles
                ? "Show fewer files"
                : `Show ${hiddenFileCount} more ${hiddenFileCount === 1 ? "file" : "files"}`}
            </button>
          ) : null}

          {/* Expandable monospace patch preview */}
          {preview.patchPreview ? (
            <div className="flex flex-col gap-1.5 border-t border-[var(--glass-hairline)] pt-2">
              <button
                aria-expanded={patchOpen}
                className="inline-flex w-fit cursor-pointer items-center gap-1 rounded text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] max-md:min-h-11"
                onClick={() => setPatchOpen((prev) => !prev)}
                type="button"
              >
                <span>{patchOpen ? "Hide patch" : "View patch"}</span>
                <IconChevronDown
                  aria-hidden="true"
                  className={cn(
                    "size-3 transition-transform duration-150",
                    patchOpen && "rotate-180",
                  )}
                  stroke={2}
                />
              </button>
              {patchOpen ? (
                <pre
                  className="m-0 max-h-48 overflow-auto rounded-[6px] bg-background/70 p-2.5 font-mono text-[11px] leading-[1.45] text-foreground/90"
                  data-slot="merge-patch-preview"
                >
                  {preview.patchPreview.split("\n").map((line, idx) => (
                    <span
                      className={cn(
                        "block whitespace-pre",
                        line.startsWith("+") &&
                          !line.startsWith("+++") &&
                          "text-emerald-700 dark:text-emerald-400",
                        line.startsWith("-") &&
                          !line.startsWith("---") &&
                          "text-destructive",
                        line.startsWith("@@") && "text-muted-foreground",
                      )}
                      // biome-ignore lint/suspicious/noArrayIndexKey: static diff lines from immutable patch string
                      key={idx}
                    >
                      {line}
                    </span>
                  ))}
                </pre>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <CardInlineRows rows={card.rows} />

      <div className="flex flex-wrap items-center gap-2">
        <button
          className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-primary px-3.5 text-[12px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
          disabled={resolving}
          onClick={onApprove}
          type="button"
        >
          {resolvedApproveLabel}
        </button>
        <button
          className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-foreground/[0.06] px-3 text-[12px] font-medium text-foreground transition-colors hover:bg-foreground/[0.1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
          disabled={resolving}
          onClick={onReject}
          type="button"
        >
          {rejectLabel}
        </button>
      </div>
    </div>
  );
}
