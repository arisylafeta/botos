import { IconChevronRight } from "@tabler/icons-react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ADMIN_SECTIONS,
  type AdminEntry,
} from "@/components/admin/admin-sections";
import { SharedComputersNotice } from "@/components/admin/shared-computers-notice";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { surface } from "@/components/manage/liquid-parts";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authed/admin/")({
  component: RouteComponent,
});

/**
 * Admin's overview: every Admin page, grouped by the thing a Bot has that it sets for everybody, in
 * the order the sidebar lists them (`ADMIN_SECTIONS`). Above them, on a Supabots install whose Bots
 * share one computer, the notice that says so: the first page an admin opens is where they learn it.
 *
 * A calm two-column grid of grouped lists (one column on a phone). Every group is drawn the same
 * way — its name as a section heading above one `.liquid-surface` card of rows — so the two columns
 * start on the same line and a group of one page looks like a group of three, only shorter.
 */
function RouteComponent() {
  return (
    <PageShell
      description="Settings that apply to everyone and every Bot in this organization."
      descriptionAsTooltip
      title="Admin"
      width="wide"
    >
      <SharedComputersNotice className="mt-6" />
      <div className="grid grid-cols-1 items-start gap-x-6 sm:grid-cols-2">
        {ADMIN_SECTIONS.map((section, index) => (
          <StaggerItem index={index} key={section.title}>
            <PageSection className="mt-6 md:mt-7" title={section.title}>
              <ul
                aria-label={section.title}
                className={cn(
                  surface.card,
                  "mt-2 flex flex-col overflow-hidden p-1",
                )}
              >
                {section.items.map((item, i) => (
                  <li key={item.title}>
                    {i > 0 ? (
                      <div
                        aria-hidden="true"
                        className="mr-2.5 ml-[48px] h-px bg-foreground/[0.07]"
                      />
                    ) : null}
                    <AdminRow entry={item} />
                  </li>
                ))}
              </ul>
            </PageSection>
          </StaggerItem>
        ))}
      </div>
    </PageShell>
  );
}

/**
 * One Admin page: its mark, its name and a one-line note on what it is for. The whole row is the
 * link, since it goes exactly one place; the full note stays reachable as the link's title.
 */
function AdminRow({ entry }: { entry: AdminEntry }) {
  return (
    <Link
      {...entry.linkOptions}
      className={cn(
        "group/row flex min-h-[52px] flex-row items-center gap-3 px-2.5 py-2",
        surface.row,
        surface.focus,
      )}
      title={entry.description}
    >
      <span className="flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-[color-mix(in_oklch,var(--ring)_12%,transparent)] text-[color-mix(in_oklch,var(--ring)_58%,var(--foreground))]">
        <entry.icon aria-hidden="true" className="size-4" stroke={1.75} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium text-[14px] leading-5">
          {entry.title}
        </span>
        <span className="truncate text-[12px] text-muted-foreground leading-4">
          {entry.description}
        </span>
      </span>
      <IconChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground/70 transition-transform duration-fast ease-out motion-reduce:transition-none [@media(hover:hover)]:group-hover/row:translate-x-0.5"
        stroke={1.75}
      />
    </Link>
  );
}
