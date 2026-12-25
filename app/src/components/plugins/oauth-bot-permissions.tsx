import {
  IconChevronDown,
  IconRefresh,
  IconRobot,
  IconShieldLock,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useMemo, useState } from "react";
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
import { refreshPluginServerMutationOptions } from "@/lib/apps/mutations";
import { setPluginGrantMutationOptions } from "@/lib/plugins/mutations";
import type { PluginServer, PluginTool } from "@/lib/plugins/queries";
import { cn } from "@/lib/utils";

type ToolWithOwnerGrants = PluginTool & {
  ownerGrantedTo?: string[];
};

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

  const giveApp = useMutation({
    ...giveBotAppMutationOptions(queryClient),
    onError: (err) => setError(err.message),
    onMutate: () => setError(null),
  });
  const takeBackApp = useMutation({
    ...takeBackBotAppMutationOptions(queryClient),
    onError: (err) => setError(err.message),
    onMutate: () => setError(null),
  });
  const setGrant = useMutation({
    ...setPluginGrantMutationOptions(queryClient),
    onError: (err) => setError(err.message),
    onMutate: () => setError(null),
  });
  const refreshTools = useMutation({
    ...refreshPluginServerMutationOptions(queryClient),
    onError: (err) => setError(err.message),
    onMutate: () => setError(null),
  });

  const tools = useMemo(
    () => (server.tools ?? []) as ToolWithOwnerGrants[],
    [server.tools],
  );
  const bots = botsQuery.data ?? [];

  return (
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
            className={cn("size-3.5", refreshTools.isPending && "animate-spin")}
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

      {botsQuery.isPending ? (
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemDescription>Loading Bots…</ItemDescription>
            </ItemContent>
          </Item>
        </PageRows>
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
            const totalTools = tools.length;
            const allGranted = totalTools > 0 && grantedCount === totalTools;
            const anyGranted = grantedCount > 0;
            const canManageBot = isAdmin || bot.mine === true;
            const expanded = expandedBotId === bot.id;
            const botBusy =
              (giveApp.isPending && giveApp.variables?.agentId === bot.id) ||
              (takeBackApp.isPending &&
                takeBackApp.variables?.agentId === bot.id);

            const statusLabel =
              totalTools === 0
                ? "No tools loaded"
                : allGranted
                  ? `All ${totalTools} tools`
                  : anyGranted
                    ? `${grantedCount} of ${totalTools} tools`
                    : "Off";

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
                        size={32}
                      />
                    </ItemMedia>
                    <ItemContent>
                      <button
                        aria-expanded={expanded}
                        className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:underline"
                        onClick={() =>
                          setExpandedBotId(expanded ? null : bot.id)
                        }
                        type="button"
                      >
                        <ItemTitle className="truncate">{bot.name}</ItemTitle>
                        <IconChevronDown
                          aria-hidden="true"
                          className={cn(
                            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                            expanded && "rotate-180",
                          )}
                          stroke={2}
                        />
                      </button>
                      <ItemDescription>{statusLabel}</ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Switch
                        aria-label={`Allow ${bot.name} to use ${appTitle}`}
                        checked={anyGranted}
                        disabled={!canManageBot || botBusy}
                        onCheckedChange={(checked) => {
                          if (checked) {
                            giveApp.mutate({ agentId: bot.id, app: appKey });
                          } else {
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
                              setGrant.isPending &&
                              setGrant.variables?.agentId === bot.id &&
                              setGrant.variables?.ref === tool.ref;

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
                                      kind: "action",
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
  );
}
