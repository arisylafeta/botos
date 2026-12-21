import { IconChevronRight, IconRadar } from "@tabler/icons-react";
import {
  keepPreviousData,
  type UseQueryResult,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { ForATeam, useEdition } from "@/components/edition/for-a-team";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Loading, SegmentedTabs, ShimmerText } from "@/components/liquid";
import { InlineNotice, surface } from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  setCapabilityMutationOptions,
  setEnterpriseSettingMutationOptions,
} from "@/lib/enterprise/mutations";
import {
  type BotCheckInMetrics,
  type CheckInMetrics,
  type CheckInSkipReason,
  checkInMetricsQueryOptions,
  type EnterpriseOverview,
  enterpriseOverviewQueryOptions,
} from "@/lib/enterprise/queries";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/proactive")({
  component: CheckInsPage,
});

type Days = CheckInMetrics["days"];

const PERIODS: Record<Days, string> = {
  7: "Last 7 days",
  30: "Last 30 days",
};

/** The same windows as the tabs name them: the heading above already says they are about the past. */
const PERIOD_TABS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
] as const;

/** Why check-ins were skipped, in the order the page lists them. */
const SKIPPED_BECAUSE: Record<CheckInSkipReason, string> = {
  off_admin: "Turned off by an admin",
  off_person: "Turned off by the person",
  paused: "Bot paused",
  capped: "Over the daily limit",
  no_sources: "Nothing it could read",
  unreachable: "Conversation gone",
  busy: "Another one still running",
};

/** A count as people read it, with the thousands separated. */
const number = (count: number) => count.toLocaleString();

const plural = (count: number, one: string, many: string) =>
  `${number(count)} ${count === 1 ? one : many}`;

const percent = (share: number) => `${Math.round(share * 100)}%`;

/** Check-ins that reached the model, whatever they found. */
const ran = (bot: BotCheckInMetrics) =>
  bot.runs.quiet + bot.runs.raised + bot.runs.failed;

const skipped = (bot: BotCheckInMetrics) =>
  Object.values(bot.runs.skipped).reduce((sum, count) => sum + count, 0);

/**
 * Admin, Routines: the check-ins switch and the daily limit, then how each Bot's check-ins went.
 * Routines and goals are each person's own and have nothing to set here; check-ins are the part an
 * admin sets for everybody, so they are this page's sections.
 *
 * The switch is the same "Check-ins" capability Permissions lists, at the organization's
 * scope; roles and groups are set there. The numbers are counts only: the server sends no titles
 * and no people, because what a check-in raised came from somebody's own apps.
 */
export function CheckInsPage() {
  /*
   * The switch and the limit are settings the personal edition fixes (check-ins on, 24 a day), so
   * there they say they are for a team. How check-ins went is the one person's own, and shows.
   */
  const edition = useEdition();
  const overview = useQuery({
    ...enterpriseOverviewQueryOptions(),
    enabled: edition === "team",
  });
  const [days, setDays] = useState<Days>(7);
  /*
   * The previous window's numbers stay up while the other loads, so switching between 7 and 30 days
   * changes the figures in place instead of emptying the section.
   */
  const metrics = useQuery({
    ...checkInMetricsQueryOptions(days),
    placeholderData: keepPreviousData,
  });

  return (
    <PageShell
      description="People set their own Bots' routines and goals. Check-ins are set here, for everybody: Bots check the apps people connected and say when something needs them, at most once an hour, and never act without asking."
      descriptionAsTooltip
      title="Routines"
    >
      {edition === "personal" ? (
        <PageSection title="Check-ins">
          <ForATeam />
        </PageSection>
      ) : overview.isPending ? (
        <PageSection title="Check-ins">
          <LoadingRows label="Loading check-in settings" rows={2} />
        </PageSection>
      ) : overview.error ? (
        <PageSection title="Check-ins">
          <InlineNotice
            className="mt-4"
            onRetry={() => void overview.refetch()}
            retrying={overview.isRefetching}
          >
            Couldn't load check-in settings.
          </InlineNotice>
        </PageSection>
      ) : (
        <CheckInSettings data={overview.data} />
      )}
      <Activity days={days} metrics={metrics} onDays={setDays} />
    </PageShell>
  );
}

function CheckInSettings({ data }: { data: EnterpriseOverview }) {
  const setCapability = useMutation(setCapabilityMutationOptions(queryClient));
  const setSetting = useMutation(
    setEnterpriseSettingMutationOptions(queryClient),
  );
  const [limitOpen, setLimitOpen] = useState(false);
  const capability = data.capabilities.find(
    (row) => row.capability === "proactive",
  );
  const on = capability
    ? (capability.organization ?? capability.default)
    : true;
  const overrides = capability
    ? Object.keys(capability.roles).length +
      Object.keys(capability.groups).length
    : 0;
  const saving = setCapability.isPending || setSetting.isPending;
  const failure = setCapability.error ?? setSetting.error;

  return (
    <PageSection
      info={
        <>
          These apply to everybody. To change who gets check-ins by role or
          group, use <Link to="/admin/permissions">Permissions</Link>.
        </>
      }
      title="Check-ins"
    >
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Check-ins for everybody</ItemTitle>
            <ItemDescription>
              {on ? "On for everybody" : "Off for everybody"}
              {overrides > 0
                ? ` · ${plural(overrides, "override", "overrides")} by role or group`
                : ""}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label="Check-ins for everybody"
              checked={on}
              disabled={saving}
              onCheckedChange={(checked) =>
                setCapability.mutate({
                  scopeKind: "organization",
                  scopeId: "",
                  capability: "proactive",
                  allowed: checked,
                })
              }
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item
          className="text-left"
          render={<button onClick={() => setLimitOpen(true)} type="button" />}
          size="sm"
        >
          <ItemContent>
            <ItemTitle>Daily limit</ItemTitle>
            <ItemDescription>
              {`Up to ${plural(data.settings.proactiveDailyRuns, "check-in", "check-ins")} a day per Bot, per person`}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight
              className="size-4 text-muted-foreground"
              stroke={1.75}
            />
          </ItemActions>
        </Item>
      </PageRows>
      {failure ? (
        <InlineNotice className="mt-4">{failure.message}</InlineNotice>
      ) : null}
      <DailyLimitDialog
        initial={data.settings.proactiveDailyRuns}
        onClose={() => setLimitOpen(false)}
        onSave={(value) =>
          setSetting.mutate(
            { key: "proactiveDailyRuns", value },
            { onSuccess: () => setLimitOpen(false) },
          )
        }
        open={limitOpen}
        saving={setSetting.isPending}
      />
    </PageSection>
  );
}

function Activity({
  days,
  metrics,
  onDays,
}: {
  days: Days;
  metrics: UseQueryResult<CheckInMetrics>;
  onDays: (days: Days) => void;
}) {
  const [openBot, setOpenBot] = useState<string | undefined>();
  const bot = metrics.data?.bots.find((row) => row.botId === openBot);

  return (
    <PageSection
      action={
        <SegmentedTabs
          aria-label="Period"
          onValueChange={(value) => onDays(value === "30" ? 30 : 7)}
          options={PERIOD_TABS}
          size="sm"
          value={String(days) as "7" | "30"}
        />
      }
      description="Acceptance is how many items people started, out of the ones they started or hid."
      descriptionAsTooltip
      title="How check-ins went"
    >
      {metrics.isPending ? (
        <ActivityLoading />
      ) : metrics.error ? (
        <InlineNotice
          className="mt-4"
          onRetry={() => void metrics.refetch()}
          retrying={metrics.isRefetching}
        >
          Couldn't load check-in activity.
        </InlineNotice>
      ) : (
        <div className={surface.fadeIn}>
          <Totals metrics={metrics.data} />
          {metrics.data.bots.length === 0 ? (
            <PageEmpty icon={IconRadar} title="No check-ins yet">
              A Bot starts checking in once somebody talks to it.
            </PageEmpty>
          ) : (
            <PageRows>
              {metrics.data.bots.map((row, index) => (
                <Fragment key={row.botId}>
                  {index > 0 ? <Separator /> : null}
                  <BotRow bot={row} onOpen={() => setOpenBot(row.botId)} />
                </Fragment>
              ))}
            </PageRows>
          )}
        </div>
      )}
      {bot ? (
        <BotDialog
          bot={bot}
          days={days}
          onClose={() => setOpenBot(undefined)}
        />
      ) : null}
    </PageSection>
  );
}

/**
 * A summary cell's hairlines: in four columns a line before every cell but the first; in the 2x2 a
 * phone gets, a line between the columns and one between the rows.
 */
const CELL_RULES = [
  "",
  "border-l",
  "border-t sm:border-t-0 sm:border-l",
  "border-t border-l",
] as const;

/**
 * The window's totals across every Bot, as one calm segmented bar of four numbers: something to
 * read at a glance, not four cards competing with the list of Bots under them.
 */
function Totals({ metrics }: { metrics: CheckInMetrics }) {
  const sum = (count: (bot: BotCheckInMetrics) => number) =>
    metrics.bots.reduce((total, bot) => total + count(bot), 0);
  const started = sum((bot) => bot.items.started);
  const answered = started + sum((bot) => bot.items.hidden);
  return (
    <SummaryBar
      cells={[
        {
          label: "Pings sent",
          value: number(metrics.pings.sent),
          hint:
            metrics.pings.itemsPerPing === null
              ? "No pings yet"
              : `${metrics.pings.itemsPerPing.toFixed(1)} items each`,
        },
        {
          label: "Check-ins",
          value: number(sum(ran)),
          hint: `${number(sum((bot) => bot.runs.raised))} raised something`,
        },
        {
          label: "Items raised",
          value: number(sum((bot) => bot.items.raised)),
          hint: `${number(sum((bot) => bot.items.open))} still open`,
        },
        {
          label: "Acceptance",
          // Nothing answered yet is not 0%.
          value: answered === 0 ? "–" : percent(started / answered),
          hint:
            answered === 0
              ? "No answers yet"
              : `${number(started)} of ${number(answered)} started`,
        },
      ]}
    />
  );
}

type SummaryCell = { label: string; value: string; hint: string };

function SummaryBar({ cells }: { cells: SummaryCell[] }) {
  return (
    <dl className="liquid-surface mt-3 grid grid-cols-2 overflow-hidden rounded-[14px] sm:grid-cols-4">
      {cells.map((cell, index) => (
        <div
          className={`flex min-w-0 flex-col gap-0.5 border-foreground/[0.08] px-4 py-3 ${CELL_RULES[index] ?? ""}`}
          key={cell.label}
        >
          <dt className="truncate text-[12px] text-muted-foreground leading-4">
            {cell.label}
          </dt>
          <dd className="font-semibold text-[20px] tabular-nums leading-7 tracking-[-0.01em]">
            {cell.value}
          </dd>
          <dd className="truncate text-[11.5px] text-muted-foreground/85 tabular-nums leading-4">
            {cell.hint}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The bar and the first rows drawn at their final size, so nothing moves when the numbers land. */
function ActivityLoading() {
  return (
    <>
      <Loading label="Loading check-in activity">
        <div className="liquid-surface mt-3 grid grid-cols-2 overflow-hidden rounded-[14px] sm:grid-cols-4">
          {CELL_RULES.map((rule) => (
            <div
              className={`flex flex-col gap-0.5 border-foreground/[0.08] px-4 py-3 ${rule}`}
              key={rule || "first"}
            >
              <ShimmerText h={10} lineHeight={16} w="60%" />
              <ShimmerText h={18} lineHeight={28} w={48} />
              <ShimmerText h={10} lineHeight={16} w="80%" />
            </div>
          ))}
        </div>
      </Loading>
      <LoadingRows label="Loading each Bot's check-ins" media="avatar" />
    </>
  );
}

function BotRow({
  bot,
  onOpen,
}: {
  bot: BotCheckInMetrics;
  onOpen: () => void;
}) {
  return (
    <Item
      className="text-left"
      render={<button onClick={onOpen} type="button" />}
      size="sm"
    >
      <ItemMedia>
        <AbstractAvatar name={bot.name} seed={bot.avatarSeed} size={28} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{bot.name}</ItemTitle>
        <ItemDescription>
          {[
            plural(bot.peopleOn, "person", "people"),
            plural(ran(bot), "check-in", "check-ins"),
            plural(bot.items.raised, "item", "items"),
          ].join(" · ")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {bot.acceptance === null ? (
          <span className="text-muted-foreground text-sm">No answers yet</span>
        ) : (
          <span className="text-sm tabular-nums">
            {percent(bot.acceptance)} started
          </span>
        )}
        <IconChevronRight
          className="size-4 text-muted-foreground"
          stroke={1.75}
        />
      </ItemActions>
    </Item>
  );
}

/** One Bot's whole breakdown for the window. */
function BotDialog({
  bot,
  days,
  onClose,
}: {
  bot: BotCheckInMetrics;
  days: Days;
  onClose: () => void;
}) {
  const reasons = (Object.keys(SKIPPED_BECAUSE) as CheckInSkipReason[]).filter(
    (reason) => bot.runs.skipped[reason] > 0,
  );
  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <div className="flex items-center gap-3">
            <AbstractAvatar name={bot.name} seed={bot.avatarSeed} size={32} />
            <div className="flex min-w-0 flex-col gap-0.5">
              <DialogTitle>{bot.name}</DialogTitle>
              <DialogDescription>
                {`${PERIODS[days]}. ${bot.peopleOn === 1 ? "1 person has" : `${bot.peopleOn} people have`} check-ins on now.`}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogBody className="mt-4 gap-6 overflow-y-auto">
          <div className="grid grid-cols-3 gap-2">
            <Stat
              label="Acceptance"
              value={
                bot.acceptance === null ? "None yet" : percent(bot.acceptance)
              }
            />
            <Stat label="Items raised" value={number(bot.items.raised)} />
            <Stat label="Sent in a ping" value={number(bot.pinged)} />
          </div>
          <Breakdown
            rows={[
              ["Found nothing", bot.runs.quiet],
              ["Raised something", bot.runs.raised],
              ["Couldn't finish", bot.runs.failed],
              ["Skipped before looking", skipped(bot)],
              ...reasons.map(
                (reason) =>
                  [SKIPPED_BECAUSE[reason], bot.runs.skipped[reason], true] as [
                    string,
                    number,
                    boolean,
                  ],
              ),
            ]}
            title="Check-ins"
          />
          <Breakdown
            rows={[
              ["Started", bot.items.started],
              ["Hidden", bot.items.hidden],
              ["Cleared by the Bot", bot.items.cleared],
              ["Still open", bot.items.open],
            ]}
            title="Items"
          />
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button">
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className={`${surface.inset} min-w-0 px-3 py-2.5`}>
      <p className="font-semibold text-xl tabular-nums leading-tight">
        {value}
      </p>
      <p className="mt-0.5 truncate text-muted-foreground text-xs">{label}</p>
    </div>
  );
}

/** A heading over label and count pairs. A third `true` indents a row under the one before it. */
function Breakdown({
  rows,
  title,
}: {
  rows: (readonly [string, number] | readonly [string, number, boolean])[];
  title: string;
}) {
  return (
    <section>
      <h3 className="font-medium text-sm">{title}</h3>
      <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([label, count, nested]) => (
          <Fragment key={label}>
            <dt
              className={
                nested
                  ? "truncate pl-4 text-muted-foreground"
                  : "truncate text-muted-foreground"
              }
            >
              {label}
            </dt>
            <dd className="text-right tabular-nums">{number(count)}</dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

function DailyLimitDialog({
  initial,
  onClose,
  onSave,
  open,
  saving,
}: {
  initial: number;
  onClose: () => void;
  onSave: (value: number) => void;
  open: boolean;
  saving: boolean;
}) {
  const [value, setValue] = useState(String(initial));
  const parsed = Number(value);
  const valid =
    value.trim() !== "" &&
    Number.isInteger(parsed) &&
    parsed >= 1 &&
    parsed <= 1440;
  return (
    <Dialog
      onOpenChange={(next) => (next ? setValue(String(initial)) : onClose())}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Daily limit</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4">
          <Field data-invalid={!valid}>
            <FieldLabel htmlFor="check-in-daily-limit">
              Check-ins a day per Bot, for each person
            </FieldLabel>
            <Input
              aria-invalid={!valid}
              className="tabular-nums"
              id="check-in-daily-limit"
              inputMode="numeric"
              onChange={(event) => setValue(event.target.value)}
              value={value}
            />
            <FieldDescription>
              {valid
                ? "24 is once an hour. Skipped check-ins don't count."
                : "Enter a whole number from 1 to 1440."}
            </FieldDescription>
          </Field>
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={!valid || saving}
            onClick={() => onSave(parsed)}
            size="sm"
            type="button"
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
