import { downloadHeaders } from "@openbot/shared/file-download";
import type { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import { personSeat, seatText } from "./computer-key";
import type { ComputerGateway } from "./gateway";
import type { PageFrameStore } from "./page-frames";
import { act, actionFailure, actorOf, seatOf } from "./route-context";

/**
 * Registers page-frame read, workspace file, download, and command execution routes.
 */
export function registerWorkspaceRoutes(
  routes: Hono<{ Variables: AppVariables }>,
  gateway: ComputerGateway,
  pageFrames?: PageFrameStore,
) {
  /**
   * The frame this turn was showing when it opened its page.
   *
   * Read only. Nothing writes through a route: the frame is taken where the navigation happens,
   * which is the one moment the screen is certainly showing the page that was asked for.
   */
  routes.get("/:botId/page-frame/:toolCallId", async (context) => {
    if (!pageFrames) return context.json({ frame: null });
    // Unvalidated params reach the frame table as-is. Blank or overlong ids can never name a
    // stored frame, so they are refused here instead of becoming junk reads.
    const botId = context.req.param("botId");
    const toolCallId = context.req.param("toolCallId");
    if (!botId.trim() || !toolCallId.trim()) {
      return context.json({ error: "A Bot and a turn are required." }, 400);
    }
    if (botId.length > 200 || toolCallId.length > 200) {
      return context.json({ error: "A Bot and a turn are required." }, 400);
    }
    /*
     * The asker's own seat first, and then the two places a frame of theirs can have been filed
     * before it: their seat on their own computer, when the Bot has since become isolated, and the
     * Bot alone, which is where every frame went before computers were per person. Never another
     * person's seat, so naming a turn cannot read somebody else's screen.
     */
    const seat = await seatOf(gateway, context);
    const candidates = [
      ...new Set([
        seatText(seat),
        seatText(personSeat(context.var.actor.id, botId)),
        botId,
      ]),
    ];
    for (const computerId of candidates) {
      const stored = await pageFrames.load(computerId, toolCallId);
      if (stored) return context.json({ frame: stored });
    }
    return context.json({ frame: null });
  });

  routes.post("/:botId/files/list", (context) =>
    act(context, gateway.seatFor, (seat, actor, body) =>
      gateway.listFiles(seat, actor, {
        ...(typeof body?.path === "string" && body.path.trim()
          ? { path: body.path.trim() }
          : {}),
      }),
    ),
  );

  routes.post("/:botId/files/read", (context) =>
    act(context, gateway.seatFor, (seat, actor, body) => {
      if (typeof body?.path !== "string" || !body.path.trim()) {
        return { error: "A file path is required." };
      }
      return gateway.readFile(seat, actor, { path: body.path.trim() });
    }),
  );

  /**
   * A person downloading a file the Bot generated.
   *
   * This is a GET because a browser download is a navigation, not a JSON action. It still goes
   * through the gateway, so the separate `computer_download_file` intent is decided and audited
   * before the computer is asked for bytes. Ownership is enforced by the `/:botId/*` middleware,
   * and the response is always an opaque attachment so HTML cannot render on this origin.
   */
  routes.get("/:botId/files/download", async (context) => {
    const path = context.req.query("path");
    if (!path?.trim()) {
      return context.json({ error: "A file path is required." }, 400);
    }

    try {
      const file = await gateway.downloadFile(
        await seatOf(gateway, context),
        actorOf(context.var.actor),
        { path: path.trim() },
        context.req.raw.signal,
      );
      return new Response(file.body, {
        headers: downloadHeaders(file.name, file.bytes),
      });
    } catch (error) {
      return actionFailure(context, error);
    }
  });

  /*
   * A command on the Bot's computer.
   * `timeoutMs` is validated here against the shell's own bounds (1s floor, 600s ceiling).
   */
  routes.post("/:botId/exec", (context) =>
    act(context, gateway.seatFor, (seat, actor, body, signal) => {
      if (typeof body?.command !== "string" || !body.command.trim()) {
        return { error: "A command is required." };
      }
      if (body.timeoutMs !== undefined) {
        if (
          typeof body.timeoutMs !== "number" ||
          !Number.isInteger(body.timeoutMs) ||
          body.timeoutMs < 1_000 ||
          body.timeoutMs > 600_000
        ) {
          return {
            error:
              "timeoutMs must be a whole number of milliseconds between 1000 and 600000.",
          };
        }
      }
      // Forward signal so Stop aborts the running command inside the container.
      return gateway.runCommand(
        seat,
        actor,
        {
          command: body.command,
          ...(typeof body.timeoutMs === "number"
            ? { timeoutMs: body.timeoutMs }
            : {}),
        },
        signal,
      );
    }),
  );

  routes.post("/:botId/files/write", (context) =>
    act(context, gateway.seatFor, (seat, actor, body) => {
      if (typeof body?.path !== "string" || !body.path.trim()) {
        return { error: "A file path is required." };
      }
      if (typeof body?.contents !== "string") {
        return { error: "The contents to write are required." };
      }
      return gateway.writeFile(seat, actor, {
        path: body.path.trim(),
        contents: body.contents,
        append: body.append === true,
      });
    }),
  );
}
