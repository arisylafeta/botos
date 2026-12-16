import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment } from "react";
import { FieldError } from "@/components/connections/liquid-parts";
import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { setPluginGrantMutationOptions } from "@/lib/plugins/mutations";

/**
 * Which of your Agents carry this skill.
 *
 * WITHOUT THIS THE SKILL DOES NOTHING. A skill reaches a Bot's `/` menu only through a grant: the
 * menu is fed by the Bot's grants (listBotGrants), which return what that Bot HOLDS, and a row in
 * `plugin_grants` IS the grant — absence is the refusal. A skill nobody granted is written, listed,
 * and invisible everywhere it would actually be used.
 *
 * ONLY BOTS THIS PERSON OWNS. The server's rule is that somebody may put THEIR OWN skill on a Bot
 * THEY OWN, and neither half alone is enough — a skill one person wrote would otherwise change how a
 * shared Bot answers everybody. Offering the others here and having them refused on click would be
 * a worse answer than not offering them.
 */
export function SkillAgents({
  slug,
  grantedTo,
}: {
  slug: string;
  grantedTo: string[];
}) {
  const queryClient = useQueryClient();
  const { data: agents } = useQuery(agentListQueryOptions());
  const mine = (agents ?? []).filter((agent) => agent.mine);
  const held = new Set(grantedTo);

  const grant = useMutation(setPluginGrantMutationOptions(queryClient));

  /* `on` is the current state, so a click asks for its opposite. */
  const toggle = (agentId: string, on: boolean) =>
    grant.mutate({ agentId, granted: !on, kind: "skill", ref: slug });

  return (
    <div className="flex flex-col gap-2">
      <h2 className="font-medium text-sm">Bots</h2>
      {mine.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          You don't have a Bot of your own yet.
        </p>
      ) : (
        <>
          {/* A row and a switch per Bot: each saves the moment it is switched, as a switch does. */}
          <PageRows className="mt-0">
            {mine.map((agent, index) => {
              const on = held.has(agent.id);
              const id = `skill-bot-${agent.id}`;
              return (
                <Fragment key={agent.id}>
                  {index > 0 ? <Separator /> : null}
                  <Item size="sm">
                    <ItemContent className="min-w-0">
                      <ItemTitle
                        className="block w-full truncate"
                        id={id}
                        title={agent.name}
                      >
                        {agent.name}
                      </ItemTitle>
                    </ItemContent>
                    <ItemActions>
                      <Switch
                        aria-labelledby={id}
                        checked={on}
                        disabled={grant.isPending}
                        onCheckedChange={() => toggle(agent.id, on)}
                      />
                    </ItemActions>
                  </Item>
                </Fragment>
              );
            })}
          </PageRows>
          <p className="text-pretty text-muted-foreground text-xs max-sm:text-sm">
            Bots you switch on here offer <code>/{slug}</code> when you type{" "}
            <code>/</code>.
          </p>
        </>
      )}
      {grant.error ? <FieldError>{grant.error.message}</FieldError> : null}
    </div>
  );
}
