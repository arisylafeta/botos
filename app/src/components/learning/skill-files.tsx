import { IconChevronRight } from "@tabler/icons-react";
import { Streamdown } from "streamdown";
import { surface } from "@/components/manage/liquid-parts";
import { readableSkillBody } from "@/lib/learning/display";
import { markdownComponents } from "@/lib/markdown";

/**
 * A learned skill's files: SKILL.md rendered as the skill's own content, with no file name over it, and any other file
 * in a collapsible row. A null text is a binary file. What is rendered is the readable body (`readableSkillBody`); the
 * text a Bot loads is not changed.
 */
export function SkillFiles({
  files,
}: {
  files: { path: string; text: string | null }[];
}) {
  const skill = files.find((file) => file.path === "SKILL.md");
  // A SKILL.md that is binary has no text to render, so it is listed like any other binary file.
  const others = files.filter(
    (file) => file.path !== "SKILL.md" || file.text === null,
  );
  return (
    <>
      {skill?.text != null && (
        <Streamdown
          className="min-w-0 text-sm [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-sm [&_li]:my-0 [&_ol]:my-1 [&_p]:my-1 [&_ul]:my-1 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
          components={markdownComponents}
          mode="static"
        >
          {readableSkillBody(skill.text)}
        </Streamdown>
      )}
      {others.length > 0 && (
        <section className="grid gap-1.5">
          <h3 className="font-medium text-sm">Other files</h3>
          {others.map((file) =>
            file.text === null ? (
              <div
                className={`${surface.inset} break-all p-3 pl-9 font-mono text-[0.8125rem]`}
                key={file.path}
              >
                {file.path}
              </div>
            ) : (
              <details
                className={`${surface.inset} group/file text-sm`}
                key={file.path}
              >
                {/* The row is the control: our chevron in place of the browser's triangle. */}
                <summary
                  className={`${surface.focus} flex cursor-pointer list-none flex-row items-center gap-2 rounded-[var(--radius-lg)] p-3 font-medium transition-colors duration-fast ease-out active:bg-surface-pressed motion-reduce:transition-none [&::-webkit-details-marker]:hidden [@media(hover:hover)]:hover:bg-surface-hover`}
                >
                  <IconChevronRight
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground transition-transform duration-fast ease-out group-open/file:rotate-90 motion-reduce:transition-none"
                  />
                  <span className="min-w-0 break-all font-mono text-[0.8125rem]">
                    {file.path}
                  </span>
                </summary>
                <pre className="whitespace-pre-wrap break-words px-3 pb-3 pl-9 font-mono text-xs leading-relaxed">
                  {file.text}
                </pre>
              </details>
            ),
          )}
        </section>
      )}
    </>
  );
}
