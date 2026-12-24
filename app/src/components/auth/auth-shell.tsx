import type * as React from "react";
import AgentOrb from "@/components/agents/orb/agent-orb";
import { cn } from "@/lib/utils";

/**
 * The frame for a screen that stands alone, with no sidebar around it: Sign in, the return from an
 * app's sign-in in OpenBot Desktop, and the private sign-in form a Bot asks for.
 *
 * The window's ambient backdrop, and one frosted pane in the middle of it that holds everything:
 * the orb, the heading, a sentence, then the screen's own controls. It is the only pane on the
 * screen, so the glass controls inside it have something to bend and nothing competes with them.
 * System states with no shell around them draw the same thing (`states/state-page.tsx`).
 *
 * `size` is the pane's width: `sm` for a few buttons, `md` for a short form.
 */
export function AuthShell({
  children,
  className,
  description,
  footer,
  orb = true,
  size = "sm",
  title,
}: {
  children?: React.ReactNode;
  className?: string;
  description?: React.ReactNode;
  /** A quiet line under the pane. */
  footer?: React.ReactNode;
  /** The orb above the heading. Off for a screen that is about another site, not OpenBot. */
  orb?: boolean;
  size?: "sm" | "md";
  title: React.ReactNode;
}) {
  return (
    <main
      className="glass-backdrop flex min-h-(--screen-h) w-full flex-col items-center justify-center gap-4 p-4 text-foreground"
      data-slot="auth-shell"
    >
      <div
        className={cn(
          "glass-pane liquid-enter flex w-full flex-col rounded-float border px-6 py-8 sm:px-8 sm:py-10",
          size === "sm" ? "max-w-[25rem]" : "max-w-[30rem]",
          className,
        )}
      >
        <header className="flex flex-col items-center text-center">
          {orb ? (
            <div className="mb-6 flex items-center justify-center">
              <AgentOrb size="56px" />
            </div>
          ) : null}
          <h1 className="text-balance font-semibold text-2xl leading-tight tracking-[-0.018em] max-sm:text-xl">
            {title}
          </h1>
          {description ? (
            <p className="mt-2 max-w-[42ch] text-pretty text-muted-foreground text-sm leading-relaxed">
              {description}
            </p>
          ) : null}
        </header>
        {children ? <div className="mt-8">{children}</div> : null}
      </div>
      {footer ? (
        <p className="max-w-[25rem] text-center text-muted-foreground text-xs">
          {footer}
        </p>
      ) : null}
    </main>
  );
}
