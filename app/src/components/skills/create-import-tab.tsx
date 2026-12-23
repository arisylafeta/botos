import { IconBrandGithub } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { SURFACE_CARD_CLASSES } from "@/components/layout/page-parts";
import { InlineNotice, PrimaryButton } from "@/components/liquid";
import { SkillFields } from "@/components/skills/skill-fields";
import { Input } from "@/components/ui/input";
import { emptySkillForm } from "@/lib/skills/form";
import { fetchGitHubSkillMutationOptions } from "@/lib/skills/marketplace";
import { saveSkillMutationOptions } from "@/lib/skills/mutations";
import { cn } from "@/lib/utils";
import type { PreviewTarget } from "./skill-preview-dialog";

export function CreateImportTab({
  onOpenPreview,
  onCreated,
}: {
  onOpenPreview: (target: PreviewTarget) => void;
  onCreated: (title: string) => void;
}) {
  const queryClient = useQueryClient();
  const [githubUrl, setGithubUrl] = useState("");
  const [githubError, setGithubError] = useState<string | null>(null);
  const githubFetchSeqRef = useRef(0);

  const fetchGitHub = useMutation({
    ...fetchGitHubSkillMutationOptions(),
  });

  const createSkill = useMutation(saveSkillMutationOptions(queryClient));

  return (
    <div
      className="flex max-w-2xl flex-col gap-5"
      data-slot="create-import-skills-tab"
    >
      {/* Import from GitHub */}
      <section
        className={cn(SURFACE_CARD_CLASSES.default, "flex flex-col gap-3 p-4")}
      >
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <IconBrandGithub
              aria-hidden="true"
              className="size-4 shrink-0 text-foreground"
              stroke={1.75}
            />
            <h2 className="font-semibold text-[13px] text-foreground tracking-[-0.006em]">
              Import from GitHub
            </h2>
          </div>
          <p className="text-pretty text-[12px] text-muted-foreground leading-[17px]">
            External GitHub skills are not maintained by Supabots. Every
            SKILL.md is scanned before you can install it.
          </p>
        </div>

        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-center"
          id="github-skill-import-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!githubUrl.trim()) return;
            setGithubError(null);
            const seq = ++githubFetchSeqRef.current;
            fetchGitHub.mutate(githubUrl.trim(), {
              onError: (error: Error) => {
                if (githubFetchSeqRef.current !== seq) return;
                setGithubError(error.message);
              },
              onSuccess: (data) => {
                if (githubFetchSeqRef.current !== seq) return;
                setGithubError(null);
                setGithubUrl("");
                onOpenPreview({
                  kind: "skill",
                  source: "github",
                  slug: data.slug,
                  title: data.title,
                  summary: data.summary,
                  instructions: data.instructions,
                  githubUrl: data.githubUrl,
                  scan: data.scan,
                });
              },
            });
          }}
        >
          <Input
            aria-label="GitHub SKILL.md URL"
            className="h-9 sm:flex-1"
            onChange={(event) => setGithubUrl(event.target.value)}
            placeholder="https://github.com/owner/repo/blob/main/SKILL.md"
            type="url"
            value={githubUrl}
          />
          <PrimaryButton
            className="shrink-0 max-sm:w-full"
            disabled={!githubUrl.trim() || fetchGitHub.isPending}
            size="sm"
            type="submit"
          >
            {fetchGitHub.isPending ? "Scanning…" : "Fetch & preview"}
          </PrimaryButton>
        </form>

        {githubError ? <InlineNotice>{githubError}</InlineNotice> : null}
      </section>

      {/* Write a skill */}
      <section
        className={cn(SURFACE_CARD_CLASSES.default, "flex flex-col gap-4 p-4")}
      >
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold text-[13px] text-foreground tracking-[-0.006em]">
            Write a skill
          </h2>
          <p className="text-pretty text-[12px] text-muted-foreground leading-[17px]">
            An instruction you start with <code>/</code>. Only you see it, and
            it works on Bots you own.
          </p>
        </div>

        <SkillFields
          defaultValues={emptySkillForm}
          error={createSkill.error}
          onSubmit={async (values) => {
            await createSkill.mutateAsync(values);
            onCreated(values.title);
          }}
          submitLabel="Save skill"
        />
      </section>
    </div>
  );
}
