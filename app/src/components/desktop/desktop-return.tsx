import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { AuthShell } from "@/components/auth/auth-shell";
import { useCountdown } from "@/components/plugins/consent-handoff";
import { buttonVariants } from "@/components/ui/button";
import { desktopShell } from "@/lib/desktop/shell";
import { appNameFromKey } from "@/lib/plugins/consent-handoff";
import { cn } from "@/lib/utils";

/**
 * The link that brings OpenBot Desktop's window forward, on the page it is already showing.
 *
 * `openbot://open` with no page named: the window was left where the sign-in started (a conversation,
 * an app's page), and that is where the person goes back to (`open_from_link` in desktop/src-tauri).
 */
export const DESKTOP_LINK = "openbot://open";

/**
 * Where an app's sign-in started in OpenBot Desktop comes back to, in the person's own browser
 * (`/desktop-return`).
 *
 * The Desktop window opens every site outside OpenBot in the browser, so the vendor's redirect lands
 * there as well (`desktopReturnUrlFor` on the server). That browser is not the window, and the
 * personal edition only admits requests carrying its install's token, which only the window has. So
 * this page is not behind sign-in and asks the API nothing: it hands the person back to the window
 * through `openbot://`, and the window confirms the account itself when it has the focus again,
 * whatever screen it is on (`confirmOnReturn` in lib/plugins/confirm-on-return.ts).
 *
 * IT SAYS HOW THE SIGN-IN WENT, FOR A COUNTDOWN, BEFORE IT HANDS BACK. Handing back at once took
 * the person to the window before they could read anything, so the page flashed by. What it says
 * comes from `status`, which the app's broker adds to the address on the way back (`success` or
 * `failed`). The window still confirms the account itself; this is only what to tell the person.
 *
 * Loaded in the Desktop window itself, it goes to the account's page instead, which confirms on its
 * own.
 */
export function DesktopReturn({
  app,
  status,
  openDesktop = (link: string) => window.location.assign(link),
}: {
  /** The app the sign-in was for, by its key. */
  app?: string;
  /** How the sign-in went, as the broker reported it on the way back. */
  status?: string;
  /** Follows the `openbot://` link. Replaced in tests, which cannot follow one. */
  openDesktop?: (link: string) => void;
}) {
  const navigate = useNavigate();
  const started = useRef(false);
  const inWindow = desktopShell() !== null;
  const [handedBack, setHandedBack] = useState(false);

  useEffect(() => {
    if (started.current || !inWindow) return;
    started.current = true;
    void navigate(
      app
        ? { to: "/connections/$key", params: { key: app } }
        : { to: "/connections" },
    );
  }, [app, inWindow, navigate]);

  const handBack = () => {
    if (handedBack) return;
    setHandedBack(true);
    openDesktop(DESKTOP_LINK);
  };
  const seconds = useCountdown(!inWindow && !handedBack, handBack);

  const name = app ? appNameFromKey(app) : null;
  const heading =
    status === "success"
      ? `${name ?? "Your account"} is connected`
      : status === "failed"
        ? `Couldn't connect ${name ?? "your account"}`
        : "Back to Supabots";
  const line =
    status === "success"
      ? `Bots that have ${name ?? "the app"} can use it now.`
      : status === "failed"
        ? "Nothing was connected. You can try again in Supabots."
        : null;

  return (
    <AuthShell description={line ?? undefined} title={heading}>
      <div className="flex flex-col items-center gap-4 text-center">
        {/*
         * Links drawn as buttons, the size of `PrimaryButton`'s `lg`. Anchors with the button's
         * classes rather than `PrimaryButton asChild`, which gives the anchor `role="button"`: these
         * go somewhere, so they stay links.
         */}
        {handedBack ? (
          <>
            <p className="text-muted-foreground text-sm" role="status">
              Supabots opens on its own. You can close this tab.
            </p>
            <a
              className={cn(
                buttonVariants({ variant: "outline" }),
                "h-12 gap-2 rounded-full px-6 text-[15px]",
              )}
              href={DESKTOP_LINK}
            >
              Open Supabots
            </a>
          </>
        ) : (
          <>
            <p
              aria-live="polite"
              className="font-medium text-sm tabular-nums"
              data-testid="return-countdown"
            >
              Back to Supabots in {Math.max(seconds, 0)}
            </p>
            <a
              className={cn(
                buttonVariants(),
                "h-12 gap-2 rounded-full px-6 text-[15px]",
              )}
              href={DESKTOP_LINK}
              onClick={(event) => {
                event.preventDefault();
                handBack();
              }}
            >
              Back to Supabots now
            </a>
          </>
        )}
      </div>
    </AuthShell>
  );
}
