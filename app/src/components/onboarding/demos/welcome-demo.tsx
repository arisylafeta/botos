import { IconArrowUp, IconMicrophone, IconPlus } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { DemoOrb } from "@/components/onboarding/demo-orb";
import { cn } from "@/lib/utils";
import { DemoStage } from "../demo-stage";

/** The request the composer types, a thing somebody would really hand off. */
export const WELCOME_REQUEST =
  "Find somewhere near the office for a team dinner on Friday, for eight.";

/** How long each character takes to land. Linear: a typewriter that eases reads as hesitating. */
const CHARACTER_MS = 38;

/**
 * Types `text` in while `active`, one character at a time, starting again each time it turns on.
 * Off, or with nothing moving, it is the whole text at once.
 */
function useTyped(text: string, active: boolean): string {
  const [shown, setShown] = useState(active ? 0 : text.length);
  useEffect(() => {
    if (!active) {
      setShown(text.length);
      return;
    }
    setShown(0);
    const timer = setInterval(
      () =>
        setShown((count) => {
          if (count >= text.length) {
            clearInterval(timer);
            return count;
          }
          return count + 1;
        }),
      CHARACTER_MS,
    );
    return () => clearInterval(timer);
  }, [text, active]);
  return text.slice(0, shown);
}

/**
 * Welcome's picture: OpenBot's orb listening while a request is typed, then working on it.
 *
 * A DRAWING OF THE COMPOSER, NOT THE COMPOSER. The real one reads its text once, when it mounts,
 * so it cannot be typed into from outside; and a live editor in a picture would be one more thing
 * to tab to. This is its outline: the same card, the same buttons, and the words arriving.
 *
 * Three beats: typing, handed off and working, done. With reduced motion it is the typed request
 * with the orb listening.
 */
export function WelcomeDemo() {
  return (
    <DemoStage
      beats={3}
      className="flex min-h-80 min-w-0 flex-col items-center justify-center gap-6 px-5 py-6 sm:min-h-88 sm:gap-8 sm:px-8 sm:py-8"
      kind="welcome"
      label={`A message box where somebody asks a Bot: ${WELCOME_REQUEST}`}
      rest={0}
    >
      {({ beat, playing, reduced }) => (
        <WelcomeScene beat={beat} playing={playing} reduced={reduced} />
      )}
    </DemoStage>
  );
}

function WelcomeScene({
  beat,
  playing,
  reduced,
}: {
  beat: number;
  playing: boolean;
  reduced: boolean;
}) {
  const typing = beat === 0;
  const typed = useTyped(WELCOME_REQUEST, typing && playing);
  const sent = !typing;
  const state = typing ? "listening" : beat === 1 ? "thinking" : "done";
  return (
    <>
      <DemoOrb
        size={72}
        state={reduced ? "listening" : state}
        still={!playing}
      />
      <div className="w-full max-w-md">
        <div className="liquid-inset flex min-h-28 flex-col justify-between gap-3 rounded-card p-3">
          <p
            className={cn(
              "text-sm min-h-10 px-1 pt-1 text-left leading-normal transition-colors duration-slow ease-out",
              sent && !reduced ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {sent && !reduced ? WELCOME_REQUEST : typed}
            {typing && playing ? (
              <span
                aria-hidden
                className="ml-px inline-block h-4 w-px translate-y-0.5 bg-foreground"
              />
            ) : null}
          </p>
          <div className="flex items-center justify-between">
            <span className="grid size-8 place-items-center rounded-full text-muted-foreground">
              <IconPlus className="size-4" stroke={1.75} />
            </span>
            <div className="flex items-center gap-1.5">
              <span className="grid size-8 place-items-center rounded-full text-muted-foreground">
                <IconMicrophone className="size-4" stroke={1.75} />
              </span>
              {/* Muted even when "ready": a drawing of Send, never something to press. */}
              <span
                className={cn(
                  "grid size-8 place-items-center rounded-full transition-colors duration-slow ease-out",
                  typed.length > 0 || sent
                    ? "bg-foreground/70 text-background"
                    : "bg-foreground/8 text-muted-foreground",
                )}
              >
                <IconArrowUp className="size-4" stroke={1.75} />
              </span>
            </div>
          </div>
        </div>
        <p
          className={cn(
            "text-xs mt-3 flex h-4 items-center justify-center gap-1.5 font-medium transition-opacity duration-slow ease-out",
            sent ? "opacity-100" : "opacity-0",
          )}
        >
          <span
            aria-hidden
            className={cn(
              "size-1.5 rounded-full",
              beat === 2 ? "bg-success" : "bg-ring",
            )}
          />
          <span
            className={beat === 2 ? "text-success" : "text-muted-foreground"}
          >
            {beat === 2 ? "Found three places" : "Working on it"}
          </span>
        </p>
      </div>
    </>
  );
}
