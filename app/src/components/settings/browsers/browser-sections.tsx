import {
  RECORDER_COLLECTS,
  RECORDER_DISCLOSURE_TITLE,
  type RecorderCollectedKind,
  recorderDisclosureFor,
} from "@openbot/shared/recorder-disclosure";
import {
  IconChevronDown,
  IconDeviceFloppy,
  IconEyeOff,
  IconMessageChatbot,
  IconMicrophone,
  IconPointer,
  IconShieldLock,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { PageSection } from "@/components/layout/page-shell";
import { ConnectedBrowsers } from "@/components/settings/browsers/connected-browsers";
import { ThisBrowser } from "@/components/settings/browsers/this-browser";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { COMPUTER_SECTION } from "@/lib/settings/computer-sections";
import { cn } from "@/lib/utils";

/**
 * What the Recorder collects, first, so the person reads it before they connect a browser (the Recorder's own setup page
 * says the same, from the same sentences); then this browser's Recorder, then every browser connected as you, the row
 * of this browser's own copy marked.
 *
 * Where a recording goes is said for the edition: an organization's OpenBot in the team edition, the person's own
 * Learning space in the personal one, which has no organization.
 */
export function BrowserSections() {
  const [thisInstallId, setThisInstallId] = useState<string>();
  const edition = useQuery(deploymentCapabilitiesQueryOptions()).data?.edition;
  return (
    <>
      <PageSection
        id={COMPUTER_SECTION.browsers}
        title={RECORDER_DISCLOSURE_TITLE}
      >
        <RecorderDisclosure lead={recorderDisclosureFor(edition)} />
      </PageSection>
      <ThisBrowser onInstallId={setThisInstallId} />
      <ConnectedBrowsers thisInstallId={thisInstallId} />
    </>
  );
}

/** The same marks the Recorder's own setup page draws beside each kind (`RecorderCollectsRows`). */
const ICONS: Record<RecorderCollectedKind, typeof IconPointer> = {
  steps: IconPointer,
  saves: IconDeviceFloppy,
  assistants: IconMessageChatbot,
  narration: IconMicrophone,
  masking: IconShieldLock,
  sites: IconEyeOff,
};

/**
 * The disclosure as one card: the lead, then each thing a recording holds as a row that opens.
 *
 * It used to be the whole lead in grey above six rows with every sentence showing, which read as
 * legal text and was skipped. Now the lead's first sentences show with the rest one press away, and
 * the six titles alone say what is collected; each opens to its full sentence. Every word is still
 * on the page, in the same order, above Connect.
 *
 * Not the kit's accordion: its glass needs something to bend, and this card sits on the page's panel.
 */
function RecorderDisclosure({ lead }: { lead: string }) {
  const [whole, setWhole] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<RecorderCollectedKind>>(
    () => new Set(),
  );
  const leadId = useId();
  return (
    <div className="liquid-card mt-3 flex flex-col rounded-card p-1">
      <div className="px-3 pt-3 pb-2">
        <p
          className={cn(
            "text-pretty text-foreground text-sm leading-relaxed",
            !whole && "line-clamp-4 sm:line-clamp-2",
          )}
          id={leadId}
        >
          {lead}
        </p>
        <button
          aria-controls={leadId}
          aria-expanded={whole}
          className="liquid-focus -mx-1 mt-1 rounded-xs px-1 py-0.5 font-medium text-muted-foreground text-sm transition-colors duration-fast hover:text-foreground"
          onClick={() => setWhole((was) => !was)}
          type="button"
        >
          {whole ? "Show less" : "Read more"}
        </button>
      </div>
      <ul className="flex flex-col gap-0.5">
        {RECORDER_COLLECTS.map(({ kind, title, description }) => (
          <CollectedRow
            description={description}
            icon={ICONS[kind]}
            key={kind}
            onToggle={() =>
              setOpen((was) => {
                const next = new Set(was);
                if (!next.delete(kind)) next.add(kind);
                return next;
              })
            }
            open={open.has(kind)}
            title={title}
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * One thing a recording holds. The title is a button that opens its sentence under it; the height
 * moves through `grid-template-rows`, so nothing is measured and nothing below it jumps.
 */
function CollectedRow({
  description,
  icon: Icon,
  onToggle,
  open,
  title,
}: {
  description: string;
  icon: typeof IconPointer;
  onToggle: () => void;
  open: boolean;
  title: string;
}) {
  const id = useId();
  return (
    <li>
      <button
        aria-controls={`${id}-panel`}
        aria-expanded={open}
        className="liquid-focus flex min-h-12 w-full items-center gap-3 rounded-row px-3 py-2 text-left transition-colors duration-fast ease-out hover:bg-surface-hover active:bg-surface-pressed max-md:min-h-14"
        id={`${id}-title`}
        onClick={onToggle}
        type="button"
      >
        <span className="liquid-inset flex size-8 shrink-0 items-center justify-center rounded-sm text-muted-foreground">
          <Icon aria-hidden="true" className="size-4" stroke={1.75} />
        </span>
        <span className="min-w-0 flex-1 font-medium text-sm">{title}</span>
        <IconChevronDown
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform duration-base ease-out motion-reduce:transition-none",
            open && "rotate-180",
          )}
          stroke={1.75}
        />
      </button>
      {/* biome-ignore lint/a11y/useSemanticElements: a section would add a landmark per row */}
      <div
        aria-labelledby={`${id}-title`}
        className={cn(
          "grid transition-[grid-template-rows] duration-base ease-out motion-reduce:transition-none",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
        id={`${id}-panel`}
        role="region"
      >
        {/* Hidden from the keyboard and from a screen reader while shut, once it has closed. */}
        <div
          className={cn(
            "overflow-hidden transition-[visibility,opacity] duration-base ease-out motion-reduce:transition-none",
            open ? "visible opacity-100" : "invisible opacity-0",
          )}
        >
          <p className="max-w-[68ch] text-pretty pr-3 pb-3 pl-14 text-muted-foreground text-sm leading-relaxed">
            {description}
          </p>
        </div>
      </div>
    </li>
  );
}
