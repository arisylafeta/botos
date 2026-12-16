import { IconChevronRight } from "@tabler/icons-react";
import { createFileRoute, Link } from "@tanstack/react-router";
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
 * the order the sidebar lists them (`ADMIN_SECTIONS`).
 *
 * A DEVIATION FROM THE ONE-COLUMN LAYOUT, on purpose. These are sixteen destinations, not sixteen
 * settings, and half the groups hold one page: as a heading and a card each, down one column, the
 * page was six screens of single-row cards on a phone. Here the groups flow down two columns (one on
 * a phone) so the whole map fits a screen, and a group of one page has no heading, exactly as in the
 * sidebar beside it: the page's own name is enough.
 *
 * A group's name sits inside its card, as the sidebar's group labels do. Above the card, a column
 * that began with a named group started lower than the one beside it that began with an unnamed one.
 */
function RouteComponent() {
  let position = 0;
  return (
    <PageShell
      description="Manage settings that apply to everyone and every Bot in this deployment."
      title="Admin"
    >
      <div className="gap-x-3 sm:columns-2">
        {ADMIN_SECTIONS.map((section) => {
          const index = position++;
          const titled = section.items.length > 1;
          return (
            <StaggerItem
              className="mb-3 break-inside-avoid"
              index={index}
              key={section.title}
            >
              <section
                aria-label={section.title}
                className={cn(surface.card, "flex flex-col p-1.5")}
              >
                {titled ? (
                  <h2 className="px-2.5 pt-2 pb-1 font-medium text-muted-foreground text-xs">
                    {section.title}
                  </h2>
                ) : null}
                <ul className="flex flex-col gap-0.5">
                  {section.items.map((item) => (
                    <li key={item.title}>
                      <AdminRow entry={item} />
                    </li>
                  ))}
                </ul>
              </section>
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
 */
function AdminRow({ entry }: { entry: AdminEntry }) {
  return (
    <Link
      {...entry.linkOptions}
      className={cn(
        surface.row,
        surface.focus,
        "flex min-h-14 flex-row items-center gap-3 px-2.5 py-2",
      )}
    >
      <span
        className={cn(
          surface.inset,
          "flex size-8 shrink-0 items-center justify-center rounded-[8px] text-muted-foreground",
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
        className="size-4 shrink-0 text-muted-foreground/70"
        stroke={1.75}
      />
    </Link>
  );
}
