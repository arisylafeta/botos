import type {
  WhatIfLayer,
  WhatIfLayerId,
  WhatIfOutcome,
  WhatIfResult,
  WhatIfVerdict,
} from "@openbot/shared/what-if";
import {
  IconBan,
  IconChecks,
  IconCircleCheck,
  IconHandStop,
  IconInfoCircle,
  IconLifebuoy,
  IconLockAccess,
  IconMessageQuestion,
  IconPlug,
  IconPuzzle,
  IconShieldCheck,
  IconWorld,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { StatusPill, surface } from "@/components/manage/liquid-parts";
import { cn } from "@/lib/utils";

/**
 * What each of OpenBot's controls says about one action, in the order it asks them.
 *
 * One inset card per control, stacked inside one card, so it reads down a narrow column: the control,
 * what it says and why, and its verdict as a pill. The control that settles the action is tinted; the
 * ones a real action would never reach are faded and say so. Each links to the Admin page its setting
 * lives on.
 */

/** The same icons the Admin sidebar gives the pages these controls are set on. */
const ICONS: Record<
  WhatIfLayerId,
  React.ComponentType<{ className?: string }>
> = {
  grant: IconPuzzle,
  app_allowlist: IconPlug,
  capabilities: IconLockAccess,
  network: IconWorld,
  boundaries: IconShieldCheck,
  safety: IconLifebuoy,
  approvals: IconChecks,
};

/** What the row's detail line is about, by control. */
const BASIS_WORDS: Record<WhatIfLayerId, string> = {
  grant: "Not given",
  app_allowlist: "Setting",
  capabilities: "Permission",
  network: "Allowlist",
  boundaries: "Rule",
  safety: "Why",
  approvals: "Rule",
};

/** The page each control's setting is on, mapped to canonical routes. */
const PAGE_LINKS: Record<
  NonNullable<WhatIfLayer["page"]>,
  { label: string; to: string }
> = {
  "/admin/plugins": { label: "Open Connections", to: "/connections" },
  "/admin/permissions": {
    label: "Open Permissions",
    to: "/settings/permissions",
  },
  "/admin/computers": { label: "Open Computer", to: "/settings/computer" },
  "/admin/boundaries": {
    label: "Open Boundaries",
    to: "/settings/boundaries",
  },
  "/admin/approvals": { label: "Open Approvals", to: "/settings/approvals" },
};

type PillTone = React.ComponentProps<typeof StatusPill>["tone"];

const VERDICTS: Record<WhatIfVerdict, { label: string; tone: PillTone }> = {
  allows: { label: "Allows", tone: "success" },
  refuses: { label: "Refuses", tone: "danger" },
  asks: { label: "Asks first", tone: "warning" },
  hands_off: { label: "Hands off", tone: "warning" },
  trial: { label: "Would refuse", tone: "warning" },
};

/** The tint on the card that settles the action, as Activity tints the rows worth stopping at. */
const DECIDES_ROW: Record<WhatIfVerdict, string> = {
  allows: "",
  refuses: "bg-destructive/[0.07]",
  asks: "bg-warning/10",
  hands_off: "bg-warning/10",
  trial: "",
};

/** `tone` fills the headline's round mark; `pill` is the same outcome as a pill's tone. */
export const OUTCOMES: Record<
  WhatIfOutcome,
  {
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    tone: string;
    pill: PillTone;
  }
> = {
  allowed: {
    label: "Allowed",
    icon: IconCircleCheck,
    tone: "bg-success/10 text-success",
    pill: "success",
  },
  refused: {
    label: "Refused",
    icon: IconBan,
    tone: "bg-destructive/10 text-destructive",
    pill: "danger",
  },
  asks: {
    label: "Asks first",
    icon: IconMessageQuestion,
    tone: "bg-warning/15 text-warning",
    pill: "warning",
  },
  hands_off: {
    label: "Person does it",
    icon: IconHandStop,
    tone: "bg-warning/15 text-warning",
    pill: "warning",
  },
};

const LINK =
  "liquid-focus rounded-xs font-medium text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground";

export function VerdictPill({ verdict }: { verdict: WhatIfVerdict }) {
  const { label, tone } = VERDICTS[verdict];
  return (
    <StatusPill data-verdict={verdict} tone={tone}>
      {label}
    </StatusPill>
  );
}

function LayerRow({ layer }: { layer: WhatIfLayer }) {
  const Icon = ICONS[layer.id];
  const hasFooter = layer.basis || layer.rule || layer.caveat || layer.page;
  return (
    <li
      className={cn(
        surface.inset,
        "flex flex-col gap-2 p-3",
        layer.decides && DECIDES_ROW[layer.verdict],
        layer.unreached && "opacity-60",
      )}
      data-decides={layer.decides ? "true" : undefined}
      data-layer={layer.id}
      data-unreached={layer.unreached ? "true" : undefined}
    >
      <div className="flex flex-row items-start gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-foreground/[0.05] text-foreground/80">
          <Icon className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="font-medium text-sm leading-snug">
            {layer.title}
            {layer.decides ? (
              <span className="ms-2 whitespace-nowrap font-semibold text-foreground text-xs">
                Decides
              </span>
            ) : layer.unreached ? (
              <span className="ms-2 whitespace-nowrap font-normal text-muted-foreground text-xs">
                Not reached
              </span>
            ) : null}
          </p>
          <p className="text-pretty text-muted-foreground text-sm leading-snug [overflow-wrap:anywhere]">
            {layer.summary}
          </p>
        </div>
        <span className="flex h-8 shrink-0 items-center">
          <VerdictPill verdict={layer.verdict} />
        </span>
      </div>
      {hasFooter ? (
        <div className="flex flex-col items-start gap-1 pl-11 text-muted-foreground text-xs leading-relaxed">
          {layer.basis ? (
            <span className="[overflow-wrap:anywhere]">
              <span className="font-medium text-foreground/80">
                {BASIS_WORDS[layer.id]}:
              </span>{" "}
              {layer.basis}
            </span>
          ) : null}
          {layer.rule && layer.rule !== layer.basis ? (
            <code
              className="line-clamp-2 font-mono [overflow-wrap:anywhere]"
              title={layer.rule}
            >
              {layer.rule}
            </code>
          ) : null}
          {layer.caveat ? (
            <span className="flex gap-1">
              <IconInfoCircle className="mt-0.5 size-3.5 shrink-0" />
              <span>{layer.caveat}</span>
            </span>
          ) : null}
          {layer.page ? (
            <Link className={LINK} to={PAGE_LINKS[layer.page].to}>
              {PAGE_LINKS[layer.page].label}
            </Link>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/**
 * The answer: what happens, in one line, then each control's inset card, all in one card. `inDialog`
 * leaves the outer card off, because there the dialog is the surface the inset cards sit in.
 */
export function WhatIfResultView({
  result,
  inDialog = false,
}: {
  result: WhatIfResult;
  inDialog?: boolean;
}) {
  const outcome = OUTCOMES[result.outcome];
  const decider = result.layers.find((layer) => layer.decides);
  return (
    <div
      className={cn(
        "flex flex-col gap-3",
        inDialog ? null : [surface.card, surface.fadeIn, "mt-3 p-3"],
      )}
      data-what-if-result={result.outcome}
    >
      <div
        className={cn(
          "flex flex-row items-center gap-3",
          inDialog ? null : "px-1 pt-1",
        )}
        data-what-if-headline
      >
        <span
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-full",
            outcome.tone,
          )}
        >
          <outcome.icon className="size-5" />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="font-semibold text-base leading-tight tracking-[-0.01em]">
            {outcome.label}
          </p>
          <p className="text-pretty text-muted-foreground text-sm leading-snug">
            {decider
              ? `${decider.title} decide${decider.title.endsWith("s") ? "" : "s"}. ${decider.summary}`
              : result.headline.replace(/^[^.]*\.\s*/, "")}
          </p>
        </div>
      </div>
      <ol className="flex flex-col gap-1.5">
        {result.layers.map((layer) => (
          <LayerRow key={layer.id} layer={layer} />
        ))}
      </ol>
      {result.notApplicable.length > 0 || result.notChecked.length > 0 ? (
        <div
          className={cn(
            "flex flex-col gap-1.5 text-muted-foreground text-xs leading-relaxed",
            inDialog ? null : "px-1 pb-1",
          )}
        >
          {result.notApplicable.length > 0 ? (
            <p>
              Doesn't apply to this kind of action:{" "}
              {result.notApplicable.join(", ")}.
            </p>
          ) : null}
          {result.notChecked.length > 0 ? (
            <div>
              <p>Not checked here, because only a real action shows it:</p>
              <ul className="mt-1 list-disc ps-4">
                {result.notChecked.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
