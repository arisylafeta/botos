import {
  IconChevronRight,
  IconClock,
  IconExternalLink,
  IconMessage,
  IconPlayerPlay,
  IconRadar,
  IconRepeat,
  IconRobot,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import {
  PageCard,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { useConfirm } from "@/components/liquid";
import { DeleteRow } from "@/components/routines/delete-row";
import { routinesOf } from "@/components/routines/new-routine-page";
import {
  RoutineDetailMissing,
  useDeletedHere,
} from "@/components/routines/routine-detail-missing";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  changeProactiveSettingMutationKey,
  changeProactiveSettingMutationOptions,
  type ProactiveChange,
  type ProactiveSetting,
  proactiveKeys,
  proactiveSettingsQueryOptions,
  sourceSite,
  updateProactiveSetting,
} from "@/lib/proactive";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import {
  checkInStatus,
  intervalItems,
  intervals,
  lastCheckInLine,
  useCheckInsBlocked,
} from "./proactive-panel";

/**
 * A check-in's page at `/routines/check-ins/$checkInId`, reached from its row on a Routines list,
 * as a goal's and a schedule's are.
 *
 * Read from the check-ins list rather than a read of its own, so the row and the page are the same
 * record. `agentId` is the Bot whose Routines page it came from, for the back link.
 */
export function CheckInRoutePage({
  checkInId,
  agentId,
}: {
  checkInId: string;
  agentId?: string;
}) {
  const settings = useQuery(proactiveSettingsQueryOptions());
  const bots = useQuery(agentListQueryOptions());
  const hidden = useQuery(agentListQueryOptions(true));
  const blocked = useCheckInsBlocked();
  const deleted = useDeletedHere<{
    setting: { id: string };
    change: ProactiveChange;
  }>(
    changeProactiveSettingMutationKey,
    ({ setting, change }) =>
      change.kind === "remove" && setting.id === checkInId,
  );
  const back = routinesOf(agentId);
  const setting = settings.data?.find((row) => row.id === checkInId);
  if (!setting)
    return (
      <RoutineDetailMissing
        back={back}
        deleted={deleted}
        icon={IconRadar}
        kind="check-in"
        read={settings}
      />
    );
  const botName =
    [...(bots.data ?? []), ...(hidden.data ?? [])].find(
      (bot) => bot.id === setting.botId,
    )?.name ?? "A Bot";
  return (
    <CheckInPage
      back={back}
      blocked={blocked}
      botName={botName}
      key={setting.id}
      setting={setting}
    />
  );
}

/**
 * Everything about one check-in: focus editing, how often it looks, status, on/off switch,
 * running it now, opening its conversation, and removing it via `useConfirm()`.
 */
export function CheckInPage({
  setting,
  botName,
  blocked,
  back,
}: {
  setting: ProactiveSetting;
  botName: string;
  /** Why no check-in runs for this person right now, or null. */
  blocked: string | null;
  /** The Routines list it came from. */
  back: LinkProps;
}) {
  const id = useId();
  const navigate = useNavigate();
  const change = useMutation(
    changeProactiveSettingMutationOptions(queryClient),
  );
  const saveFocus = useMutation({
    mutationFn: (nextFocus: string) =>
      updateProactiveSetting(setting.id, { focus: nextFocus }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: proactiveKeys.settings }),
        queryClient.invalidateQueries({ queryKey: proactiveKeys.suggestions }),
      ]),
  });
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [focus, setFocus] = useState(setting.focus);
  const focusChanged = focus !== setting.focus;

  const last = lastCheckInLine(setting.lastRun);
  const outcome = setting.lastRun?.outcome;
  /*
   * Run now was queued and nothing has started since: say it is on its way until the check-in it
   * queued shows up as the last one, so the press is never followed by nothing.
   */
  const queuedAt =
    change.isSuccess && change.data?.queued ? change.submittedAt : null;
  const onItsWay =
    queuedAt !== null &&
    !(setting.lastRun && Date.parse(setting.lastRun.startedAt) >= queuedAt);
  const removing =
    change.isPending && change.variables.change.kind === "remove";
  const watchedSite = setting.sourceLink
    ? sourceSite(setting.sourceLink)
    : null;

  return (
    <PageShell
      backButton={{ label: "Routines", linkProps: back }}
      description={[setting.subject ? botName : null, setting.focus]
        .filter(Boolean)
        .join(" · ")}
      title={setting.subject || `${botName}'s check-ins`}
      width="wide"
    >
      <div className="mt-4 grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 flex flex-col">
          <PageSection className="mt-0 md:mt-0" title="Configuration">
            <PageCard className="mt-2 border border-border bg-card/[0.97] bg-none shadow-xs backdrop-blur-none">
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  saveFocus.mutate(focus);
                }}
              >
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor={`${id}-focus`}>
                      What to look for
                    </FieldLabel>
                    <Textarea
                      id={`${id}-focus`}
                      maxLength={1000}
                      onChange={(event) => setFocus(event.target.value)}
                      placeholder="Describe what signals, updates, or changes this Bot should flag for you."
                      rows={4}
                      value={focus}
                    />
                  </Field>
                </FieldGroup>
                {saveFocus.error ? (
                  <p className="mt-3 text-destructive text-sm" role="alert">
                    {saveFocus.error.message}
                  </p>
                ) : null}
                <div className="mt-4 flex flex-wrap justify-end gap-2">
                  <Button
                    className="rounded-full"
                    disabled={!focusChanged || saveFocus.isPending}
                    onClick={() => {
                      setFocus(setting.focus);
                      saveFocus.reset();
                    }}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    Discard changes
                  </Button>
                  <Button
                    className="rounded-full"
                    disabled={!focusChanged || saveFocus.isPending}
                    size="sm"
                    type="submit"
                  >
                    {saveFocus.isPending ? "Saving…" : "Save"}
                  </Button>
                </div>
              </form>
            </PageCard>
          </PageSection>

          <PageSection title="Schedule & Status">
            <PageRows>
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconClock />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{checkInStatus(setting, blocked)}</ItemTitle>
                  {onItsWay ? (
                    <ItemDescription>
                      Queued. It checks in within a minute.
                    </ItemDescription>
                  ) : last ? (
                    <ItemDescription
                      className={cn(
                        "line-clamp-none tabular-nums",
                        outcome === "failed" && "text-destructive",
                      )}
                    >
                      {last}
                    </ItemDescription>
                  ) : null}
                </ItemContent>
              </Item>
              <Separator />
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconRepeat />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    <label htmlFor={`${id}-interval`}>How often</label>
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  {/* Writes on pick: one value, no draft worth holding. */}
                  <Select
                    disabled={change.isPending}
                    items={intervalItems}
                    onValueChange={(minutes) => {
                      if (
                        minutes !== null &&
                        minutes !== setting.intervalMinutes
                      )
                        change.mutate({
                          setting,
                          change: { kind: "interval", minutes },
                        });
                    }}
                    value={setting.intervalMinutes}
                  >
                    <SelectTrigger className="w-44" id={`${id}-interval`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {intervals.map((interval) => (
                        <SelectItem
                          key={interval.minutes}
                          value={interval.minutes}
                        >
                          {interval.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </ItemActions>
              </Item>
              {setting.sourceLink ? (
                <>
                  <Separator />
                  <Item
                    render={
                      <a
                        href={setting.sourceLink}
                        rel="noreferrer"
                        target="_blank"
                      />
                    }
                    size="sm"
                  >
                    <ItemMedia variant="icon">
                      <IconExternalLink />
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      <ItemTitle>Watched source</ItemTitle>
                      <ItemDescription className="truncate">
                        {watchedSite ?? setting.sourceLink}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <IconChevronRight
                        aria-hidden="true"
                        className="size-4 text-muted-foreground"
                      />
                    </ItemActions>
                  </Item>
                </>
              ) : null}
            </PageRows>
          </PageSection>
        </div>

        <aside className="lg:sticky lg:top-6">
          <PageSection className="mt-0 md:mt-0" title="Actions">
            <PageRows>
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconRadar />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>On</ItemTitle>
                  <ItemDescription>
                    {setting.enabled
                      ? "It looks on its own, and tells you when something needs you."
                      : "Off. It won't look until you turn it on."}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  {/* Binary and immediate: it takes effect when switched, there is no save. */}
                  <Switch
                    aria-label="Check-ins on"
                    checked={setting.enabled}
                    disabled={change.isPending}
                    onCheckedChange={(next) => {
                      if (next !== setting.enabled)
                        change.mutate({ setting, change: { kind: "toggle" } });
                    }}
                  />
                </ItemActions>
              </Item>
              <Separator />
              <Item
                render={
                  <button
                    disabled={!setting.enabled || !!blocked || change.isPending}
                    onClick={() =>
                      change.mutate({ setting, change: { kind: "run" } })
                    }
                    type="button"
                  />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconPlayerPlay />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {change.isPending && change.variables.change.kind === "run"
                      ? "Starting…"
                      : "Run now"}
                  </ItemTitle>
                  <ItemDescription>
                    {setting.enabled
                      ? "Looks now, instead of waiting for the next time. It only reads."
                      : "It's off. Turn it on first."}
                  </ItemDescription>
                </ItemContent>
              </Item>
              {setting.conversationId ? (
                <>
                  <Separator />
                  <Item
                    render={
                      <Link
                        params={{ channelId: setting.conversationId }}
                        to="/channel/$channelId"
                      />
                    }
                    size="sm"
                  >
                    <ItemMedia variant="icon">
                      <IconMessage />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>Open conversation</ItemTitle>
                      <ItemDescription>
                        View check-in updates in chat
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <IconChevronRight
                        aria-hidden="true"
                        className="size-4 text-muted-foreground"
                      />
                    </ItemActions>
                  </Item>
                </>
              ) : null}
              <Separator />
              <Item
                render={
                  <Link
                    params={{ agentId: setting.botId }}
                    to="/bots/$agentId/routines"
                  />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconRobot />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{botName}</ItemTitle>
                  <ItemDescription>View Bot routines</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight
                    aria-hidden="true"
                    className="size-4 text-muted-foreground"
                  />
                </ItemActions>
              </Item>
              <Separator />
              <DeleteRow
                description={`${botName} stops looking at this for good.`}
                onClick={async () => {
                  change.reset();
                  const agreed = await confirm({
                    title: "Remove this check-in?",
                    description: `${botName} stops looking at this for good. You can't undo this.`,
                    confirmLabel: "Remove",
                    tone: "destructive",
                  });
                  if (!agreed) return;
                  change.mutate(
                    { setting, change: { kind: "remove" } },
                    // Usually the route has gone back already, on the list without it. This is
                    // for a list that couldn't be read again.
                    { onSuccess: () => navigate({ ...back, replace: true }) },
                  );
                }}
                pending={removing}
                title="Remove check-in"
              />
            </PageRows>
            {change.error ? (
              <p className="mt-3 text-destructive text-sm" role="alert">
                {change.error.message}
              </p>
            ) : null}
          </PageSection>
        </aside>
      </div>

      {confirmDialog}
    </PageShell>
  );
}
