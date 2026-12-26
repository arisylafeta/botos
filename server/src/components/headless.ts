import { NOT_SHOWN, NOT_SHOWN_TAIL } from "@openbot/shared/component-markers";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import type { ComponentCatalog } from "@openbot/toolkit/ports";
import { z } from "zod";
import type { AuditInitiator, AuditSink } from "../audit";
import { functionRefusal } from "./functions";
import {
  HEADLESS_COMPONENTS,
  type HeadlessComponentSpec,
} from "./headless-schemas";
import type { ComponentStore } from "./store-types";

export type { HeadlessComponentSpec } from "./headless-schemas";
export {
  COMPONENT_DATA_FUNCTIONS,
  HEADLESS_COMPONENTS,
} from "./headless-schemas";

/**
 * Gallery components a headless turn can answer with, when no browser is attached to draw them.
 *
 * In a person's own turn a component is a frontend tool: the browser registers it, asks the server
 * whether this Bot may use it, and draws it. A routine or responsibility turn has no browser, so the
 * server answers it here under the same governance (`store.ts`), decided again at call time. The
 * call and result reach the thread as ordinary AG-UI tool events, so opening the conversation later
 * draws the real component. Decisions (`askApproval`, `askChoice`, `askForm`) are absent because
 * headless turns use `ask_person` rather than suspending for a card nobody is looking at.
 */

/** The same sentence the browser answers a refused call with, so transcript and card agree. */
export function notShown(title: string, reason: string): string {
  return `${NOT_SHOWN}${title}. ${reason}${NOT_SHOWN_TAIL}`;
}

/**
 * The governed gallery as a headless turn sees it: every component's name, and the tools for one
 * Bot, decided by the component store and refused into the audit trail.
 */
export function headlessComponentCatalog(options: {
  store: ComponentStore;
  audit?: AuditSink;
}): ComponentCatalog {
  const { store, audit } = options;
  return {
    names: new Set(HEADLESS_COMPONENTS.map(({ name }) => name)),
    toolsForTurn: ({ agentId, ownerUserId, initiator }) =>
      createHeadlessComponentTools({
        store,
        botId: agentId,
        ownerUserId,
        initiator,
        ...(audit ? { audit } : {}),
      }),
  };
}

/**
 * The component tools for one headless turn, bound to the Bot and its owner outside the arguments.
 *
 * Offered exactly what the browser would offer this Bot: published, not withheld, with the
 * published description the model reads. A component this build mirrors but the Bot does not hold is
 * still registered, hidden, so a call the model makes anyway (a stale tool list, a remote agent with
 * its own) is answered with a governed refusal instead of being left unanswered.
 */
export async function createHeadlessComponentTools(options: {
  store: ComponentStore;
  botId: string;
  ownerUserId: string;
  initiator: AuditInitiator;
  audit?: AuditSink;
  specs?: readonly HeadlessComponentSpec[];
}): Promise<HeadlessTool[]> {
  const {
    store,
    botId,
    ownerUserId,
    initiator,
    audit,
    specs = HEADLESS_COMPONENTS,
  } = options;
  const held = new Map(
    (await store.listForAgent(botId)).map((entry) => [
      entry.name,
      entry.description,
    ]),
  );

  const refuse = async (
    spec: HeadlessComponentSpec,
    reason: string,
    extra: Record<string, unknown> = {},
  ) => {
    if (audit)
      await audit.record({
        eventType: extra.function
          ? "component.function_refused"
          : "component.refused",
        targetType: "component",
        targetId: spec.name,
        actorUserId: ownerUserId,
        initiator,
        payload: { bot: botId, reason, headless: true, ...extra },
      });
    return notShown(spec.title, reason);
  };

  return specs.map((spec) => {
    const description = held.get(spec.name);
    return {
      definition: {
        name: spec.name,
        description: description ?? spec.title,
        parameters: z.toJSONSchema(spec.parameters) as Record<string, unknown>,
      },
      ...(description === undefined ? { hidden: true } : {}),
      // Not recorded when asked for beside another kind of call; see `shared/tool-steps.ts`.
      component: true,
      async execute(args) {
        const parsed = spec.parameters.safeParse(args);
        if (!parsed.success)
          return refuse(
            spec,
            `The ${spec.title.toLowerCase()} was called with data that does not match its declared shape: ${z.prettifyError(parsed.error)}.`,
            { invalid: true },
          );
        // Asked again at call time: the offered list is a snapshot from when the turn started.
        const decision = await store.decide(spec.name, botId);
        if (!decision.allowed) return refuse(spec, decision.reason);
        for (const functionName of spec.reads?.(parsed.data) ?? []) {
          if (await store.mayCall(spec.name, functionName)) continue;
          return refuse(spec, functionRefusal(spec.name, functionName), {
            function: functionName,
          });
        }
        return spec.confirmation;
      },
    };
  });
}
