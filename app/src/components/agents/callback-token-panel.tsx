import { IconCheck, IconCopy } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { BotCard, LIQUID_INSET } from "@/components/bots/liquid";
import { Button } from "@/components/ui/button";
import {
  issueCallbackTokenMutationOptions,
  revokeCallbackTokenMutationOptions,
} from "@/lib/agents/mutations";
import { cn } from "@/lib/utils";

/**
 * The credential this coworker presents when it calls a tool back.
 *
 * Only for a coworker that runs somewhere else. The Bot in the box has no endpoint and nothing to
 * authenticate as, and offering it a token would imply otherwise.
 *
 * Shown once, and said plainly. This deployment keeps a hash, so there is no screen that can show the
 * token again: an operator who loses it rotates, and rotating retires the old one, which is also how a
 * leak is handled.
 *
 * A coworker with no token can still hold a conversation. What it cannot do is reach anything outside
 * one, which is the right default for a URL somebody pasted.
 *
 * A Bot OpenBot runs itself, the harness picked in setup, is handed OpenBot's key on every run and
 * uses its tools with none of its own. The panel says so and offers nothing to generate: it used to
 * tell the personal starter it "can't use tools" while it searched the web and used the browser.
 */
export const KEY_FROM_OPENBOT =
  "Supabots runs this Bot, so it can use its tools without a key.";

export function CallbackTokenPanel({
  agentId,
  hasToken,
  fromOpenBot = false,
}: {
  agentId: string;
  hasToken: boolean;
  fromOpenBot?: boolean;
}) {
  const queryClient = useQueryClient();
  const issue = useMutation(issueCallbackTokenMutationOptions(queryClient));
  const revoke = useMutation(revokeCallbackTokenMutationOptions(queryClient));

  /** Held in state, not in a query cache: it must not survive a refetch or a navigation. */
  const [token, setToken] = useState<string | null>(null);
  const error = issue.error ?? revoke.error;

  const heading = <h3 className="font-medium text-sm">Key for tools</h3>;

  if (fromOpenBot) {
    return (
      <section className="mt-5 grid gap-1">
        {heading}
        <p className="text-pretty text-muted-foreground text-sm">
          {KEY_FROM_OPENBOT}
        </p>
      </section>
    );
  }

  return (
    <section className="mt-5 grid gap-1">
      {heading}

      <p className="max-w-[60ch] text-pretty text-muted-foreground text-sm">
        {hasToken
          ? "This Bot has a key, so it can use its tools. If you make a new key, the old one stops working right away."
          : "This Bot has no key yet. It can talk but can't use tools. Generate a key and add it to your agent's configuration."}
      </p>

      {token ? (
        <BotCard className="mt-2 grid gap-3 p-4 sm:p-4">
          <p className="font-medium text-sm">
            Copy this key now. You won't see it again.
          </p>
          {/*
           * Selectable and wrapped rather than a copy button alone: somebody pasting this into a
           * deployment config on another machine may not have a clipboard between the two.
           */}
          <div
            className={cn(
              LIQUID_INSET,
              "flex items-start gap-2 rounded-[8px] py-1.5 pr-1.5 pl-3",
            )}
          >
            <code className="min-w-0 flex-1 select-all break-all py-1.5 font-mono text-xs leading-5">
              {token}
            </code>
            <CopyKey value={token} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-muted-foreground text-xs">
              If you lose it, make a new one.
            </p>
            <Button
              className="rounded-full px-3"
              onClick={() => setToken(null)}
              size="sm"
              variant="secondary"
            >
              Done
            </Button>
          </div>
        </BotCard>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            aria-busy={issue.isPending}
            className="rounded-full px-3"
            disabled={issue.isPending}
            onClick={async () => setToken(await issue.mutateAsync(agentId))}
            size="sm"
            variant="secondary"
          >
            {issue.isPending
              ? "Generating…"
              : hasToken
                ? "Make a new key"
                : "Generate key"}
          </Button>
          {hasToken ? (
            <Button
              aria-busy={revoke.isPending}
              className="rounded-full px-3"
              disabled={revoke.isPending}
              onClick={() => revoke.mutate(agentId)}
              size="sm"
              variant="ghost"
            >
              {revoke.isPending ? "Revoking…" : "Revoke key"}
            </Button>
          ) : null}
        </div>
      )}

      {error ? (
        <p className="mt-1 text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Copies the key, and says so on the button for a moment. Beside the key, not in place of it: the
 * text stays selectable for somebody with no clipboard between two machines. A clipboard that
 * refuses leaves the button as it was, and the key is still there to select.
 */
function CopyKey({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      aria-label={copied ? "Key copied" : "Copy key"}
      className="shrink-0 rounded-[6px]"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(value)
          .then(() => setCopied(true))
          .catch(() => undefined);
      }}
      size="icon"
      type="button"
      variant="ghost"
    >
      {copied ? (
        <IconCheck aria-hidden className="size-4 text-success" stroke={1.75} />
      ) : (
        <IconCopy aria-hidden className="size-4" stroke={1.75} />
      )}
    </Button>
  );
}
