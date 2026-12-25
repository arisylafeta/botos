import {
  IconChevronDown,
  IconChevronRight,
  IconRefresh,
  IconRobot,
  IconShieldCheck,
  IconShieldLock,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { InlineNotice } from "@/components/channels/inline-notice";
import { PageRows, PageSection } from "@/components/layout/page-parts";
import { StatusPill } from "@/components/liquid";
import { Button } from "@/components/ui/button";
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
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  giveBotAppMutationOptions,
  takeBackBotAppMutationOptions,
} from "@/lib/app-access/mutations";
import { saveAppGrantsMutationOptions } from "@/lib/app-grants/mutations";
import { refreshPluginServerMutationOptions } from "@/lib/apps/mutations";
import {
  invalidatePlugins,
  setPluginGrantMutationOptions,
} from "@/lib/plugins/mutations";
import type { PluginServer } from "@/lib/plugins/queries";
import { cn } from "@/lib/utils";

function addKey(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  if (set.has(key)) return set;
  const next = new Set(set);
  next.add(key);
  return next;
}

function removeKey(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  if (!set.has(key)) return set;
  const next = new Set(set);
  next.delete(key);
  return next;
}

function toolKey(botId: string, ref: string): string {
  return `${botId}:${ref}`;
}

/**
 * Per-app Bot & tool permission controls for direct `user-oauth` connections (Treg, Monid,
 * Firecrawl, etc.) right on `Connections -> <App>`.
 *
 * - Flipping a Bot ON gives it ALL tools on this app (including write/paid tools like Treg `call`).
 * - Expanding a Bot lets you toggle individual tools on or off cleanly.
 * - `Refresh tools` re-discovers tools directly from the connected MCP server.
 */
export function OAuthBotPermissions({
  appKey,
  appTitle,
  isAdmin = false,
  server,
}: {
  appKey: string;
  appTitle: string;
  isAdmin?: boolean;
  server: PluginServer;
}) {
  const queryClient = useQueryClient();
  const botsQuery = useQuery(agentListQueryOptions());
  const [expandedBotId, setExpandedBotId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bulkPending, setBulkPending] = useState(false);
  const [pendingBots, setPendingBots] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [pendingTools, setPendingTools] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const giveApp = useMutation({
    ...giveBotAppMutationOptions(queryClient),
    onError: (err) => setError(err.message),
    onMutate: (variables) => {
      setError(null);
      setPendingBots((prev) => addKey(prev, variables.agentId));
    },
    onSettled: (_data, _err, variables) => {
      setPendingBots((prev) => removeKey(prev, variables.agentId));
      return invalidatePlugins(queryClient);
    },
  });
  const takeBackApp = useMutation({
    ...takeBackBotAppMutationOptions(queryClient),
    onError: (err) => setError(err.message),
    onMutate: (variables) => {
      setError(null);
      setPendingBots((prev) => addKey(prev, variables.agentId));
    },
    onSettled: (_data, _err, variables) => {
      setPendingBots((prev) => removeKey(prev, variables.agentId));
      return invalidatePlugins(queryClient);
    },
  });
  const batchGrants = useMutation({
    ...saveAppGrantsMutationOptions(queryClient),
    onError: (err) => setError(err.message),
    onMutate: (variables) => {
      setError(null);
      setPendingBots((prev) => addKey(prev, variables.agentId));
    },
    onSettled: (_data, _err, variables) => {
      setPendingBots((prev) => removeKey(prev, variables.agentId));
      return invalidatePlugins(queryClient);
    },
  });
  const setGrant = useMutation({
    ...setPluginGrantMutationOptions(queryClient),
    onError: (err) => setError(err.message),
    onMutate: (variables) => {
      setError(null);
      setPendingTools((prev) =>
        addKey(prev, toolKey(variables.agentId, variables.ref)),
      );
    },
    onSettled: (_data, _err, variables) => {
      setPendingTools((prev) =>
        removeKey(prev, toolKey(variables.agentId, variables.ref)),
      );
      return invalidatePlugins(queryClient);
    },
  });
  const refreshTools = useMutation({
    ...refreshPluginServerMutationOptions(queryClient),
    onError: (err) => setError(err.message),
    onMutate: () => setError(null),
  });

  const tools = server.tools ?? [];
  const totalTools = tools.length;
  const bots = botsQuery.data ?? [];
  const manageableBots = bots.filter((bot) => isAdmin || bot.mine === true);
  const enabledBotCount = bots.filter((bot) =>
    tools.some((tool) => tool.grantedTo.includes(bot.id)),
  ).length;
  const allManageableEnabled =
    manageableBots.length > 0 &&
    totalTools > 0 &&
    manageableBots.every((bot) =>
      tools.some((tool) => tool.grantedTo.includes(bot.id)),
    );
  const hasRevocableManageableGrants = manageableBots.some((bot) =>
    isAdmin
      ? tools.some((tool) => tool.grantedTo.includes(bot.id))
      : tools.some(
          (tool) =>
            tool.grantedTo.includes(bot.id) &&
            (tool.ownerGrantedTo?.includes(bot.id) ?? bot.mine === true),
        ),
  );
  const anyMutationPending =
    bulkPending ||
    pendingBots.size > 0 ||
    pendingTools.size > 0 ||
    giveApp.isPending ||
    takeBackApp.isPending ||
    batchGrants.isPending ||
    setGrant.isPending ||
    refreshTools.isPending;

  const allBotsSummary = botsQuery.isPending
    ? "Loading Bots…"
    : botsQuery.isError
      ? "Couldn't load Bots"
      : bots.length === 0
        ? "No Bots yet"
        : totalTools === 0
          ? "No tools loaded"
          : enabledBotCount === 0
            ? "Off for all Bots"
            : enabledBotCount === bots.length
              ? bots.length === 1
                ? "1 Bot enabled"
                : `All ${bots.length} Bots enabled`
              : `${enabledBotCount} of ${bots.length} Bots enabled`;

  const handleToggleAllBots = async (checked: boolean) => {
    if (anyMutationPending || totalTools === 0 || manageableBots.length === 0) {
      return;
    }
    setError(null);
    setBulkPending(true);
    try {
      const results = checked
        ? await Promise.allSettled(
            manageableBots.map((bot) => {
              const missingRefs = tools
                .filter((tool) => !tool.grantedTo.includes(bot.id))
                .map((tool) => tool.ref);
              if (missingRefs.length === 0) return Promise.resolve();
              if (
                bot.mine === true &&
                (!isAdmin || server.ownerGrants === "any")
              ) {
                return giveApp.mutateAsync({ agentId: bot.id, app: appKey });
              }
              if (!isAdmin) return Promise.resolve();
              return batchGrants.mutateAsync({
                add: missingRefs,
                agentId: bot.id,
                app: appKey,
                remove: [],
              });
            }),
          )
        : await Promise.allSettled(
            manageableBots.map((bot) => {
              if (isAdmin) {
                const remove = tools
                  .filter((tool) => tool.grantedTo.includes(bot.id))
                  .map((tool) => tool.ref);
                if (remove.length === 0) return Promise.resolve();
                return batchGrants.mutateAsync({
                  add: [],
                  agentId: bot.id,
                  app: appKey,
                  remove,
                });
              }
              if (bot.mine === true) {
                const hasOwnerGrants = tools.some(
                  (tool) =>
                    tool.grantedTo.includes(bot.id) &&
                    (tool.ownerGrantedTo?.includes(bot.id) ?? true),
                );
                if (!hasOwnerGrants) return Promise.resolve();
                return takeBackApp.mutateAsync({
                  agentId: bot.id,
                  app: appKey,
                });
              }
              return Promise.resolve();
            }),
          );
      const firstRejected = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      if (firstRejected) {
        setError(
          firstRejected.reason instanceof Error
            ? firstRejected.reason.message
            : "Couldn't update access for all Bots.",
        );
      }
    } finally {
      setBulkPending(false);
    }
  };

  return (
    <>
      <PageSection title="General access">
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconRobot />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>All Bots</ItemTitle>
              <ItemDescription>{allBotsSummary}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label={`Allow all Bots to use ${appTitle}`}
                checked={allManageableEnabled}
                disabled={
                  anyMutationPending ||
                  botsQuery.isPending ||
                  totalTools === 0 ||
                  manageableBots.length === 0 ||
                  (allManageableEnabled && !hasRevocableManageableGrants)
                }
                onCheckedChange={(checked) => {
                  void handleToggleAllBots(checked);
                }}
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item render={<Link to="/approvals" />} size="sm">
            <ItemMedia variant="icon">
              <IconShieldCheck />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Approval rules</ItemTitle>
              <ItemDescription>
                Require approval before Bots run paid or write actions
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>

      <PageSection
        action={
          <Button
            disabled={refreshTools.isPending}
            onClick={() => refreshTools.mutate(appKey)}
            size="sm"
            type="button"
            variant="ghost"
          >
            <IconRefresh
              className={cn(
                "size-3.5",
                refreshTools.isPending && "animate-spin",
              )}
              stroke={1.8}
            />
            {refreshTools.isPending ? "Refreshing…" : "Refresh tools"}
          </Button>
        }
        description={`Choose which Bots can use your ${appTitle} account and which actions they can run.`}
        title="Bots & permissions"
      >
        {error ? (
          <InlineNotice className="mb-3 break-words">{error}</InlineNotice>
        ) : null}

        {server.lastError ? (
          <InlineNotice className="mb-3 break-words">
            {server.lastError}
          </InlineNotice>
        ) : null}

        {botsQuery.isPending ? (
          <PageRows>
            <Item size="sm">
              <ItemContent>
                <ItemDescription>Loading Bots…</ItemDescription>
              </ItemContent>
            </Item>
          </PageRows>
        ) : botsQuery.isError ? (
          <InlineNotice
            onRetry={() => void botsQuery.refetch()}
            retrying={botsQuery.isFetching}
          >
            Couldn't load your Bots. Try again in a moment.
          </InlineNotice>
        ) : bots.length === 0 ? (
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconRobot />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>No Bots yet</ItemTitle>
                <ItemDescription>
                  Create a Bot to let it use your {appTitle} account.
                </ItemDescription>
              </ItemContent>
            </Item>
          </PageRows>
        ) : (
          <PageRows>
            {bots.map((bot, index) => {
              const grantedCount = tools.filter((tool) =>
                tool.grantedTo.includes(bot.id),
              ).length;
              const ownerGrantedCount = tools.filter(
                (tool) =>
                  tool.grantedTo.includes(bot.id) &&
                  (tool.ownerGrantedTo?.includes(bot.id) ?? bot.mine === true),
              ).length;
              const allGranted = totalTools > 0 && grantedCount === totalTools;
              const anyGranted = grantedCount > 0;
              const hasAdminOnlyGrants =
                !isAdmin && grantedCount > ownerGrantedCount;
              const allAdminManagedOnly =
                anyGranted && !isAdmin && ownerGrantedCount === 0;
              const canManageBot = isAdmin || bot.mine === true;
              const expanded = expandedBotId === bot.id;
              const botMasterBusy = pendingBots.has(bot.id);
              const botHasPendingTool = tools.some((tool) =>
                pendingTools.has(toolKey(bot.id, tool.ref)),
              );
              const botBusy = bulkPending || botMasterBusy || botHasPendingTool;

              const baseStatus =
                totalTools === 0
                  ? "No tools loaded"
                  : allGranted
                    ? `All ${totalTools} tools`
                    : anyGranted
                      ? `${grantedCount} of ${totalTools} tools`
                      : "Off";
              const statusLabel = !canManageBot
                ? `${baseStatus} · Managed by owner`
                : allAdminManagedOnly
                  ? `${baseStatus} · Admin-managed`
                  : hasAdminOnlyGrants
                    ? `${baseStatus} · Includes admin grants`
                    : baseStatus;

              return (
                <Fragment key={bot.id}>
                  {index > 0 ? <Separator /> : null}
                  <div>
                    <Item size="sm">
                      <ItemMedia className="self-center">
                        <BotOSAvatar
                          avatarDesign={bot.avatarDesign ?? undefined}
                          botId={bot.id}
                          name={bot.name}
                          seed={bot.id}
                          size={32}
                        />
                      </ItemMedia>
                      <ItemContent>
                        <button
                          aria-expanded={expanded}
                          className="flex w-full min-w-0 cursor-pointer flex-col items-start justify-center rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) max-md:min-h-11"
                          onClick={() =>
                            setExpandedBotId(expanded ? null : bot.id)
                          }
                          type="button"
                        >
                          <span className="flex w-full min-w-0 items-center gap-1.5">
                            <span className="truncate font-medium text-foreground text-sm leading-snug">
                              {bot.name}
                            </span>
                            <IconChevronDown
                              aria-hidden="true"
                              className={cn(
                                "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
                                expanded && "rotate-180",
                              )}
                              stroke={2}
                            />
                          </span>
                          <span className="line-clamp-2 text-muted-foreground text-xs leading-normal">
                            {statusLabel}
                          </span>
                        </button>
                      </ItemContent>
                      <ItemActions>
                        <Switch
                          aria-label={`Allow ${bot.name} to use ${appTitle}`}
                          checked={anyGranted}
                          disabled={
                            !canManageBot ||
                            totalTools === 0 ||
                            allAdminManagedOnly ||
                            botBusy
                          }
                          onCheckedChange={(checked) => {
                            if (checked) {
                              if (
                                bot.mine === true &&
                                (!isAdmin || server.ownerGrants === "any")
                              ) {
                                giveApp.mutate({
                                  agentId: bot.id,
                                  app: appKey,
                                });
                                return;
                              }
                              if (!isAdmin) return;
                              const add = tools
                                .filter(
                                  (tool) => !tool.grantedTo.includes(bot.id),
                                )
                                .map((tool) => tool.ref);
                              if (add.length > 0) {
                                batchGrants.mutate({
                                  add,
                                  agentId: bot.id,
                                  app: appKey,
                                  remove: [],
                                });
                              }
                              return;
                            }
                            if (isAdmin) {
                              const remove = tools
                                .filter((tool) =>
                                  tool.grantedTo.includes(bot.id),
                                )
                                .map((tool) => tool.ref);
                              if (remove.length > 0) {
                                batchGrants.mutate({
                                  add: [],
                                  agentId: bot.id,
                                  app: appKey,
                                  remove,
                                });
                              }
                              return;
                            }
                            if (bot.mine === true) {
                              takeBackApp.mutate({
                                agentId: bot.id,
                                app: appKey,
                              });
                            }
                          }}
                        />
                      </ItemActions>
                    </Item>

                    {expanded ? (
                      <div className="border-border/50 border-t bg-foreground/[0.02] px-3 py-2">
                        {totalTools === 0 ? (
                          <div className="flex items-center justify-between gap-3 py-1.5 text-muted-foreground text-xs">
                            <span>
                              No tools discovered yet for {appTitle}. Refresh to
                              load them.
                            </span>
                            <Button
                              disabled={refreshTools.isPending}
                              onClick={() => refreshTools.mutate(appKey)}
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              Refresh
                            </Button>
                          </div>
                        ) : (
                          <div className="divide-y divide-border/40">
                            {tools.map((tool) => {
                              const granted = tool.grantedTo.includes(bot.id);
                              const ownerGranted =
                                tool.ownerGrantedTo?.includes(bot.id) ??
                                bot.mine === true;
                              const adminManagedOnly =
                                granted && !isAdmin && !ownerGranted;
                              const toolBusy =
                                bulkPending ||
                                botMasterBusy ||
                                pendingTools.has(toolKey(bot.id, tool.ref));

                              return (
                                <div
                                  className="flex items-center justify-between gap-3 py-2"
                                  key={tool.ref}
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-mono font-medium text-[12.5px] text-foreground">
                                        {tool.name}
                                      </span>
                                      {tool.effect === "write" ? (
                                        <StatusPill tone="warning">
                                          {tool.destructive
                                            ? "Destructive"
                                            : "Action"}
                                        </StatusPill>
                                      ) : null}
                                      {adminManagedOnly ? (
                                        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                          <IconShieldLock className="size-3" />
                                          Admin
                                        </span>
                                      ) : null}
                                    </div>
                                    {tool.description ? (
                                      <p className="mt-0.5 line-clamp-2 text-muted-foreground text-xs">
                                        {tool.description}
                                      </p>
                                    ) : null}
                                  </div>
                                  <Switch
                                    aria-label={`${tool.name} for ${bot.name}`}
                                    checked={granted}
                                    disabled={
                                      !canManageBot ||
                                      adminManagedOnly ||
                                      toolBusy
                                    }
                                    onCheckedChange={(checked) =>
                                      setGrant.mutate({
                                        agentId: bot.id,
                                        granted: checked,
                                        kind: "mcp",
                                        ref: tool.ref,
                                      })
                                    }
                                  />
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ) : null}
                  </div>
                </Fragment>
              );
            })}
          </PageRows>
        )}
      </PageSection>
    </>
  );
}
