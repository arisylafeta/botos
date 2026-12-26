import {
  type RealBrowser,
  type RealBrowserOpenResponse,
  type RealBrowserRequest,
  realBrowserComputerPaths,
} from "@openbot/shared/openbot-browser";
import {
  RECORDER_STORE_IDS,
  recorderStorePage,
} from "@openbot/shared/recorder-extension";
import type { ReportingConnection } from "../recorder/connections";
import { personBrowserId } from "./person";
import { type BrowserRouteDeps, inBudget } from "./routes-budget";
import type { BrowserAsk } from "./routes-caller";

/** The person's own browsers in the order the Browser button tries them: Chrome first, then Edge. */
export const REAL_BROWSERS: readonly RealBrowser[] = ["chrome", "msedge"];

/** Which store each of them installs the Recorder from. */
export const STORE_OF: Record<RealBrowser, "chrome" | "edge"> = {
  chrome: "chrome",
  msedge: "edge",
};

/**
 * Which of the person's own browsers a Recorder connected through OpenBot Desktop is in, from the name it connected
 * under ("Microsoft Edge on macOS", "Google Chrome on Windows").
 */
export function realBrowserOf(label: string): RealBrowser {
  return /\bedge\b/i.test(label) ? "msedge" : "chrome";
}

/** The connection the person was last heard from on: its last report, else its last use, else its connecting. */
export function lastHeardFrom<T extends ReportingConnection>(
  connections: readonly T[],
): T | undefined {
  const heard = (connection: T) =>
    Math.max(
      connection.activityAt?.getTime() ?? 0,
      Date.parse(connection.lastUsedAt ?? connection.createdAt),
    );
  let latest: T | undefined;
  for (const connection of connections)
    if (!latest || heard(connection) > heard(latest)) latest = connection;
  return latest;
}

/**
 * The person's own browsers installed on OpenBot Desktop's computer, as it lists them (`GET /browser/real`), which
 * launches nothing. Never fails: a computer that cannot be asked, or an answer of another shape, has none.
 */
export async function installedBrowsers(
  ask: BrowserAsk,
  base: string,
  computerId: string,
): Promise<RealBrowser[]> {
  try {
    const answer = await ask(
      base,
      computerId,
      realBrowserComputerPaths.installed,
    );
    const listed = (answer.body as { browsers?: unknown } | null)?.browsers;
    if (answer.status !== 200 || !Array.isArray(listed)) return [];
    return REAL_BROWSERS.filter((browser) => listed.includes(browser));
  } catch {
    return [];
  }
}

/**
 * On OpenBot Desktop, opens or brings forward the person's own everyday Chrome or Edge rather than the OpenBot
 * browser, once the Recorder can be in it. Answers what it did, or null to open the OpenBot browser as before.
 */
export function createRealBrowserOpener(
  deps: Pick<BrowserRouteDeps, "computers" | "recorder" | "storeIds">,
  ask: BrowserAsk,
  refused: (answer: { status: number; body: unknown }) => Response,
  unreachable: (error: unknown) => Response,
) {
  return async function openReal(userId: string): Promise<Response | null> {
    const computers = deps.computers;
    if (!computers) return null;
    const computerId = personBrowserId(userId);
    const connected = lastHeardFrom(
      (await deps.recorder.connections.reporting(userId)).filter(
        (connection) => connection.via === "desktop",
      ),
    );
    if (connected) {
      const browser = realBrowserOf(connected.label);
      try {
        const base = await inBudget(computers.locate(computerId), "locate");
        const answer = await ask(
          base,
          computerId,
          realBrowserComputerPaths.front,
          {
            body: { browser } satisfies RealBrowserRequest,
          },
        );
        if (answer.status < 200 || answer.status >= 300) return refused(answer);
      } catch (error) {
        return unreachable(error);
      }
      return Response.json({
        ok: true,
        opened: "real",
        browser,
      } satisfies RealBrowserOpenResponse);
    }

    const storeIds = deps.storeIds ?? RECORDER_STORE_IDS;
    const published = REAL_BROWSERS.filter(
      (browser) => storeIds[STORE_OF[browser]],
    );
    if (published.length === 0) return null;
    let base: string;
    try {
      base = await inBudget(computers.locate(computerId), "locate");
    } catch {
      // The OpenBot browser's open locates the same computer, and says why it could not.
      return null;
    }
    const installed = await installedBrowsers(ask, base, computerId);
    const browser = published.find((each) => installed.includes(each));
    const id = browser ? storeIds[STORE_OF[browser]] : undefined;
    if (!browser || !id) return null;
    try {
      const answer = await ask(
        base,
        computerId,
        realBrowserComputerPaths.store,
        {
          body: {
            browser,
            url: recorderStorePage(STORE_OF[browser], id),
          } satisfies RealBrowserRequest,
        },
      );
      if (answer.status < 200 || answer.status >= 300) return refused(answer);
    } catch (error) {
      return unreachable(error);
    }
    return Response.json({
      ok: true,
      opened: "store",
      browser,
    } satisfies RealBrowserOpenResponse);
  };
}
