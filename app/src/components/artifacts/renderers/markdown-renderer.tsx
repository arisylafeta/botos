import { IconChevronRight, IconFileText, IconList } from "@tabler/icons-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
} from "@/lib/markdown";
import { cn } from "@/lib/utils";
import type { ArtifactRendererProps } from "./types";

interface DocumentHeading {
  index: number;
  level: number;
  text: string;
}

interface DocumentStats {
  wordCount: number;
  readingMinutes: number;
}

const FENCE_PATTERN = /^\s*(`{3,}|~{3,})/;
const ATX_HEADING_PATTERN = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const WORDS_PER_MINUTE = 220;

/** Clean inline markdown markers so outline labels read like plain titles. */
function cleanHeadingText(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .trim();
}

/** Extract ATX headings from markdown source while ignoring fenced code blocks. */
function extractDocumentHeadings(source: string): DocumentHeading[] {
  const headings: DocumentHeading[] = [];
  let activeFence: { char: string; length: number } | null = null;

  for (const line of source.split(/\r?\n/)) {
    const fenceMatch = FENCE_PATTERN.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const char = marker[0];
      if (!activeFence) {
        activeFence = { char, length: marker.length };
      } else if (
        activeFence.char === char &&
        marker.length >= activeFence.length &&
        line.trim().length === marker.length
      ) {
        activeFence = null;
      }
      continue;
    }

    if (activeFence) continue;

    const headingMatch = ATX_HEADING_PATTERN.exec(line);
    if (!headingMatch) continue;

    const text = cleanHeadingText(headingMatch[2]);
    if (!text) continue;

    headings.push({
      index: headings.length,
      level: headingMatch[1].length,
      text,
    });
  }

  return headings;
}

/** Estimate editorial word count and reading time from markdown source. */
function computeDocumentStats(source: string): DocumentStats {
  const plain = source
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~|-]+/g, " ")
    .trim();

  if (!plain) {
    return { wordCount: 0, readingMinutes: 1 };
  }

  const wordCount = plain.split(/\s+/).filter(Boolean).length;
  const readingMinutes = Math.max(1, Math.ceil(wordCount / WORDS_PER_MINUTE));
  return { wordCount, readingMinutes };
}

/**
 * Editorial Liquid Glass prose skin for full-document Markdown artifacts.
 *
 * Uses theme tokens only so light, dark, and custom skins stay crisp. GFM tables
 * sit inside horizontally scrollable inset cards so narrow mobile panes never clip.
 */
const DOCUMENT_PROSE_CLASS = [
  "min-w-0 max-w-full break-words text-[15px] leading-[1.7] text-foreground",
  // Headings: crisp editorial hierarchy with comfortable vertical rhythm and scroll margin for outline jumps.
  "[&_h1]:mt-7 [&_h1]:mb-3 [&_h1]:scroll-mt-6 [&_h1]:border-b [&_h1]:border-hairline [&_h1]:pb-2 [&_h1]:font-semibold [&_h1]:text-2xl [&_h1]:tracking-tight [&_h1]:text-foreground",
  "[&_h2]:mt-6 [&_h2]:mb-2.5 [&_h2]:scroll-mt-6 [&_h2]:font-semibold [&_h2]:text-xl [&_h2]:tracking-tight [&_h2]:text-foreground",
  "[&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:scroll-mt-6 [&_h3]:font-semibold [&_h3]:text-base [&_h3]:tracking-tight [&_h3]:text-foreground",
  "[&_h4]:mt-4 [&_h4]:mb-1.5 [&_h4]:scroll-mt-6 [&_h4]:font-medium [&_h4]:text-sm [&_h4]:text-foreground",
  "[&_h5]:mt-3 [&_h5]:mb-1 [&_h5]:scroll-mt-6 [&_h5]:font-medium [&_h5]:text-sm [&_h5]:text-muted-foreground",
  "[&_h6]:mt-3 [&_h6]:mb-1 [&_h6]:scroll-mt-6 [&_h6]:font-medium [&_h6]:text-xs [&_h6]:uppercase [&_h6]:tracking-wider [&_h6]:text-muted-foreground",
  "[&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
  // Paragraphs and lists.
  "[&_p]:my-3",
  "[&_ul]:my-3 [&_ul]:space-y-1.5 [&_ol]:my-3 [&_ol]:space-y-1.5 [&_li]:leading-[1.65]",
  // Links: crisp editorial accent underline.
  "[&_a]:text-foreground [&_a]:decoration-muted-foreground/60 [&_a]:underline-offset-[3px] hover:[&_a]:decoration-foreground",
  // Tables: Liquid Glass card with guaranteed horizontal scroll wrapper so 390px mobile never clips.
  "[&_[data-streamdown=table-wrapper]]:my-4 [&_[data-streamdown=table-wrapper]]:min-w-0 [&_[data-streamdown=table-wrapper]]:max-w-full [&_[data-streamdown=table-wrapper]]:gap-1 [&_[data-streamdown=table-wrapper]]:rounded-card [&_[data-streamdown=table-wrapper]]:border-hairline [&_[data-streamdown=table-wrapper]]:bg-(--glass-card-fill) [&_[data-streamdown=table-wrapper]]:p-1.5 [&_[data-streamdown=table-wrapper]]:shadow-glass-1",
  "[&_[data-streamdown=table-wrapper]>div:first-child]:h-7 [&_[data-streamdown=table-wrapper]>div:first-child]:px-1",
  "max-md:[&_[data-streamdown=table-wrapper]>div:first-child]:h-11 max-md:[&_[data-streamdown=table-wrapper]>div:first-child]:gap-0 max-md:[&_[data-streamdown=table-wrapper]>div:first-child]:px-0",
  "max-md:[&_[data-streamdown=table-wrapper]>div:first-child>button]:flex max-md:[&_[data-streamdown=table-wrapper]>div:first-child>button]:size-11 max-md:[&_[data-streamdown=table-wrapper]>div:first-child>button]:items-center max-md:[&_[data-streamdown=table-wrapper]>div:first-child>button]:justify-center",
  "max-md:[&_[data-streamdown=table-wrapper]>div:first-child>div>button]:flex max-md:[&_[data-streamdown=table-wrapper]>div:first-child>div>button]:size-11 max-md:[&_[data-streamdown=table-wrapper]>div:first-child>div>button]:items-center max-md:[&_[data-streamdown=table-wrapper]>div:first-child>div>button]:justify-center",
  "[&_[data-streamdown=table-wrapper]>div:last-child]:min-w-0 [&_[data-streamdown=table-wrapper]>div:last-child]:max-w-full [&_[data-streamdown=table-wrapper]>div:last-child]:overflow-x-auto [&_[data-streamdown=table-wrapper]>div:last-child]:overscroll-x-contain [&_[data-streamdown=table-wrapper]>div:last-child]:rounded-[8px] [&_[data-streamdown=table-wrapper]>div:last-child]:border-0 [&_[data-streamdown=table-wrapper]>div:last-child]:bg-inset [&_[data-streamdown=table-wrapper]>div:last-child]:[-webkit-overflow-scrolling:touch]",
  "[&_[data-streamdown=table]]:divide-hairline [&_[data-streamdown=table-body]]:divide-hairline [&_[data-streamdown=table-header]]:bg-transparent",
  "[&_[data-streamdown=table-header-cell]]:px-3 [&_[data-streamdown=table-header-cell]]:py-2 [&_[data-streamdown=table-header-cell]]:font-medium [&_[data-streamdown=table-header-cell]]:text-muted-foreground [&_[data-streamdown=table-header-cell]]:text-xs",
  "[&_[data-streamdown=table-cell]]:px-3 [&_[data-streamdown=table-cell]]:py-2 [&_[data-streamdown=table-cell]]:text-sm [&_[data-streamdown=table-cell]]:tabular-nums",
  "[&_[data-streamdown=table-wrapper]_button]:rounded-xs [&_[data-streamdown=table-wrapper]_button]:outline-none [&_[data-streamdown=table-wrapper]_button]:focus-visible:ring-[3px] [&_[data-streamdown=table-wrapper]_button]:focus-visible:ring-(--focus-ring)",
  // Inline code, blockquotes, rules, and KaTeX overflow safety.
  "[&_[data-streamdown=inline-code]]:rounded-xs [&_[data-streamdown=inline-code]]:bg-inset [&_[data-streamdown=inline-code]]:px-1.5 [&_[data-streamdown=inline-code]]:py-0.5 [&_[data-streamdown=inline-code]]:text-[0.8125rem]",
  "[&_[data-streamdown=blockquote]]:my-4 [&_[data-streamdown=blockquote]]:border-hairline [&_[data-streamdown=blockquote]]:text-muted-foreground",
  "[&_[data-streamdown=horizontal-rule]]:my-6 [&_[data-streamdown=horizontal-rule]]:border-hairline",
  "[&_.katex-display]:max-w-full [&_.katex-display]:overflow-x-auto [&_.katex-display]:py-1",
  "[&_pre]:max-w-full [&_pre]:overflow-x-auto",
].join(" ");

function outlineIndentClass(level: number, minLevel: number): string {
  const depth = Math.max(0, level - minLevel);
  if (depth === 0) return "pl-2";
  if (depth === 1) return "pl-5";
  if (depth === 2) return "pl-8";
  return "pl-11";
}

/**
 * Editorial Markdown / Document artifact renderer.
 *
 * Uses full-document Streamdown prose (`BotMarkdown` without `replyRemarkPlugins`)
 * with Shiki syntax highlighting, KaTeX math, horizontally scrollable GFM tables,
 * quiet reading stats, and a collapsible outline when at least three headings exist.
 */
export function MarkdownRenderer({ snapshot }: ArtifactRendererProps) {
  const trimmedSource = snapshot.sourceText.trim();
  const [isOutlineOpen, setIsOutlineOpen] = useState(false);
  const articleRef = useRef<HTMLElement | null>(null);
  const outlinePanelId = useId();

  // Reset outline disclosure when switching to a different artifact.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset disclosure state on artifact switch
  useEffect(() => {
    setIsOutlineOpen(false);
  }, [snapshot.id]);

  const headings = useMemo(
    () => (trimmedSource ? extractDocumentHeadings(snapshot.sourceText) : []),
    [snapshot.sourceText, trimmedSource],
  );

  const stats = useMemo(
    () =>
      trimmedSource
        ? computeDocumentStats(snapshot.sourceText)
        : { wordCount: 0, readingMinutes: 0 },
    [snapshot.sourceText, trimmedSource],
  );

  const minHeadingLevel = useMemo(
    () =>
      headings.reduce(
        (min, heading) => Math.min(min, heading.level),
        Number.POSITIVE_INFINITY,
      ),
    [headings],
  );

  const showOutline = headings.length >= 3;

  const handleJumpToHeading = (headingIndex: number) => {
    const container = articleRef.current;
    if (!container) return;
    const renderedHeadings = container.querySelectorAll(
      "h1, h2, h3, h4, h5, h6",
    );
    const target = renderedHeadings[headingIndex];
    if (!target || typeof target.scrollIntoView !== "function") return;
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({
      behavior: prefersReducedMotion ? "auto" : "smooth",
      block: "start",
    });
  };

  if (!trimmedSource) {
    return (
      <div
        className="flex h-full min-h-[240px] w-full items-center justify-center px-5 py-10"
        data-slot="markdown-empty-state"
      >
        <div className="flex max-w-xs flex-col items-center gap-2 text-center">
          <div className="liquid-inset flex size-10 items-center justify-center rounded-full text-muted-foreground">
            <IconFileText aria-hidden="true" className="size-5" />
          </div>
          <p className="font-medium text-foreground text-sm">
            This document is empty
          </p>
          <p className="text-muted-foreground text-xs leading-relaxed">
            Content written to this artifact will appear here as formatted
            prose.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="h-full w-full overflow-y-auto overflow-x-hidden"
      data-slot="markdown-renderer"
    >
      <div className="mx-auto max-w-3xl px-5 py-6">
        <div className="mb-5 flex flex-col gap-2.5 border-hairline border-b pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className="flex items-center gap-1.5 text-muted-foreground text-xs tabular-nums"
              data-slot="markdown-meta"
            >
              <span>
                {stats.wordCount.toLocaleString()}{" "}
                {stats.wordCount === 1 ? "word" : "words"}
              </span>
              <span aria-hidden="true">·</span>
              <span>{stats.readingMinutes} min read</span>
            </div>

            {showOutline && (
              <button
                aria-controls={outlinePanelId}
                aria-expanded={isOutlineOpen}
                className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-(--glass-card-fill) px-2.5 py-1 font-medium text-muted-foreground text-xs outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) max-md:min-h-11 max-md:px-3 motion-reduce:transition-none"
                data-slot="markdown-outline-toggle"
                onClick={() => setIsOutlineOpen((open) => !open)}
                type="button"
              >
                <IconList aria-hidden="true" className="size-3.5 shrink-0" />
                <span>Outline</span>
                <span className="tabular-nums opacity-70">
                  ({headings.length})
                </span>
                <IconChevronRight
                  aria-hidden="true"
                  className={cn(
                    "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                    isOutlineOpen && "rotate-90",
                  )}
                />
              </button>
            )}
          </div>

          {showOutline && isOutlineOpen && (
            <nav
              aria-label="Document outline"
              className="rounded-card border border-hairline bg-(--glass-card-fill) p-1.5 shadow-glass-1"
              data-slot="markdown-outline"
              id={outlinePanelId}
            >
              <ul className="flex flex-col gap-0.5">
                {headings.map((heading) => (
                  <li key={`${heading.index}-${heading.text}`}>
                    <button
                      className={cn(
                        "flex min-h-8 w-full cursor-pointer items-center rounded-[8px] py-1 pr-2.5 text-left text-muted-foreground text-xs outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) max-md:min-h-11 motion-reduce:transition-none",
                        outlineIndentClass(heading.level, minHeadingLevel),
                      )}
                      onClick={() => handleJumpToHeading(heading.index)}
                      type="button"
                    >
                      <span className="truncate">{heading.text}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </div>

        <article
          className="min-w-0"
          data-slot="markdown-article"
          ref={articleRef}
        >
          <BotMarkdown
            className={DOCUMENT_PROSE_CLASS}
            components={markdownComponents}
            mode="static"
            plugins={markdownPlugins}
          >
            {snapshot.sourceText}
          </BotMarkdown>
        </article>
      </div>
    </div>
  );
}
