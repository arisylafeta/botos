import {
  IconApps,
  IconBrain,
  IconDeviceDesktop,
  IconMessages,
  IconRefresh,
  IconSparkles,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageRows } from "@/components/layout/page-shell";
import {
  Pill as StatusPill,
  type PillTone as StatusTone,
} from "@/components/liquid";
import { InlineNotice } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { appConfig } from "@/lib/generated/application-config";
import { recheckSetupMutationOptions } from "@/lib/setup/mutations";
import {
  type SetupFix,
  type SetupRow,
  type SetupRowId,
  setupChecklistQueryOptions,
} from "@/lib/setup/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

const ICONS: Record<SetupRowId, typeof IconBrain> = {
  intelligence: IconBrain,
  model: IconSparkles,
  computer: IconDeviceDesktop,
  apps: IconApps,
  chat: IconMessages,
};

const PRODUCT = appConfig.brand.productName;

/**
 * What this deployment has, and what still needs setting up: one row each, with a pill saying
 * Ready, Not checked or Needs setup.
 *
 * Drawn on Settings → Setup, where an admin checks it, and comes back to it after setting a
 * variable and restarting OpenBot. Onboarding leaves it out: none of it blocks the first task.
 *
 * The rows, their sentences and their fixes are the server's (see `lib/setup/queries.ts`): this
 * draws them, and holds the one thing only a browser can do, which is asking it to check again.
 * An admin is handed the page to open or the variables to set; a member is handed neither, because
 * the server never sends them one.
 *
 * Over the list, for an admin: how many are ready, as a count and a thin meter, and Check again.
 *
 * NOTHING HERE BLOCKS ANYTHING. A required gap is drawn plainly, in red, and the step around it still
 * lets the person carry on: they cannot set a server's environment from a browser, and keeping them
 * out of the app would not set it either.
 *
 * NO ALARM FOR WHAT A MEMBER CAN'T FIX. A member is told, in one neutral line, that their admin sets
 * a thing up: no amber or red pill, no "Required", and a summary that counts nothing. The pills and
 * the counts are for the admin, who can act on them.
 */
export function SetupChecklist({
  openPage,
}: {
  /**
   * Opens one of the app's own screens. Settings opens it at once. Onboarding has to be finished
   * before any other page opens, so it carries the page to its end and opens it from there.
   */
  openPage: (target: { label: string; path: string }) => void;
}) {
  const checklist = useQuery(setupChecklistQueryOptions());
  const recheck = useMutation(recheckSetupMutationOptions(queryClient));

  /*
   * Check again asks the server to ask Intelligence, the model provider and the computers again,
   * and waits for their answers. A plain refetch is answered from what they last said, and asks
   * again only for the read after it, once an answer failed or is a few minutes old. A checklist
   * that could not be read at all is read again first.
   */
  const checking = checklist.isFetching || recheck.isPending;
  const checkAgain = (
    <Button
      aria-busy={checking || undefined}
      className="shrink-0"
      disabled={checking}
      onClick={() => {
        if (checklist.error) void checklist.refetch();
        else recheck.mutate();
      }}
      size="sm"
      variant="secondary"
    >
      <IconRefresh
        aria-hidden="true"
        className={cn(checking && "animate-spin motion-reduce:animate-none")}
        stroke={1.75}
      />
      {checking ? "Checking…" : "Check again"}
    </Button>
  );

  return (
    <div className="flex w-full flex-col gap-3" data-setup-checklist="">
      {recheck.error ? (
        <InlineNotice>Couldn't check again. Try again.</InlineNotice>
      ) : null}
      {checklist.isPending ? (
        // The list's own shape while the first answer is on its way, so nothing jumps when it lands.
        <LoadingRows
          className="liquid-fade-in [animation-delay:150ms] [&>div]:mt-0"
          label="Checking your setup"
          rows={5}
        />
      ) : checklist.error ? (
        <InlineNotice action={checkAgain}>
          Couldn't check your setup. Check again.
        </InlineNotice>
      ) : (
        <>
          {/*
           * The count and its meter are the admin's, with Check again on their line; the sentence
           * takes the full width under them. A member is told who sees to it, and counts nothing.
           */}
          {checklist.data.audience === "member" ? (
            <div className="flex items-center justify-between gap-4">
              <p
                className="min-w-0 flex-1 text-pretty text-muted-foreground text-sm leading-relaxed"
                role="status"
              >
                {memberSummaryOf(checklist.data.rows)}
              </p>
              {checkAgain}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <Progress rows={checklist.data.rows} />
                </div>
                {checkAgain}
              </div>
              <p
                className="text-pretty text-muted-foreground text-sm leading-relaxed"
                role="status"
              >
                {summaryOf(checklist.data.rows)}
              </p>
            </div>
          )}
          <PageRows className="mt-0">
            <ul aria-label="Setup" className="flex flex-col">
              {checklist.data.rows.map((row, at) => (
                <li
                  data-ready={row.ready ? "" : undefined}
                  data-setup-row={row.id}
                  data-status={row.status}
                  key={row.id}
                >
                  {at > 0 ? <Separator /> : null}
                  <SetupItem
                    member={checklist.data.audience === "member"}
                    openPage={openPage}
                    row={row}
                  />
                </li>
              ))}
            </ul>
          </PageRows>
        </>
      )}
    </div>
  );
}

/**
 * How far along setup is, as a count and a thin meter: "3 of 5 ready". The sentence under it says
 * what to do about the rest. The fill grows by `scaleX`, so a check that changes it moves nothing
 * else on the page.
 */
function Progress({ rows }: { rows: SetupRow[] }) {
  const ready = rows.filter((row) => row.ready).length;
  const share = rows.length === 0 ? 0 : ready / rows.length;
  return (
    <div className="flex flex-col gap-2">
      <p className="font-medium text-sm tabular-nums" id="setup-progress">
        {ready} of {rows.length} ready
      </p>
      <div
        aria-labelledby="setup-progress"
        aria-valuemax={rows.length}
        aria-valuemin={0}
        aria-valuenow={ready}
        className="h-1.5 w-full max-w-64 overflow-hidden rounded-full bg-inset"
        role="progressbar"
      >
        <div
          className={cn(
            "h-full origin-left rounded-full transition-transform duration-slow ease-out motion-reduce:transition-none",
            share === 1 ? "bg-success" : "bg-foreground/70",
          )}
          style={{ transform: `scaleX(${share})` }}
        />
      </div>
    </div>
  );
}

/** One line over the list, so the state of the whole list is said before its rows are read. */
export function summaryOf(rows: SetupRow[]): string {
  const gaps = rows.filter((row) => row.status === "needs_setup");
  const unchecked = rows.filter((row) => row.status === "not_checked").length;
  const notChecked =
    unchecked === 0
      ? null
      : unchecked === 1
        ? "1 thing isn't checked yet."
        : `${unchecked} things aren't checked yet.`;
  if (gaps.length === 0) return notChecked ?? "Everything is set up.";
  const required = gaps.filter((row) => row.required).length;
  const things =
    gaps.length === 1 ? "1 thing needs" : `${gaps.length} things need`;
  /*
   * Says what to do, not only how many: an admin reading "works without them" was left unsure
   * whether to act. Optional gaps are features to add when wanted; required ones come first.
   */
  const optional =
    gaps.length === 1
      ? "1 optional feature isn't set up yet"
      : `${gaps.length} optional features aren't set up yet`;
  const needs =
    required > 0
      ? `${things} setup, and ${required === 1 ? "1 is" : `${required} are`} required. Set up the required ${required === 1 ? "one" : "ones"} first.`
      : `${PRODUCT} is ready to use. ${optional}. Each says how to add it.`;
  return notChecked ? `${needs} ${notChecked}` : needs;
}

/** A member's line over the list: whether anything is left, and who sees to it, without counting. */
export function memberSummaryOf(rows: SetupRow[]): string {
  return rows.every((row) => row.ready)
    ? "Everything is set up."
    : "Your admin sets up anything that isn't ready yet.";
}

/** The pill's words and colours: done green, a gap that blocks red, everything else amber. */
function pillFor(row: SetupRow): { label: string; tone: StatusTone } {
  if (row.status === "ready") return { label: "Ready", tone: "success" };
  if (row.status === "not_checked")
    return { label: "Not checked", tone: "warning" };
  return {
    label: "Needs setup",
    tone: row.required ? "danger" : "warning",
  };
}

function SetupItem({
  row,
  member,
  openPage,
}: {
  row: SetupRow;
  /** A member reads a gap as one neutral line, the server's detail, with no pill. */
  member: boolean;
  openPage: (target: { label: string; path: string }) => void;
}) {
  const Icon = ICONS[row.id];
  const pill = member && !row.ready ? null : pillFor(row);
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <Icon stroke={1.75} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        {/*
         * The pill sits on the title's line, at the row's right edge, so the sentence under it has
         * the row's whole width: beside it, on a phone, it wrapped at 190px.
         */}
        <div className="flex items-start justify-between gap-3">
          {/* `line-clamp-none` makes the title a block, so the tag keeps its own space. */}
          <ItemTitle className="line-clamp-none [overflow-wrap:anywhere]">
            {row.title}
            {row.required && !member ? (
              <span className="ms-2 whitespace-nowrap font-normal text-muted-foreground text-xs">
                Required
              </span>
            ) : null}
          </ItemTitle>
          {pill ? <StatusPill tone={pill.tone}>{pill.label}</StatusPill> : null}
        </div>
        <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
          {row.detail}
        </ItemDescription>
      </ItemContent>
      {!row.ready && row.fix ? (
        <ItemFooter className="pl-11">
          <Fix fix={row.fix} openPage={openPage} />
        </ItemFooter>
      ) : null}
    </Item>
  );
}

const LINK =
  "rounded-xs font-medium text-foreground underline decoration-foreground/25 underline-offset-4 outline-none transition-colors duration-fast hover:decoration-current focus-visible:decoration-current focus-visible:ring-3 focus-visible:ring-ring";

/** A variable's name as it is typed: a chip that can be picked out of the sentence and copied. */
const NAME =
  "liquid-inset rounded-sm px-1.5 py-0.5 font-mono text-[0.8125rem] text-foreground [overflow-wrap:anywhere]";

/** How to close one gap: a page to open, or the variables to set and a guide. */
function Fix({
  fix,
  openPage,
}: {
  fix: SetupFix;
  openPage: (target: { label: string; path: string }) => void;
}) {
  const page = (target: { label: string; path: string }) => (
    <a
      className={LINK}
      href={target.path}
      onClick={(event) => {
        event.preventDefault();
        openPage(target);
      }}
    >
      {target.label}
    </a>
  );
  const guide = (url: string) => (
    <a className={LINK} href={url} rel="noopener noreferrer" target="_blank">
      Setup guide
    </a>
  );

  if (fix.kind === "page") {
    return (
      <p className="text-pretty text-muted-foreground text-sm leading-relaxed">
        Open {page(fix)}. {fix.docsUrl ? guide(fix.docsUrl) : null}
      </p>
    );
  }

  return (
    <p className="text-pretty text-muted-foreground text-sm leading-loose">
      Set{" "}
      {fix.names.map((name, at) => (
        <Fragment key={name}>
          {at > 0 ? (at === fix.names.length - 1 ? " and " : ", ") : null}
          <code className={NAME}>{name}</code>
        </Fragment>
      ))}
      , then restart {PRODUCT}.
      {fix.page ? <> Or add the key in {page(fix.page)}.</> : null}{" "}
      {guide(fix.docsUrl)}
    </p>
  );
}
