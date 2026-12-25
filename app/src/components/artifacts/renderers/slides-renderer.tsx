import {
  IconAlertCircle,
  IconChevronLeft,
  IconChevronRight,
  IconNotes,
  IconPresentation,
} from "@tabler/icons-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
} from "@/lib/markdown";
import { cn } from "@/lib/utils";
import { type ParsedSlide, parseSlides } from "./slides-parser";
import type { ArtifactRendererProps } from "./types";

type ParseState =
  | { status: "loading" }
  | { status: "ready"; slides: ParsedSlide[] }
  | { status: "error"; message: string };

export function SlidesRenderer({ snapshot }: ArtifactRendererProps) {
  const [parseState, setParseState] = useState<ParseState>({
    status: "loading",
  });
  const [activeIndex, setActiveIndex] = useState(0);
  const [notesOpen, setNotesOpen] = useState(false);
  const lastArtifactIdRef = useRef(snapshot.id);

  useEffect(() => {
    let cancelled = false;
    const isNewArtifact = lastArtifactIdRef.current !== snapshot.id;
    lastArtifactIdRef.current = snapshot.id;
    if (isNewArtifact) {
      setActiveIndex(0);
      setNotesOpen(false);
    }
    setParseState({ status: "loading" });

    void parseSlides(snapshot)
      .then((slides) => {
        if (cancelled) return;
        setParseState({ status: "ready", slides });
        setActiveIndex((prev) =>
          slides.length === 0 ? 0 : Math.min(prev, slides.length - 1),
        );
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setParseState({
          status: "error",
          message:
            error instanceof Error
              ? error.message
              : "Could not parse slide deck.",
        });
      });

    return () => {
      cancelled = true;
    };
  }, [snapshot]);

  if (parseState.status === "loading") {
    return (
      <div
        className="flex h-full min-h-[260px] items-center justify-center p-6 text-sm text-muted-foreground"
        data-slot="slides-loading"
      >
        Loading slides…
      </div>
    );
  }

  if (parseState.status === "error") {
    return (
      <div
        className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 p-6 text-center"
        data-slot="slides-error"
        role="alert"
      >
        <IconAlertCircle className="size-6 text-destructive" />
        <p className="text-sm font-medium text-foreground">
          Unable to display presentation
        </p>
        <p className="max-w-md text-xs text-muted-foreground">
          {parseState.message}
        </p>
      </div>
    );
  }

  const { slides } = parseState;
  if (slides.length === 0) {
    return (
      <div
        className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 p-6 text-center"
        data-slot="slides-empty"
      >
        <IconPresentation className="size-6 text-muted-foreground" />
        <p className="text-sm font-medium text-foreground">No slides found</p>
        <p className="max-w-sm text-xs text-muted-foreground">
          Separate Markdown slides with a standalone <code>---</code> line or
          provide a valid PowerPoint deck.
        </p>
      </div>
    );
  }

  const safeIndex = Math.min(activeIndex, slides.length - 1);
  const currentSlide = slides[safeIndex];
  const isFirst = safeIndex === 0;
  const isLast = safeIndex === slides.length - 1;

  const goPrev = () => {
    setActiveIndex((prev) => Math.max(0, prev - 1));
  };

  const goNext = () => {
    setActiveIndex((prev) => Math.min(slides.length - 1, prev + 1));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      goPrev();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      goNext();
    } else if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActiveIndex(slides.length - 1);
    }
  };

  return (
    <div
      aria-label={snapshot.title || "Slide presentation"}
      aria-roledescription="carousel"
      className="flex h-full min-h-0 flex-col gap-3 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      data-slot="slides-renderer"
      onKeyDown={handleKeyDown}
      role="application"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: presentation stage captures ArrowLeft/ArrowRight navigation when focused
      tabIndex={0}
    >
      {/* 16:9 Liquid Glass stage */}
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <section
          aria-label={`Slide ${safeIndex + 1} of ${slides.length}${currentSlide.title ? `: ${currentSlide.title}` : ""}`}
          aria-roledescription="slide"
          className={cn(
            "relative flex aspect-video max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-2xl",
            "border border-border/60 bg-card/80 shadow-lg backdrop-blur-md",
            "ring-1 ring-inset ring-foreground/10 dark:ring-foreground/5",
          )}
          data-slot="slides-stage"
        >
          <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto px-7 py-6 sm:px-10 sm:py-8">
            <div className="prose-sm sm:prose-base max-w-none space-y-3 text-foreground [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:tracking-tight sm:[&_h1]:text-3xl [&_h2]:text-lg [&_h2]:font-medium [&_h2]:text-muted-foreground sm:[&_h2]:text-xl [&_li]:leading-relaxed [&_p]:leading-relaxed [&_ul]:space-y-1.5">
              <BotMarkdown
                components={markdownComponents}
                plugins={markdownPlugins}
              >
                {currentSlide.markdown}
              </BotMarkdown>
            </div>
          </div>

          {currentSlide.notes ? (
            <div className="border-t border-border/50 bg-muted/30 px-4 py-2">
              <button
                aria-expanded={notesOpen}
                className="inline-flex max-md:min-h-11 items-center gap-1.5 rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) motion-reduce:transition-none"
                onClick={() => setNotesOpen((prev) => !prev)}
                type="button"
              >
                <IconNotes className="size-3.5" />
                <span>
                  {notesOpen ? "Hide speaker notes" : "Speaker notes"}
                </span>
              </button>
              {notesOpen ? (
                <p
                  className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground"
                  data-slot="slides-notes"
                >
                  {currentSlide.notes}
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>

      {/* Controls bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/70 px-2 py-1.5 backdrop-blur-md">
        <button
          aria-label="Previous slide"
          className={cn(
            "inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg px-2.5 text-xs font-medium",
            "text-foreground transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:opacity-40 motion-reduce:transition-none",
          )}
          disabled={isFirst}
          onClick={goPrev}
          type="button"
        >
          <IconChevronLeft className="size-4" />
          <span className="hidden sm:inline">Prev</span>
        </button>

        <span
          aria-live="polite"
          className="text-xs font-medium tabular-nums text-muted-foreground"
          data-slot="slides-counter"
        >
          {safeIndex + 1} / {slides.length}
        </span>

        <button
          aria-label="Next slide"
          className={cn(
            "inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg px-2.5 text-xs font-medium",
            "text-foreground transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:opacity-40 motion-reduce:transition-none",
          )}
          disabled={isLast}
          onClick={goNext}
          type="button"
        >
          <span className="hidden sm:inline">Next</span>
          <IconChevronRight className="size-4" />
        </button>
      </div>

      {/* Horizontal slide thumbnail/pill strip */}
      <div
        aria-label="Slides"
        className="flex shrink-0 items-center gap-1.5 overflow-x-auto pb-1"
        data-slot="slides-strip"
        role="tablist"
      >
        {slides.map((slide, index) => {
          const selected = index === safeIndex;
          const label = slide.title || `Slide ${index + 1}`;
          return (
            <button
              aria-selected={selected}
              className={cn(
                "inline-flex min-h-9 max-md:min-h-11 max-w-44 shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) motion-reduce:transition-none",
                selected
                  ? "border-primary/40 bg-primary/10 font-medium text-foreground"
                  : "border-border/60 bg-background/60 text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              )}
              key={slide.index}
              onClick={() => setActiveIndex(index)}
              role="tab"
              title={label}
              type="button"
            >
              <span className="tabular-nums opacity-70">{index + 1}</span>
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
