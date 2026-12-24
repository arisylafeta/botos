import type { CSSProperties, ReactNode } from "react";
import { SupabotsMark } from "@/components/brand/supabots-mark";
import { appConfig } from "@/lib/generated/application-config";
import { BotCrew } from "./bot-crew";
import "./sign-in-stage.css";

/**
 * The Sign in screen's own frame, and only Sign in's: the other standalone screens keep the quiet
 * `AuthShell`, because they are a step in the middle of something rather than the front door.
 *
 * A night sky of dots with a light drifting across it, a planet's lit horizon, the crew of Bots
 * standing on it, and the product's one line beside them. The card is the only thing on the screen
 * that is glass and the only thing that takes focus; everything else is scenery.
 *
 * Desktop: copy top-left, the crew on the arc below it, the card on the right. Phone: the crew on a
 * short horizon at the top, then the line, then the card on the planet's surface.
 */
export function SignInStage({
  children,
  description,
  title,
}: {
  children?: ReactNode;
  description?: ReactNode;
  title: ReactNode;
}) {
  const productName = appConfig.brand.productName;

  return (
    <main className="signin-stage min-h-(--screen-h) w-full text-foreground">
      <Sky />
      <div aria-hidden="true" className="signin-horizon-glow" />
      <div aria-hidden="true" className="signin-horizon" />
      <BotCrew />

      <div className="pointer-events-none relative z-20 mx-auto flex min-h-(--screen-h) w-full max-w-[1360px] flex-col px-5 pb-10 sm:px-8 lg:grid lg:grid-cols-[minmax(0,1fr)_25rem] lg:gap-16 lg:px-14 lg:pb-0">
        <div className="flex flex-col">
          <div className="pointer-events-auto flex h-16 items-center gap-2.5 lg:h-24">
            <SupabotsMark className="shrink-0" size={24} />
            <span className="font-semibold text-[15px] tracking-[-0.01em]">
              {productName}
            </span>
          </div>

          {/* Room for the crew on a phone; on a wide screen they stand below the copy instead. */}
          <div
            aria-hidden="true"
            className="h-[calc(var(--signin-horizon-y)-4rem)] lg:hidden"
          />

          <section className="liquid-enter pt-10 lg:pt-[clamp(1rem,6svh,4rem)]">
            <p className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-hairline bg-background/60 px-3 py-1 font-medium text-[12px] text-muted-foreground backdrop-blur-sm">
              <span className="size-1.5 rounded-full bg-ring" />
              Self-hosted, multi-agent workspace
            </p>
            <h1 className="mt-4 text-balance font-semibold text-[2.75rem] leading-[0.95] tracking-[-0.045em] sm:text-6xl lg:mt-6 lg:text-[clamp(4.5rem,8.2vw,7.75rem)] lg:leading-[0.88]">
              Meet your
              <br className="max-lg:hidden" /> Bots.
            </h1>
            <p className="mt-4 max-w-[36ch] text-pretty text-[15px] text-muted-foreground leading-relaxed lg:mt-6 lg:text-lg">
              A crew that researches, builds and thinks out loud with you,
              running on a server you own.
            </p>
          </section>
        </div>

        <div className="mt-8 flex items-start justify-center lg:mt-0 lg:items-center lg:pb-[6svh]">
          <div className="glass-pane signin-card liquid-enter pointer-events-auto w-full max-w-[25rem] rounded-[28px] border px-6 py-7 sm:px-8 sm:py-9">
            <header>
              <h2 className="text-balance font-semibold text-[22px] leading-tight tracking-[-0.02em]">
                {title}
              </h2>
              {description ? (
                <p className="mt-2 text-pretty text-muted-foreground text-sm leading-relaxed">
                  {description}
                </p>
              ) : null}
            </header>
            {children ? <div className="mt-7">{children}</div> : null}
          </div>
        </div>
      </div>
    </main>
  );
}

/** Where the brighter dots sit, in % of the stage, with how fast and when each twinkles. */
const STARS: Array<[top: number, left: number, seconds: number]> = [
  [8, 12, 4.2],
  [14, 46, 6.1],
  [6, 71, 5.3],
  [22, 88, 4.8],
  [31, 6, 6.6],
  [27, 58, 5.1],
  [40, 33, 4.4],
  [12, 94, 6.9],
  [45, 79, 5.7],
  [36, 20, 4.9],
  [18, 27, 6.3],
  [50, 52, 5.5],
];

function Sky() {
  return (
    <div aria-hidden="true" className="signin-sky">
      <div className="signin-dots" />
      <div className="signin-dots-lit">
        <div className="signin-dots-lit-inner" />
      </div>
      {STARS.map(([top, left, seconds], index) => (
        <span
          className="signin-star"
          key={`${top}-${left}`}
          style={
            {
              top: `${top}%`,
              left: `${left}%`,
              "--twinkle": `${seconds}s`,
              "--delay": `${-index * 0.9}s`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
