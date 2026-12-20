import {
  type Icon,
  IconApps,
  IconClockPlay,
  IconLock,
  IconWorldSearch,
} from "@tabler/icons-react";
import { useState } from "react";
import {
  brandLogos,
  faviconFor,
  isDarkMark,
} from "@/lib/connections/brand-logos";
import { cn } from "@/lib/utils";

/**
 * An app's mark in a macOS squircle: the vendor's own artwork on a near-white plate in light mode
 * and a translucent one in dark, a hairline ring and a soft shadow, as Finder and System Settings
 * draw an app's icon.
 *
 * NEVER AN INITIAL. Each candidate is tried in turn — the logo the server sent, the vendor's mark by
 * name (`brand-logos.ts`), the favicon of the host a server lives at — and a mark that fails to load
 * moves on to the next. Only when every one is gone is a glyph drawn, and it is a glyph that says
 * what kind of thing it is, never a letter.
 */
export function AppIcon({
  appKey,
  className,
  glyph,
  host,
  logo,
  name,
  size = "md",
}: {
  appKey?: string;
  className?: string;
  /** Drawn when no artwork loads: a glyph for the kind of thing it is. */
  glyph?: Icon;
  /** Where a server added by its address lives, for its favicon. */
  host?: string | null;
  logo?: string | null;
  name: string;
  size?: "sm" | "md" | "lg";
}) {
  const candidates = [
    logo,
    ...brandLogos(appKey, name),
    host ? faviconFor(host) : null,
  ].filter(
    (url, index, all): url is string => !!url && all.indexOf(url) === index,
  );
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const src = candidates.find((url) => !failed.has(url));
  const Glyph = glyph ?? fallbackGlyph(appKey ?? name);
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden bg-white/95 shadow-xs ring-1 ring-black/[0.06] dark:bg-white/[0.08] dark:ring-white/[0.08]",
        SIZES[size],
        src && isDarkMark(appKey, name) && "dark:bg-white/95",
        className,
      )}
      data-slot="app-icon"
    >
      {src ? (
        <img
          alt=""
          className="size-full object-contain"
          decoding="async"
          draggable={false}
          loading="lazy"
          onError={() => setFailed((was) => new Set(was).add(src))}
          referrerPolicy="no-referrer"
          src={src}
        />
      ) : (
        <Glyph
          aria-hidden="true"
          className="size-full text-muted-foreground"
          stroke={1.6}
        />
      )}
    </span>
  );
}

const SIZES = {
  sm: "size-7 rounded-[8px] p-1",
  md: "size-9 rounded-[10px] p-1.5",
  lg: "size-11 rounded-[12px] p-2",
} as const;

/** OpenBot's own built-ins have no vendor; each gets the glyph for what it does. */
function fallbackGlyph(key: string): Icon {
  if (key === "routines") return IconClockPlay;
  if (key === "vault") return IconLock;
  if (/search|exa|parallel|firecrawl|crawl/i.test(key)) return IconWorldSearch;
  return IconApps;
}
