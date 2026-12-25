import { IconBrandGoogleDrive, IconBrandNotion } from "@tabler/icons-react";
import type * as React from "react";
import { useState } from "react";
import { Monogram, surface } from "@/components/manage/liquid-parts";
import { markFor } from "@/lib/marks";
import { cn } from "@/lib/utils";

/**
 * A vendor's own mark where Tabler ships one. Everything else draws the server's logo, or a tonal
 * monogram: a server an administrator added by URL has no catalogue entry and so no mark of its own,
 * and a column of identical plugs would tell one vendor from another no better than no icon at all.
 */
const MARKS: Record<string, React.ComponentType<{ className?: string }>> = {
  "google-drive": IconBrandGoogleDrive,
  notion: IconBrandNotion,
};

/** A list row or a small card: the 32px tile every row's media sits in. */
const TILE = { tile: "size-8 rounded-[8px]", glyph: "size-4", image: "size-5" };

/**
 * One app's mark in a tile of a fixed size, so a list of apps has one left edge whatever each app
 * brought: a brand glyph, the logo its listing carries, or the first letter of its name.
 *
 * A logo that fails to load falls back to the monogram, so a vendor whose image host is down is
 * still told apart from its neighbours.
 */
export function AppMark({
  className,
  id,
  logo,
  name,
}: {
  className?: string;
  /** The catalogue key or server id, which is what a brand glyph is keyed by. */
  id: string;
  logo?: string | null;
  name: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const dims = TILE;
  const Brand = MARKS[id];
  if (Brand) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          surface.inset,
          "flex shrink-0 items-center justify-center text-foreground",
          dims.tile,
          className,
        )}
      >
        <Brand className={dims.glyph} />
      </span>
    );
  }
  const effectiveLogo =
    logo || markFor(id) || markFor(id.replace(/-authenticated$/, ""));
  if (effectiveLogo && failedUrl !== effectiveLogo) {
    return (
      <span
        className={cn(
          surface.inset,
          "flex shrink-0 items-center justify-center",
          dims.tile,
          className,
        )}
      >
        <img
          alt=""
          className={cn("object-contain", dims.image)}
          loading="lazy"
          onError={() => setFailedUrl(effectiveLogo)}
          referrerPolicy="no-referrer"
          src={effectiveLogo}
        />
      </span>
    );
  }
  return <Monogram className={cn(dims.tile, className)} name={name} />;
}
