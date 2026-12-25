import {
  IconBrandGoogleDrive,
  IconBrandNotion,
  IconPlug,
} from "@tabler/icons-react";
import type * as React from "react";
import { useState } from "react";
import { keyedLookup } from "@/lib/lookup";
import { markFor } from "@/lib/marks";
import { cn } from "@/lib/utils";

/**
 * The marks of the apps OpenBot lists itself, by catalogue key. A Map, read through `keyedLookup`,
 * because the key can come out of a URL: a lookup answers with what was put in it and nothing a
 * plain object would have inherited (see `app/src/lib/lookup.ts`).
 */
const CATALOGUE_MARKS: ReadonlyMap<
  string,
  React.ComponentType<{ className?: string }>
> = new Map([
  ["google-drive", IconBrandGoogleDrive],
  ["notion", IconBrandNotion],
]);

/**
 * ON A WHITE TILE IN DARK MODE, BECAUSE SOME MARKS DISAPPEAR WITHOUT ONE. GitHub's mark is black,
 * and on the dark page it all but vanished. A vendor's artwork is never recoloured, so dark mode
 * gives every mark a white tile instead: the same rule the framework marks follow
 * (`agents/harness-mark.tsx`). Every mark reads on white.
 */
export const LOGO_TILE = "rounded-xs dark:bg-white dark:p-0.5";

/** A listed app's own glyph, or undefined for a key that has none. */
export const catalogueMark = (key: string) => keyedLookup(CATALOGUE_MARKS, key);

/**
 * An app's mark from whatever is known about it: the vendor's logo, else the glyph OpenBot keeps
 * for its catalogue key, else the initial of its name.
 */
export function AppMark({
  appKey,
  logo,
  name,
}: {
  appKey: string;
  logo?: string | null;
  name: string;
}) {
  const Glyph = logo ? undefined : catalogueMark(appKey);
  if (Glyph) return <Glyph className="size-4" />;
  const vendored =
    logo || markFor(appKey) || markFor(appKey.replace(/-authenticated$/, ""));
  return <PluginLogo logo={vendored} name={name} />;
}

/**
 * An app's logo, or its initial where it has none.
 *
 * The initial rather than a generic plug because a list of apps that all show the same plug is a
 * column of identical tiles, which tells nobody anything; "T" and "G" at least tell Todoist from
 * GitHub at a glance. The plug is left only for a caller with no name to take an initial from.
 */
export function PluginLogo({
  logo,
  name,
}: {
  logo?: string | null;
  name?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!logo || failedUrl === logo) {
    return name ? <AppInitial name={name} /> : <IconPlug className="size-4" />;
  }

  return (
    <img
      alt=""
      src={logo}
      className={cn("size-6 object-contain", LOGO_TILE)}
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setFailedUrl(logo)}
    />
  );
}

/** The first letter of an app's name, drawn where its logo would go. Hidden from screen readers: the row's title already says the name. */
export function AppInitial({ name }: { name: string }) {
  const initial = name.trim().charAt(0).toUpperCase();
  return (
    <span aria-hidden className="font-medium text-sm leading-none">
      {initial || "?"}
    </span>
  );
}

/**
 * The tile an app's mark sits on wherever apps are told apart by it: 36px, 8px corners, the inset
 * fill. The fill is behind a vendor's logo too, so a transparent or pale mark keeps an edge in both
 * themes, and a logo, an initial and a glyph all take the same box.
 *
 * `lg` is the one at the head of an app's own page: 44px with 12px corners, and a larger mark.
 */
export function LogoTile({
  children,
  className,
  size = "md",
}: {
  children: React.ReactNode;
  className?: string;
  size?: "md" | "lg";
}) {
  return (
    <span
      className={cn(
        "liquid-inset flex shrink-0 items-center justify-center overflow-hidden text-muted-foreground",
        size === "lg"
          ? "size-11 rounded-[var(--radius-lg)] [&>img]:size-7 [&>span]:text-base [&>svg]:size-5"
          : "size-9 rounded-sm",
        className,
      )}
      data-size={size}
      data-slot="logo-tile"
    >
      {children}
    </span>
  );
}
