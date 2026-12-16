import {
  IconBolt,
  IconEye,
  IconPencil,
  IconPlugOff,
  IconTool,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  InlineNotice,
  StatusPill,
  surface,
} from "@/components/manage/liquid-parts";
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
import { grantRoster } from "@/lib/agents/grant-roster";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { ALWAYS_ON_APP } from "@/lib/connections/rows";
import { useManagePaths } from "@/lib/manage-paths";
import { setPluginGrantMutationOptions } from "@/lib/plugins/mutations";
import { pluginsPageQueryOptions } from "@/lib/plugins/queries";
import { cn } from "@/lib/utils";

/**
 * A tool's parameters as its schema lists them: name, type, whether it must be given. Null for a
 * tool that takes none, or whose schema is not an object of properties.
 */
function parametersOf(
  schema: Record<string, unknown> | undefined,
): { name: string; type: string; required: boolean }[] | null {
  const properties = schema?.properties;
  if (!properties || typeof properties !== "object") return null;
  const required = Array.isArray(schema?.required) ? schema.required : [];
  const list = Object.entries(properties as Record<string, unknown>).map(
    ([name, value]) => {
      const type = (value as { type?: unknown } | null)?.type;
      return {
        name,
        type: Array.isArray(type)
          ? type.join(" | ")
          : typeof type === "string"
            ? type
            : "any",
        required: required.includes(name),
      };
    },
  );
  return list.length > 0 ? list : null;
}

/**
 * One tool, and which Bots hold it.
 *
 * Its own screen because a grant is a per-Bot decision and there is no upper bound on Bots. The
 * connector page used to draw a chip for every Bot inside every tool row: at three Bots and eight
 * tools that is twenty-four controls stacked in a list, wrapping onto second and third lines, where
 * the thing being decided — does THIS Bot get THIS tool — was the least legible part of it. Here each
 * Bot is one row with one switch, which is the same decision with nothing competing for it.
 *
 * Its routes use `$key_`, which opts them out of nesting under the connector page, so that page stays
 * a page rather than becoming a layout with an outlet.
 */
export function PluginToolPage({
  pluginKey: key,
  toolName,
}: {
  pluginKey: string;
  toolName: string;
}) {
  // Routines is every Bot's, in every edition: there is no switch to take it from one.
  const alwaysOn = key === ALWAYS_ON_APP;
  const paths = useManagePaths();
  const queryClient = useQueryClient();
  const plugins = useQuery(pluginsPageQueryOptions());
  const { data: agents } = useQuery(agentListQueryOptions());
  /* The ones this person has hidden, so a grant one of them holds still has its switch here. */
  const { data: hiddenAgents } = useQuery(agentListQueryOptions(true));
  /*
   * Whether a call from this Bot could be authenticated at all.
   *
   * Its own issued credential, or the deployment's shared one. Separate from the grant: the switch
   * decides whether the tool is offered to the model, this decides whether the call it makes gets
   * past the front door. A Bot with the grant and neither credential produced "May call this tool"
   * beside a tool that refused every call, with no audit row, because the call never arrived.
   */
  const sharedCallback = plugins.data?.botsMayCallBack === true;
  const canCallBack = (bot: { id: string }) =>
    sharedCallback ||
    [...(agents ?? []), ...(hiddenAgents ?? [])].find(
      (one) => one.id === bot.id,
    )?.hasCallbackToken === true;
  const [error, setError] = useState<string | null>(null);

  const setGrant = useMutation({
    ...setPluginGrantMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown.message),
  });

  const server = plugins.data?.servers.find((row) => row.id === key);
  const tool = server?.tools.find((row) => row.name === toolName);

  const back = {
    label: server?.title ?? "App",
    linkProps: paths.plugin(key),
  };

  /* The page's shape and no sentence, so nothing is asserted while the fetch is open. */
  if (plugins.isPending) {
    return (
      <PageShell backButton={back} title={toolName}>
        <LoadingRows label="Loading this tool" rows={1} />
        <LoadingRows
          className="mt-12"
          label="Loading its Bots"
          media="avatar"
          rows={3}
        />
      </PageShell>
    );
  }

  /*
   * A plugin list that could not be read is said as that, not as a connector that is not enabled:
   * `isPending` goes false on a failed fetch too, and the sentence below is a claim about this
   * deployment that a request that never came back is no evidence for. The per-Bot grant screen
   * keeps the same guard.
   */
  if (!plugins.data) {
    return (
      <PageShell backButton={back} title={toolName}>
        <InlineNotice
          onRetry={() => void plugins.refetch()}
          retrying={plugins.isRefetching}
        >
          Couldn't load plugins. Reload the page.
        </InlineNotice>
      </PageShell>
    );
  }

  if (!tool) {
    return (
      <PageShell
        backButton={back}
        description="This connector has no tool with that name."
        title={toolName}
      >
        {/*
         * Says which of the two it is. A tool disappears from this list when the vendor stops
         * offering it, and that reads very differently from a mistyped address.
         */}
        <PageEmpty
          icon={server ? IconTool : IconPlugOff}
          title={server ? "Tool not found" : "This connector is off"}
        >
          {server
            ? "It may have been removed since the tool list was last refreshed."
            : "Turn it on to see its tools."}
        </PageEmpty>
      </PageShell>
    );
  }

  /*
   * Everybody on the roster, and anybody hidden from it who holds this tool: see `grantRoster`.
   * Named from the roster rows themselves, because the id-to-name lookup other admin screens use is
   * built from the visible roster alone.
   */
  const bots = grantRoster({
    roster: agents ?? [],
    hidden: hiddenAgents ?? [],
    holders: tool.grantedTo,
  }).map((agent) => ({
    id: agent.id,
    name: agent.name,
    hidden: agent.hidden,
    avatarSeed: agent.avatarSeed,
  }));

  const parameters = parametersOf(tool.inputSchema);

  return (
    <PageShell
      backButton={back}
      description={tool.description || "This tool has no description."}
      title={toolName}
    >
      {error ? (
        <InlineNotice className="break-words">{error}</InlineNotice>
      ) : null}

      <PageSection
        description={
          tool.effect === "write"
            ? "This tool changes something at the vendor. Boundaries about writes apply to it."
            : "This tool only reads. Boundaries about writes don't apply to it."
        }
        title="What it does"
      >
        <PageRows>
          {/*
           * Read-only, and the layout skill's third row kind is right here: there is one of it, it is
           * the fact the section exists to state, and nothing about it is switchable. The effect
           * comes from the vendor's own classification, not from the tool's name.
           */}
          <Item size="sm">
            <ItemMedia variant="icon">
              {tool.effect === "write" ? <IconPencil /> : <IconEye />}
            </ItemMedia>
            <ItemContent className="min-w-0">
              {/* The answer rides the label's line, so the sentence under it keeps the row's width on a phone. */}
              <div className="flex flex-row flex-wrap items-center gap-2">
                <ItemTitle>Effect</ItemTitle>
                <StatusPill
                  tone={tool.effect === "write" ? "warning" : "neutral"}
                >
                  {tool.effect === "write" ? "changes things" : "reads"}
                </StatusPill>
              </div>
              <ItemDescription className="line-clamp-none">
                Set by the connector, not the tool's name. Anything unknown
                counts as a write.
              </ItemDescription>
            </ItemContent>
          </Item>
        </PageRows>
        {/*
         * What a call to it carries, as the connector declares it: the name a boundary or a grant
         * is written against, then each parameter. Monospaced and selectable, because these are
         * copied into rules.
         */}
        <dl
          className={cn(
            surface.inset,
            "mt-3 flex flex-col gap-1.5 p-4 font-mono text-[0.8125rem] leading-relaxed",
          )}
        >
          <div className="flex flex-row flex-wrap gap-x-3">
            <dt className="text-muted-foreground">name</dt>
            <dd className="min-w-0 select-all break-all">{tool.ref}</dd>
          </div>
          {parameters === null ? (
            <div className="flex flex-row flex-wrap gap-x-3">
              <dt className="text-muted-foreground">takes</dt>
              <dd>nothing</dd>
            </div>
          ) : (
            parameters.map((parameter) => (
              <div
                className="flex flex-row flex-wrap gap-x-3"
                key={parameter.name}
              >
                <dt className="min-w-0 break-all">{parameter.name}</dt>
                <dd className="text-muted-foreground">
                  {parameter.type}
                  {parameter.required ? ", required" : ""}
                </dd>
              </div>
            ))
          )}
        </dl>
      </PageSection>

      <PageSection
        description="A Bot can call this tool only while its switch is on. Turning it off applies from the next call."
        title="Bots"
      >
        {bots.length === 0 ? (
          <PageEmpty icon={IconBolt} title="No Bots yet">
            Create one to give it this tool.
          </PageEmpty>
        ) : (
          <PageRows>
            {bots.map((bot, index) => {
              const held = tool.grantedTo.includes(bot.id);
              return (
                <div key={bot.id}>
                  <Item size="sm">
                    <ItemMedia>
                      <AbstractAvatar
                        name={bot.name}
                        seed={bot.avatarSeed}
                        size={28}
                      />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{bot.name}</ItemTitle>
                      <ItemDescription className="line-clamp-none">
                        {bot.hidden ? "Hidden from your roster. " : ""}
                        {held
                          ? canCallBack(bot)
                            ? `Can call this tool. Every call is still checked against boundaries and logged in ${paths.auditLabel}.`
                            : "Allowed, but this Bot has no callback token. Every call is refused. Issue one on its page, or set AGENT_TOOL_TOKEN."
                          : "Can't call this tool. The Bot never sees it."}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      {/*
                       * Binary and immediate, which is what a Switch is for: it takes effect when
                       * switched and there is no save. Disabled only while its own write is in
                       * flight, so switching one Bot does not freeze the rest of the list.
                       */}
                      {alwaysOn ? (
                        // Refused one Bot at a time by the server: Routines is every Bot's.
                        <StatusPill>Always on</StatusPill>
                      ) : (
                        <Switch
                          aria-label={`Let ${bot.name} call ${toolName}`}
                          checked={held}
                          disabled={
                            setGrant.isPending &&
                            setGrant.variables?.agentId === bot.id
                          }
                          onCheckedChange={(next) => {
                            setError(null);
                            setGrant.mutate({
                              agentId: bot.id,
                              granted: next,
                              kind: "mcp",
                              ref: tool.ref,
                            });
                          }}
                        />
                      )}
                    </ItemActions>
                  </Item>
                  {index !== bots.length - 1 && <Separator />}
                </div>
              );
            })}
          </PageRows>
        )}
      </PageSection>
    </PageShell>
  );
}
