import { IconChevronRight } from "@tabler/icons-react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { SharedComputersNotice } from "@/components/admin/shared-computers-notice";
import {
  ADMIN_SECTIONS,
  type AdminEntry,
} from "@/components/admin/admin-sections";
import { PageShell } from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { surface } from "@/components/manage/liquid-parts";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authed/admin/")({
  component: RouteComponent,
});

/**
 * Admin's overview: every Admin page, grouped by the thing a Bot has that it sets for everybody, in
 * the order the sidebar lists them (`ADMIN_SECTIONS`). Above them, on an OpenBot whose Bots share one
 * computer, the notice that says so: the first page an admin opens is where they learn it.
 *
 * A DEVIATION FROM THE ONE-COLUMN LAYOUT, on purpose. These are sixteen destinations, not sixteen
 * settings, and half the groups hold one page: as a heading and a card each, down one column, the
 * page was six screens of single-row cards on a phone. Here the groups flow down two columns (one on
 * a phone) so the whole map fits a screen, and a group of one page has no heading, exactly as in the
 * sidebar beside it: the page's own name is enough.
 *
 * In two columns a group's name sits inside its card, as the sidebar's group labels do. Above the
 * card, a column that began with a named group started lower than the one beside it that began with
 * an unnamed one. In one column (a phone) there is no column beside it, so the name is a section
 * heading over the card, as on every other page.
 * A page with a group to itself is one pressable card; its mark lines up with the rows' marks in the
 * group cards around it (16px in from the card's edge either way).
 */
function RouteComponent() {
  let position = 0;
  return (
    <PageShell
      description="Manage settings that apply to everyone and every Bot in this organization."
      title="Admin"
    >
      <SharedComputersNotice className="mb-3" />
      <div className="gap-x-3 sm:columns-2">
        {ADMIN_SECTIONS.map((section) => {
          const index = position++;
          const [only] = section.items;
          return (
            <StaggerItem
              className="mb-3 break-inside-avoid"
              index={index}
              key={section.title}
            >
              {section.items.length === 1 && only ? (
                // A group of one page is that page: the card itself is the link, and presses as one.
                <AdminRow card entry={only} />
              ) : (
                <section aria-label={section.title}>
                  {/* One column on a phone, so the name is the section's heading, over its card. */}
                  <h2 className="mt-6 mb-2.5 font-semibold text-base tracking-[-0.01em] sm:hidden">
                    {section.title}
                  </h2>
                  <div className={cn(surface.card, "flex flex-col p-1.5")}>
                    <h2 className="px-2.5 pt-2 pb-1 font-medium text-muted-foreground text-xs max-sm:hidden">
                      {section.title}
                    </h2>
                    <ul className="flex flex-col gap-0.5">
                      {section.items.map((item) => (
                        <li key={item.title}>
                          <AdminRow entry={item} />
                        </li>
                      ))}
                    </ul>
                  </div>
                </section>
              )}
            </StaggerItem>
          );
        })}
      </div>
    </PageShell>
  );
}

/**
 * One Admin page: its mark, its name and what it is for. The whole row is the link, since it goes
 * exactly one place.
 *
 * `card` is the page that has a group to itself: the same row, drawn as a pressable card. Inside a
 * group the row fills on hover and gives a little under the finger, and the chevron leans the way
 * the link goes.
 */
function AdminRow({
  card = false,
  entry,
}: {
  card?: boolean;
  entry: AdminEntry;
}) {
  return (
    <Link
      {...entry.linkOptions}
      className={cn(
        "group/row flex min-h-14 flex-row items-center gap-3",
        card
          ? [surface.card, surface.pressable, "px-4 py-3.5"]
          : [
              surface.row,
              surface.focus,
              "px-2.5 py-2 transition-[background-color,transform] active:scale-[0.99] motion-reduce:active:scale-100",
            ],
      )}
    >
      <span
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-[8px]",
          "bg-[color-mix(in_oklch,var(--ring)_12%,transparent)] text-[color-mix(in_oklch,var(--ring)_58%,var(--foreground))]",
        )}
      >
        <entry.icon aria-hidden="true" className="size-4" stroke={1.75} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium text-sm leading-snug">
          {entry.title}
        </span>
        <span className="line-clamp-2 text-pretty text-muted-foreground text-sm leading-snug sm:text-xs sm:leading-normal">
          {entry.description}
        </span>
      </span>
      <IconChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground transition-transform duration-fast ease-out motion-reduce:transition-none [@media(hover:hover)]:group-hover/row:translate-x-0.5"
        stroke={1.75}
      />
    </Link>
  );
}
