import { IconBook2, IconChevronRight, IconPlus } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as React from "react";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { PrimaryButton } from "@/components/liquid";
import {
  InlineNotice,
  Monogram,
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
import { grantRoster } from "@/lib/agents/grant-roster";
import { grantSummary } from "@/lib/agents/grant-summary";
import { useBotListScope } from "@/lib/agents/list-scope";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useManagePaths } from "@/lib/manage-paths";
import { skillListQueryOptions } from "@/lib/skills/queries";

/**
 * The deployment's skills: named instructions a person invokes with `/` and a Bot follows.
 *
 * Its own screen rather than a tab on Plugins, because a skill is not a connector. It adds no
 * capability at all: it can only ask a Bot to use tools that Bot was already granted, and every one
 * of those calls is still decided, policy-checked and audited. That is why anybody may write one for
 * themselves on their own Skills page, while adding an MCP server stays an administrator's decision.
 *
 * A list of rows that each open the skill's own page (`skill-page.tsx`), as Plugins does for its
 * tools. Each row used to carry a chip for every Bot and a Remove button, so at a few Bots the
 * skill's own name lost the fight for attention. Writing one is its own page too
 * (`new-skill-page.tsx`).
 */
export function SkillsPage() {
  const paths = useManagePaths();
  const skillList = useQuery(skillListQueryOptions());
  // Under Admin, every Bot in the organization (lib/agents/list-scope.tsx).
  const scope = useBotListScope();
  const { data: agents } = useQuery(agentListQueryOptions(false, scope));
  const { data: hiddenAgents } = useQuery(agentListQueryOptions(true, scope));

  const skills = skillList.data ?? [];
  return (
    <PageShell
      action={
        /* The page's one primary action. An empty list points at it and does not draw a second. */
        <PrimaryButton size="sm" asChild>
          <Link {...paths.newSkill()}>
            <IconPlus aria-hidden="true" className="size-4" />
            New skill
          </Link>
        </PrimaryButton>
      }
      description="Write instructions a Bot follows when someone picks a skill from the / menu. A skill only uses what a Bot can already do, and you choose which Bots offer it."
      title="Skills"
    >
      {/* One section, so no title: the page title already names it. */}
      <PageSection>
        {/* A read that failed says so; `isPending` goes false on it too, and it is not "none". */}
        {skillList.isPending ? (
          <LoadingRows label="Loading skills" rows={4} />
        ) : !skillList.data ? (
          <InlineNotice
            className="mt-4"
            onRetry={() => void skillList.refetch()}
            retrying={skillList.isRefetching}
          >
            Couldn't load skills. Try again in a moment.
          </InlineNotice>
        ) : skills.length === 0 ? (
          <PageEmpty icon={IconBook2} title="No skills yet">
            Write one with New skill, then choose which Bots offer it.
          </PageEmpty>
        ) : (
          <PageRows>
            {skills.map((skill, index) => {
              /*
               * Counted over the same Bots the skill's page draws a switch for, so the number here
               * and the switches there always agree. See `grantRoster` for why hidden holders count.
               */
              const bots = grantRoster({
                roster: agents ?? [],
                hidden: hiddenAgents ?? [],
                holders: skill.grantedTo,
              });
              const held = bots.filter((bot) =>
                skill.grantedTo.includes(bot.id),
              ).length;
              return (
                <React.Fragment key={skill.slug}>
                  {/* A real link with no children: children passed to `render` replace the row's own. */}
                  <Item
                    render={<Link {...paths.skill(skill.slug)} />}
                    size="sm"
                  >
                    {/* The skill's initial on a tile: each row gets a mark of its own to scan by. */}
                    <ItemMedia>
                      <Monogram name={skill.title} />
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      <ItemTitle className="max-w-full">
                        <span className="truncate" title={skill.title}>
                          {skill.title}
                        </span>
                      </ItemTitle>
                      {/*
                       * The name and what it is for. Not the command: the `/` menu finds a skill by
                       * its name, so the command is the skill's key rather than something to read.
                       */}
                      {skill.summary ? (
                        <ItemDescription className={surface.phoneWrap}>
                          {skill.summary}
                        </ItemDescription>
                      ) : null}
                    </ItemContent>
                    {/*
                     * How many Bots offer it. Beside the text from a tablet up; on a phone the row's
                     * last line, under the text, so the pill never takes the name's width.
                     */}
                    <div className="flex shrink-0 flex-row items-center max-sm:order-last max-sm:-mt-1.5 max-sm:basis-full max-sm:pl-11">
                      <StatusPill tone={held > 0 ? "accent" : "neutral"}>
                        {grantSummary(held, bots.length)}
                      </StatusPill>
                    </div>
                    <ItemActions>
                      <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    </ItemActions>
                  </Item>
                  {index !== skills.length - 1 && <Separator />}
                </React.Fragment>
              );
            })}
          </PageRows>
        )}
      </PageSection>
    </PageShell>
  );
}
