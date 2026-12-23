import {
  IconActivity,
  IconBell,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconDeviceMobile,
  IconEyeOff,
  IconPin,
  IconPlayerPause,
  IconRefresh,
  IconShare,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useEffect, useState } from "react";
import { ResetDialog } from "@/components/bot-profile/manage";
import { BotShareDialog } from "@/components/bot-profile/sharing";
import { useBotPlugins } from "@/components/bot-profile/use-bot-reads";
import { ChoiceSelect } from "@/components/bots/choice-select";
import { InlineError, LIQUID_FOCUS } from "@/components/bots/liquid";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { SurfaceCard } from "@/components/layout/page-parts";
import {
  GlassSwitch,
  SecondaryGlassButton,
  useConfirm,
} from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/toast";
import {
  countLabel,
  memorySummary,
  reachSummary,
} from "@/lib/agents/bot-summaries";
import {
  deleteAgentMutationOptions,
  duplicateAgentMutationOptions,
  setAgentHiddenMutationOptions,
  setAgentPinnedMutationOptions,
} from "@/lib/agents/mutations";
import type { AgentProfile as Bot } from "@/lib/agents/queries";
import { approvalInboxOptions, ruleCoversBot } from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  setBotNotifyMutationOptions,
  setBotPausedMutationOptions,
} from "@/lib/bot-lifecycle/mutations";
import {
  type BotNotify,
  botLifecycleQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { destinationsQueryOptions } from "@/lib/delivery";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersMemory,
} from "@/lib/deployment/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { memorySourcesQueryOptions } from "@/lib/memory";
import {
  requestNotificationPermission,
  useNotificationPermission,
} from "@/lib/notifications/permission";
import { primitive } from "@/lib/primitives";
import { teamBotsQueryOptions } from "@/lib/team-bots";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

const NOTIFY_LABEL: Record<BotNotify, string> = {
  all: "Everything",
  needs_input: "Only when it needs me",
  none: "Nothing",
};

const ROW_BASE =
  "flex min-h-[42px] w-full items-center justify-between gap-3 px-3.5 py-2 text-left text-[13px] transition-colors";
const ROW_INTERACTIVE = cn(
  ROW_BASE,
  LIQUID_FOCUS,
  "hover:bg-foreground/[0.04] active:bg-foreground/[0.06] disabled:pointer-events-none disabled:opacity-50",
);

/**
 * Simple Share pill button in the sidebar header.
 * In Team edition (when the user can publish or view team sharing), opens `BotShareDialog`.
 * In Personal edition, copies the Bot link straight to the clipboard.
 */
export function BotShareButton({ profile }: { profile: Bot }) {
  const me = useQuery(currentUserQueryOptions()).data;
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const teamBots = useQuery({ ...teamBotsQueryOptions(), enabled: !personal });
  const published = teamBots.data?.find((bot) => bot.botId === profile.id);
  const admin = isOrganizationAdmin(me?.role);
  const canOpenShareDialog =
    !personal && (profile.mine || admin || published !== undefined);

  const [shareOpen, setShareOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleClick = () => {
    if (canOpenShareDialog) {
      setShareOpen(true);
      return;
    }
    const url =
      typeof window !== "undefined"
        ? `${window.location.origin}/bots/${encodeURIComponent(profile.id)}`
        : `/bots/${encodeURIComponent(profile.id)}`;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(url).then(() => {
        setCopied(true);
        toast.add({ title: "Bot link copied", type: "success" });
      });
    }
  };

  return (
    <>
      <SecondaryGlassButton
        aria-label={`Share ${profile.name}`}
        className="flex-1"
        icon={
          copied ? (
            <IconCheck className="size-3.5" stroke={2} />
          ) : (
            <IconShare className="size-3.5" stroke={1.75} />
          )
        }
        iconPosition="start"
        onClick={handleClick}
        size="sm"
      >
        {copied ? "Copied" : "Share"}
      </SecondaryGlassButton>
      {canOpenShareDialog ? (
        <BotShareDialog
          agent={profile}
          onOpenChange={setShareOpen}
          open={shareOpen}
        />
      ) : null}
    </>
  );
}

type CapabilityRow = {
  to:
    | "/bots/$agentId/skills"
    | "/bots/$agentId/memory"
    | "/bots/$agentId/approvals"
    | "/bots/$agentId/computer"
    | "/bots/$agentId/activity"
    | "/bots/$agentId/reach";
  title: string;
  icon: React.ComponentType<{ className?: string; stroke?: number }>;
  summary: string;
};

/**
 * Compact grouped capability rows inside the Bot sidebar: Skills, Memory, Approvals,
 * Computer (when available), Activity, and Reaching you (team edition).
 */
export function BotCapabilitiesCard({ profile }: { profile: Bot }) {
  const me = useQuery(currentUserQueryOptions()).data;
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const memory = useOffersMemory();
  const sources = useQuery({ ...memorySourcesQueryOptions(), enabled: memory });
  const plugins = useBotPlugins(profile.id);
  const approvals = useQuery(approvalInboxOptions());
  const reach = useQuery({
    ...destinationsQueryOptions(),
    enabled: !personal,
  });

  const admin = isOrganizationAdmin(me?.role);
  const desktop = desktopShell() !== null;
  const hasComputer = desktop || personal || (profile.isolated && admin);

  const rows: CapabilityRow[] = [
    {
      to: "/bots/$agentId/skills",
      title: primitive("skills").label,
      icon: primitive("skills").icon,
      summary: plugins.data
        ? countLabel(plugins.data.skills.length, "skill", "skills", "None")
        : "",
    },
    ...(memory
      ? [
          {
            to: "/bots/$agentId/memory" as const,
            title: primitive("memory").label,
            icon: primitive("memory").icon,
            summary: sources.data
              ? memorySummary(
                  sources.data.filter((source) => source.botId === profile.id)
                    .length,
                )
              : "",
          },
        ]
      : []),
    {
      to: "/bots/$agentId/approvals",
      title: primitive("approvals").label,
      icon: primitive("approvals").icon,
      summary: approvals.data
        ? countLabel(
            approvals.data.rules.filter(
              (rule) =>
                rule.botId !== "*" && ruleCoversBot(rule.botId, profile.id),
            ).length,
            "rule",
            "rules",
            "None",
          )
        : "",
    },
    ...(hasComputer
      ? [
          {
            to: "/bots/$agentId/computer" as const,
            title: primitive("computer").label,
            icon: primitive("computer").icon,
            summary: profile.isolated
              ? profile.isolationActive
                ? "Own computer"
                : "Shared"
              : desktop
                ? "Folders & browser"
                : "Browser",
          },
        ]
      : []),
    {
      to: "/bots/$agentId/activity",
      title: "Activity",
      icon: IconActivity,
      summary: "",
    },
    ...(personal
      ? []
      : [
          {
            to: "/bots/$agentId/reach" as const,
            title: "Reaching you",
            icon: IconDeviceMobile,
            summary: reach.data
              ? reachSummary(
                  reach.data
                    .filter((destination) => destination.botId === profile.id)
                    .map((destination) => destination.transport),
                )
              : "",
          },
        ]),
  ];

  return (
    <section className="flex flex-col gap-2">
      <h2 className="font-medium text-[12px] text-muted-foreground">
        Capabilities
      </h2>
      <SurfaceCard className="overflow-hidden p-0">
        {rows.map(({ to, title, icon: Icon, summary }, index) => (
          <Fragment key={to}>
            {index > 0 ? <Separator className="ml-10" /> : null}
            <Link
              className={ROW_INTERACTIVE}
              params={{ agentId: profile.id }}
              to={to}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Icon
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                  stroke={1.75}
                />
                <span className="truncate font-medium">{title}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-muted-foreground">
                {summary ? (
                  <span className="max-w-[120px] truncate tabular-nums">
                    {summary}
                  </span>
                ) : null}
                <IconChevronRight
                  aria-hidden
                  className="size-3.5 shrink-0 opacity-60"
                  stroke={1.75}
                />
              </span>
            </Link>
          </Fragment>
        ))}
      </SurfaceCard>
    </section>
  );
}

/**
 * Collapsed-by-default "Advanced" disclosure at the bottom of the Bot sidebar.
 * Holds Active/Pause, Notifications, Pin, Hide, Duplicate, Reset, and Delete so the main
 * sidebar stays uncluttered.
 */
export function BotAdvancedSection({
  profile,
  channelId,
  onHidden,
  onDuplicated,
  onDeleted,
}: {
  profile: Bot;
  channelId?: string;
  onHidden?: () => void;
  onDuplicated?: (copyId: string) => void;
  onDeleted?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [deleteChatOpen, setDeleteChatOpen] = useState(false);

  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const lifecycle = useQuery({
    ...botLifecycleQueryOptions(profile.id),
    enabled: open,
  });
  const permission = useNotificationPermission();

  const pause = useMutation(setBotPausedMutationOptions(queryClient));
  const notify = useMutation(setBotNotifyMutationOptions(queryClient));
  const setPinned = useMutation(setAgentPinnedMutationOptions(queryClient));
  const setHidden = useMutation(setAgentHiddenMutationOptions(queryClient));
  const duplicate = useMutation(duplicateAgentMutationOptions(queryClient));
  const remove = useMutation(deleteAgentMutationOptions(queryClient));
  const { confirm, dialog: confirmDialog } = useConfirm();

  const assigned = profile.assignedToMe === true;
  const error =
    pause.error ??
    notify.error ??
    setPinned.error ??
    setHidden.error ??
    duplicate.error ??
    remove.error;

  const askToDelete = async () => {
    const agreed = await confirm({
      title: `Delete ${profile.name}?`,
      description: personal
        ? "You can still read your conversations with it, but it can't reply. You can't undo this."
        : "It's deleted for everyone. You can't undo this.",
      confirmLabel: "Delete Bot",
      tone: "destructive",
    });
    if (!agreed) return;
    await remove.mutateAsync(profile.id).then(
      () => onDeleted?.(),
      () => undefined,
    );
  };

  return (
    <section className="flex flex-col gap-2">
      <button
        aria-expanded={open}
        className={cn(
          LIQUID_FOCUS,
          "flex w-full items-center justify-between rounded-lg px-1 py-1.5 font-medium text-[12px] text-muted-foreground transition-colors hover:text-foreground",
        )}
        onClick={() => setOpen((was) => !was)}
        type="button"
      >
        <span>Advanced</span>
        <IconChevronDown
          aria-hidden
          className={cn(
            "size-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none",
            open && "rotate-180",
          )}
          stroke={2}
        />
      </button>

      {open ? (
        <>
          {error ? (
            <InlineError className="mt-0">{error.message}</InlineError>
          ) : null}
          <SurfaceCard className="overflow-hidden p-0">
            {/* Active (Pause / Resume) */}
            <div className={ROW_BASE}>
              <span className="flex min-w-0 items-center gap-2.5">
                <IconPlayerPause
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                  stroke={1.75}
                />
                <span className="truncate font-medium">Active</span>
              </span>
              <GlassSwitch
                aria-busy={pause.isPending || undefined}
                aria-label="Active"
                checked={lifecycle.data ? !lifecycle.data.paused : true}
                disabled={lifecycle.isPending || lifecycle.isError}
                onCheckedChange={(active) =>
                  pause.mutate({ agentId: profile.id, paused: !active })
                }
                readOnly={pause.isPending}
              />
            </div>

            <Separator className="ml-10" />

            {/* Notifications */}
            <div className={ROW_BASE}>
              <span className="flex min-w-0 items-center gap-2.5">
                <IconBell
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                  stroke={1.75}
                />
                <span className="truncate font-medium">Notifications</span>
              </span>
              <ChoiceSelect
                aria-label="Notifications"
                disabled={
                  lifecycle.isPending || lifecycle.isError || notify.isPending
                }
                onValueChange={(next) =>
                  notify.mutate({ agentId: profile.id, notify: next })
                }
                options={NOTIFY_LABEL}
                value={lifecycle.data?.notify ?? "needs_input"}
              />
            </div>

            {permission === "default" ? (
              <>
                <Separator className="ml-10" />
                <div className={ROW_BASE}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <IconBell
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground"
                      stroke={1.75}
                    />
                    <span className="truncate text-muted-foreground">
                      Browser alerts
                    </span>
                  </span>
                  <Button
                    className="rounded-full"
                    onClick={() => void requestNotificationPermission()}
                    size="xs"
                    variant="outline"
                  >
                    Turn on
                  </Button>
                </div>
              </>
            ) : null}

            <Separator className="ml-10" />

            {/* Pinned */}
            <div className={ROW_BASE}>
              <span className="flex min-w-0 items-center gap-2.5">
                <IconPin
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                  stroke={1.75}
                />
                <span className="truncate font-medium">Pinned</span>
              </span>
              <GlassSwitch
                aria-busy={setPinned.isPending || undefined}
                aria-label="Pinned"
                checked={profile.pinned || assigned}
                disabled={assigned}
                onCheckedChange={(pinned) =>
                  setPinned.mutate({ agentId: profile.id, pinned })
                }
                readOnly={setPinned.isPending}
              />
            </div>

            <Separator className="ml-10" />

            {/* Hidden */}
            <div className={ROW_BASE}>
              <span className="flex min-w-0 items-center gap-2.5">
                <IconEyeOff
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                  stroke={1.75}
                />
                <span className="truncate font-medium">Hidden</span>
              </span>
              <GlassSwitch
                aria-busy={setHidden.isPending || undefined}
                aria-label="Hidden"
                checked={profile.hidden}
                disabled={assigned}
                onCheckedChange={(hidden) =>
                  setHidden.mutate(
                    { agentId: profile.id, hidden },
                    { onSuccess: () => (hidden ? onHidden?.() : undefined) },
                  )
                }
                readOnly={setHidden.isPending}
              />
            </div>

            <Separator className="ml-10" />

            {/* Duplicate */}
            <button
              className={ROW_INTERACTIVE}
              disabled={duplicate.isPending}
              onClick={async () => {
                try {
                  const copy = await duplicate.mutateAsync(profile.id);
                  onDuplicated?.(copy.id);
                } catch {
                  // Error is surfaced in the section banner above.
                }
              }}
              type="button"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <IconCopy
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                  stroke={1.75}
                />
                <span className="truncate font-medium">
                  {duplicate.isPending ? "Duplicating…" : "Duplicate"}
                </span>
              </span>
            </button>

            <Separator className="ml-10" />

            {/* Reset */}
            <button
              className={ROW_INTERACTIVE}
              onClick={() => setResetOpen(true)}
              type="button"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <IconRefresh
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                  stroke={1.75}
                />
                <span className="truncate font-medium">Reset</span>
              </span>
              <IconChevronRight
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground opacity-60"
                stroke={1.75}
              />
            </button>

            {/* Delete Bot (for manageable Bots) or Delete conversation (for non-manageable Bots) */}
            {profile.canManage ? (
              <>
                <Separator className="ml-10" />
                <button
                  className={cn(ROW_INTERACTIVE, "text-destructive")}
                  disabled={remove.isPending}
                  onClick={() => void askToDelete()}
                  type="button"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <IconTrash
                      aria-hidden
                      className="size-4 shrink-0"
                      stroke={1.75}
                    />
                    <span className="truncate font-medium">Delete Bot</span>
                  </span>
                </button>
              </>
            ) : channelId ? (
              <>
                <Separator className="ml-10" />
                <button
                  className={cn(ROW_INTERACTIVE, "text-destructive")}
                  onClick={() => setDeleteChatOpen(true)}
                  type="button"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <IconTrash
                      aria-hidden
                      className="size-4 shrink-0"
                      stroke={1.75}
                    />
                    <span className="truncate font-medium">
                      Delete conversation
                    </span>
                  </span>
                </button>
              </>
            ) : null}
          </SurfaceCard>
        </>
      ) : null}

      <ResetDialog
        agent={profile}
        onOpenChange={setResetOpen}
        open={resetOpen}
      />
      {channelId && !profile.canManage ? (
        <DeleteConversationDialog
          channelId={channelId}
          leave={async () => onDeleted?.()}
          onOpenChange={setDeleteChatOpen}
          open={deleteChatOpen}
          title={profile.name}
        />
      ) : null}
      {confirmDialog}
    </section>
  );
}
