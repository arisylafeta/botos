import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { type RefObject, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { ChannelSummary } from "@/lib/channels/queries";

type Props = {
  query: Pick<
    UseInfiniteQueryResult<ChannelSummary[]>,
    | "hasNextPage"
    | "isFetching"
    | "isFetchingNextPage"
    | "isFetchNextPageError"
    | "fetchNextPage"
  >;
  scrollRoot: RefObject<HTMLDivElement | null>;
  searching: boolean;
};

export function ChannelPagination({ query, scrollRoot, searching }: Props) {
  const sentinel = useRef<HTMLDivElement>(null);
  const {
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
  } = query;

  useEffect(() => {
    // Filtering can expose the sentinel immediately. Let people explicitly
    // expand their search instead of downloading their entire history.
    if (
      searching ||
      !hasNextPage ||
      isFetching ||
      isFetchNextPageError ||
      !scrollRoot.current ||
      !sentinel.current ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void fetchNextPage({ cancelRefetch: false });
        }
      },
      { root: scrollRoot.current, rootMargin: "160px 0px" },
    );
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [
    fetchNextPage,
    hasNextPage,
    isFetchNextPageError,
    isFetching,
    scrollRoot,
    searching,
  ]);

  if (!hasNextPage) return null;

  return (
    <div ref={sentinel} className="flex flex-col gap-2 px-1 py-2">
      {isFetchNextPageError ? (
        <p role="alert" className="px-1.5 text-muted-foreground text-xs">
          Couldn't load older conversations.
        </p>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        className="w-full text-muted-foreground"
        disabled={isFetching}
        onClick={() => void fetchNextPage({ cancelRefetch: false })}
      >
        {isFetchingNextPage
          ? "Loading older conversations…"
          : isFetchNextPageError
            ? "Try again"
            : "Load older conversations"}
      </Button>
    </div>
  );
}
