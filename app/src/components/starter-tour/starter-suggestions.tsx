import { isStarterTourAgent } from "@openbot/shared/starter-tour";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ShimmerBar } from "@/components/liquid";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import {
  INTERACTIVE_STARTER,
  STARTER_SUGGESTIONS,
  showStarterTour,
} from "./suggestions";

type Props = {
  /** The Bot the composer is for. The tour is for the Bots OpenBot starts with. */
  bot: { packageBotId?: string | null } | undefined;
  channelId?: string;
  disabled?: boolean;
  /**
   * Hold the row's room while whether it shows is still being read, where dropping it in would push
   * something the person is about to use (Home's centred composer).
   */
  holdRoom?: boolean;
  /** `bot` is undefined only because the roster is still loading. Read with `holdRoom`. */
  botPending?: boolean;
  onSelect: (message: string) => unknown | Promise<unknown>;
};

/** Independent of the Bot's name, harness attribution and conversation introduction. */
export function StarterSuggestions(props: Props) {
  if (props.holdRoom && props.bot === undefined && props.botPending)
    return <StarterSuggestionsPlaceholder />;
  if (!isStarterTourAgent(props.bot?.packageBotId)) return null;
  return <EligibleStarterSuggestions {...props} />;
}

/** Roughly each starter chip's width at `text-sm px-3`, so the held row wraps as the real one does. */
const PLACEHOLDER_CHIP_WIDTHS = [148, 162, 128, 150] as const;

/**
 * THE ROW'S ROOM WHILE WHETHER IT SHOWS IS STILL BEING READ: the real row's `h-8` chips and `mb-3`,
 * so the composer under it does not drop when the chips arrive. Drawn only while something it
 * depends on is pending; once the answer is "no tour" it is gone, with no gap left behind. On a warm
 * boot every input comes from the SWR boot cache and this never draws.
 */
function StarterSuggestionsPlaceholder() {
  return (
    <div
      aria-hidden="true"
      className="mb-3 flex w-full max-w-2xl flex-wrap items-center gap-2"
      data-slot="starter-suggestions-placeholder"
    >
      {PLACEHOLDER_CHIP_WIDTHS.map((width) => (
        <ShimmerBar h={32} key={width} round w={width} />
      ))}
    </div>
  );
}

function EligibleStarterSuggestions(props: Props) {
  const { data: user, isPending: userPending } = useQuery(
    currentUserQueryOptions(),
  );
  const preferences = useQuery({
    ...userPreferencesQueryOptions(user?.id),
    // A tour claimed in another window must not repeat on return.
    refetchOnWindowFocus: true,
  });
  if (!user || !preferences.data) {
    // Still reading whether the tour was claimed: hold the row where asked, rather than drop it in.
    const reading = !user
      ? userPending
      : preferences.isPending && preferences.fetchStatus !== "idle";
    return props.holdRoom && reading ? <StarterSuggestionsPlaceholder /> : null;
  }
  if (!showStarterTour(preferences.data, props.channelId)) return null;
  return <StarterSuggestionChoices {...props} />;
}

function StarterSuggestionChoices({ onSelect, disabled = false }: Props) {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (index: number) => {
    if (disabled || sendingRef.current) return;
    setError(null);
    const suggestion = STARTER_SUGGESTIONS[index];
    if (!suggestion) return;
    if (
      suggestion === INTERACTIVE_STARTER &&
      capabilities.data?.generativeUi !== true
    ) {
      setError(
        capabilities.isPending
          ? "Still checking whether interactive answers are available. Try again in a moment."
          : "Interactive answers are disabled for this installation. Try another starter task.",
      );
      return;
    }
    sendingRef.current = true;
    setSending(true);
    try {
      await onSelect(suggestion.message);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Couldn't start that task. Try again.",
      );
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    /*
     * Chips the width of the composer under them: each is a small card of its own, so the first one
     * lines up with the composer's edge, the way two stacked cards do. `mb-3` is the app's gap
     * between stacked controls; the 8px it had read as the row sitting on the composer.
     */
    <section
      aria-label="Starter tasks"
      className="relative mb-3 w-full max-w-2xl [&>div]:gap-2 [&>div]:bg-transparent"
    >
      <div className="flex flex-wrap items-center gap-2">
        {STARTER_SUGGESTIONS.map((item, index) => (
          <button
            className="liquid-card liquid-press h-8 rounded-full px-3 text-sm leading-5 font-normal text-foreground/85 transition-[background-color,color,transform] duration-fast ease-out hover:bg-[color-mix(in_oklch,var(--card),var(--foreground)_5%)] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:opacity-50"
            disabled={disabled || sending}
            key={item.title}
            onClick={() => void choose(index)}
            type="button"
          >
            {item.title}
          </button>
        ))}
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
