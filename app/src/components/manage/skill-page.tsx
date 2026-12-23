import {
  IconBolt,
  IconChevronRight,
  IconFileOff,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Loading, ShimmerBar, useConfirm } from "@/components/liquid";
import { InlineNotice } from "@/components/manage/liquid-parts";
import { SkillPageForm } from "@/components/manage/skill-page-form";
import { SkillTeamGrantsRow } from "@/components/team-grants/team-grants-row";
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
import { toast } from "@/components/ui/toast";
import { grantRoster } from "@/lib/agents/grant-roster";
import { useBotListScope } from "@/lib/agents/list-scope";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useManagePaths } from "@/lib/manage-paths";
import { setPluginGrantMutationOptions } from "@/lib/plugins/mutations";
import {
  removeSkillMutationOptions,
  saveSkillMutationOptions,
} from "@/lib/skills/mutations";
import { skillListQueryOptions } from "@/lib/skills/queries";

/**
 * One of the deployment's skills: which Bots offer it, what it says, and removing it.
 *
 * Bots first, because a skill no Bot offers does nothing, and that is the decision made most often
 * here. Each Bot is one row with one switch, as on a tool's page (`plugin-tool-page.tsx`), where the
 * list used to draw a chip per Bot inside every skill's row.
 *
 * Editing saves the same way creating does: `replaceSkill` writes under the slug and leaves the
 * owner alone, so the command is fixed here (`slugLocked`).
 */
export function SkillPage({ slug }: { slug: string }) {
  const paths = useManagePaths();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const skillList = useQuery(skillListQueryOptions());
  // Under Admin, every Bot in the organization (lib/agents/list-scope.tsx).
  const scope = useBotListScope();
  const { data: agents } = useQuery(agentListQueryOptions(false, scope));
  /* The ones this person has hidden, so a grant one of them holds still has its switch here. */
  const { data: hiddenAgents } = useQuery(agentListQueryOptions(true, scope));
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();

  const setGrant = useMutation({
    ...setPluginGrantMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown.message),
  });
  const saveSkill = useMutation(saveSkillMutationOptions(queryClient));
  const removeSkill = useMutation(removeSkillMutationOptions(queryClient));

  const back = { label: "Skills", linkProps: paths.skills() };
  const skill = skillList.data?.find((candidate) => candidate.slug === slug);

  /* The page's shape in bars, so no sentence asserts anything while the fetch is open. */
  if (skillList.isPending) {
    return (
      <PageShell backButton={back} title="Skill">
        <PageSection className="mt-0" title="Bots">
          <LoadingRows label="Loading this skill" media="avatar" />
        </PageSection>
        <PageSection title="Details">
          <Loading className="mt-4" label="Loading the skill's instructions">
            <ShimmerBar h={320} radius={14} />
          </Loading>
        </PageSection>
      </PageShell>
    );
  }

  /* A list that could not be read is not a missing skill: `isPending` goes false on a failure too. */
  if (!skillList.data) {
    return (
      <PageShell backButton={back} title="Skill">
        <InlineNotice
          onRetry={() => void skillList.refetch()}
          retrying={skillList.isRefetching}
        >
          Couldn't load this skill. Try again in a moment.
        </InlineNotice>
      </PageShell>
    );
  }

  if (!skill) {
    return (
      <PageShell backButton={back} title="Skill">
        <PageEmpty icon={IconFileOff} title="Skill not found">
          It may have been deleted. Go back to Skills to see the ones there are.
        </PageEmpty>
      </PageShell>
    );
  }

  const bots = grantRoster({
    roster: agents ?? [],
    hidden: hiddenAgents ?? [],
    holders: skill.grantedTo,
  });

  const askRemove = async () => {
    const agreed = await confirm({
      title: `Delete ${skill.title}?`,
      description:
        "People can't run it any more, and no Bot offers it. You can't undo this.",
      confirmLabel: "Delete skill",
      tone: "destructive",
    });
    if (!agreed) return;
    removeSkill.mutate(skill.slug, {
      onSuccess: () => navigate(paths.skills()),
    });
  };

  return (
    <PageShell
      backButton={back}
      {...(skill.summary ? { description: skill.summary } : {})}
      title={skill.title}
    >
      <PageSection
        className="mt-0"
        description={
          <>
            Bots with their switch on offer {skill.title} when someone types{" "}
            <code>/</code>. It takes effect at once.
          </>
        }
        title="Bots"
      >
        {/* Beside the switches it is about, not above the page. */}
        {error ? <InlineNotice className="mt-4">{error}</InlineNotice> : null}
        {bots.length === 0 ? (
          <PageEmpty icon={IconBolt} title="No Bots yet">
            Create a Bot to offer this skill.
          </PageEmpty>
        ) : (
          <PageRows>
            {bots.map((bot, index) => {
              const held = skill.grantedTo.includes(bot.id);
              return (
                <div key={bot.id}>
                  <Item size="sm">
                    <ItemMedia>
                      <AbstractAvatar
                        botId={bot.id}
                        name={bot.name}
                        seed={bot.avatarSeed}
                        size={28}
                      />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{bot.name}</ItemTitle>
                      <ItemDescription>
                        {bot.hidden ? "Hidden from your roster. " : ""}
                        {held
                          ? "Offers this skill."
                          : "Doesn't offer this skill."}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      {/*
                       * Binary and immediate: it takes effect when switched and there is no save.
                       * Disabled only while its own write is in flight, so switching one Bot does
                       * not freeze the rest of the list.
                       */}
                      <Switch
                        aria-label={`${bot.name} offers ${skill.title}`}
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
                            kind: "skill",
                            ref: skill.slug,
                          });
                        }}
                      />
                    </ItemActions>
                  </Item>
                  {index !== bots.length - 1 && <Separator />}
                </div>
              );
            })}
          </PageRows>
        )}
      </PageSection>

      {/* No Cancel: the Bots above save on their own, and Back is the way out. Save arrives with the first change. */}
      <PageSection
        description="What the skill is called and what a Bot is told when someone uses it."
        title="Details"
      >
        <div className="mt-4">
          <SkillPageForm
            defaultValues={{
              slug: skill.slug,
              title: skill.title,
              summary: skill.summary ?? "",
              instructions: skill.instructions,
              // A skill written before this field existed opens with nothing ticked.
              tools: skill.tools ?? [],
            }}
            error={saveSkill.error}
            // Remounted after a save, so the form starts again from what the server now holds.
            key={`${skill.title}\u0000${skill.summary}\u0000${skill.instructions}`}
            onSubmit={async (values) => {
              await saveSkill.mutateAsync({ ...values, global: true });
              toast.add({ title: "Skill saved", type: "success" });
            }}
            bar="dirty"
            slugLocked
            submitLabel="Save changes"
          />
        </div>
      </PageSection>

      {/* A row that opens the confirmation, as deleting a Bot is on its own page. */}
      <PageSection title="Manage">
        <PageRows>
          {/* Teams are the team edition's: with one person there is nobody to grant a skill to. */}
          {paths.edition === "team" ? (
            <SkillTeamGrantsRow
              separator="after"
              skillId={skill.slug}
              title={skill.title}
            />
          ) : null}
          <Item
            render={
              <button
                aria-busy={removeSkill.isPending || undefined}
                disabled={removeSkill.isPending}
                onClick={() => void askRemove()}
                type="button"
              />
            }
            size="sm"
          >
            <ItemMedia className="text-destructive" variant="icon">
              <IconTrash />
            </ItemMedia>
            <ItemContent>
              <ItemTitle className="text-destructive">
                {removeSkill.isPending ? "Deleting…" : "Delete"}
              </ItemTitle>
              <ItemDescription>
                People can't run it any more, and no Bot offers it. You can't
                undo this.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
        </PageRows>
        {removeSkill.error ? (
          <InlineNotice className="mt-3">
            {removeSkill.error.message}
          </InlineNotice>
        ) : null}
      </PageSection>

      {confirmDialog}
    </PageShell>
  );
}
