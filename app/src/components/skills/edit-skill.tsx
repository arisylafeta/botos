import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  DelayedShimmer,
  InlineNotice,
} from "@/components/connections/liquid-parts";
import { ShimmerBar } from "@/components/liquid";
import { SkillAgents } from "@/components/skills/skill-agents";
import { SkillFields } from "@/components/skills/skill-fields";
import { saveSkillMutationOptions } from "@/lib/plugins/mutations";
import { pluginsPageQueryOptions } from "@/lib/plugins/queries";

/** The panel's column: the same measure and padding as `NewSkill`. */
const PANEL =
  "liquid-fade-in mx-auto flex w-full max-w-xl flex-col gap-6 p-4 md:p-6";

/**
 * Editing a skill, in the same panel that writes one.
 *
 * THERE IS NO EDIT ENDPOINT, AND NONE IS NEEDED. `POST /api/plugins/skills` upserts on the slug:
 * `installSkill` does `onConflictDoUpdate` and deliberately leaves `owner_user_id` alone, so a
 * re-save changes the words and never quietly changes whose skill it is. The route has already
 * refused anyone editing a skill that is not theirs before it gets that far.
 */
export function EditSkill({ slug }: { slug: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data, isPending, isFetching, refetch } = useQuery(
    pluginsPageQueryOptions(),
  );

  /*
   * Read from the list already on screen rather than fetched again. It is the same request the page
   * behind this panel just made, so react-query serves it from cache and the form is filled on the
   * first frame instead of flashing empty fields at somebody who came here to change one word.
   */
  const skill = data?.skills.find((candidate) => candidate.slug === slug);

  const saveSkill = useMutation(saveSkillMutationOptions(queryClient));

  /* The form's shape while it loads. "Missing" and "not yet arrived" must not read the same. */
  if (isPending) {
    return (
      <DelayedShimmer className={PANEL} label="Loading this skill">
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-2">
            <ShimmerBar className="h-6 w-32" />
            <ShimmerBar className="h-4 w-4/5" />
          </div>
          {[0, 1, 2].map((row) => (
            <div className="flex flex-col gap-2" key={row}>
              <ShimmerBar className="h-4 w-20" />
              <ShimmerBar className="h-9 w-full rounded-row" />
            </div>
          ))}
          <ShimmerBar className="h-40 w-full rounded-row" />
        </div>
      </DelayedShimmer>
    );
  }

  /*
   * No list is not a missing skill. `isPending` goes false on a failed read too, and the sentence
   * below tells somebody their skill is gone, or was never theirs, on no evidence at all.
   */
  if (!data) {
    return (
      <div className={PANEL}>
        <InlineNotice onRetry={() => void refetch()} retrying={isFetching}>
          Couldn't load this skill. Reload the page.
        </InlineNotice>
      </div>
    );
  }

  if (!skill) {
    return (
      <div className={PANEL}>
        {/*
         * Said plainly rather than shown as an empty form. A skill can be missing because it was
         * deleted in another tab, or because the link names one that is somebody else's — and an
         * empty form here would invite them to write it back into existence under a slug they may
         * not own.
         */}
        <InlineNotice tone="info">
          This skill was deleted, or it isn't yours to edit.
        </InlineNotice>
      </div>
    );
  }

  return (
    <div className={PANEL}>
      <header className="flex flex-col gap-1.5">
        <h1 className="font-semibold text-xl leading-tight tracking-[-0.018em]">
          Edit skill
        </h1>
        <p className="text-pretty text-muted-foreground text-sm leading-relaxed">
          Changes apply the next time someone uses {skill.title}. Bots that have
          it keep it.
        </p>
      </header>

      <SkillFields
        defaultValues={{
          slug: skill.slug,
          title: skill.title,
          summary: skill.summary ?? "",
          instructions: skill.instructions,
          // Defaulted, so a skill written before this field existed opens with nothing ticked rather
          // than with an undefined the form would refuse to submit.
          tools: skill.tools ?? [],
        }}
        error={saveSkill.error}
        /*
         * Passed down rather than rendered after the form, so it lands above Save changes. Granting
         * still saves on its own the instant a button is pressed — `SkillFields` keeps it out of the
         * form's state and only decides where it sits.
         */
        footer={<SkillAgents grantedTo={skill.grantedTo} slug={skill.slug} />}
        onSubmit={async (values) => {
          await saveSkill.mutateAsync(values);
          await navigate({ search: {}, to: "/skills" });
        }}
        slugLocked
        submitLabel="Save changes"
      />
    </div>
  );
}
