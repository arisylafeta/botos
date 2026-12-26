import { sweepCallbacks } from "./runners/callback-wakeup";
import { sweepControl } from "./runners/control";
import { sweepDispatch } from "./runners/dispatch";
import {
  type BackgroundAgentRunnersDeps,
  createDbSlotLimiter,
  type RunnerContext,
  resolveRunnerConfig,
  type WatchEntry,
} from "./runners/helpers";
import { reapOnce, sweepReap } from "./runners/reaper";
import { sweepWatch } from "./runners/watch";

export type { BackgroundAgentRunnersDeps };

export type BackgroundAgentRunners = ReturnType<
  typeof createBackgroundAgentRunners
>;

/**
 * Creates all 4 priority-isolated `work_items` runners (`bg_agent.control`, `bg_agent.callback`,
 * `bg_agent.dispatch`, `bg_agent.watch`) plus the leaderless `bg_agent.reap` sweeper.
 */
export function createBackgroundAgentRunners(deps: BackgroundAgentRunnersDeps) {
  const activeWatches = new Map<string, WatchEntry>();
  const state = { stopped: false, crashed: false };
  const ctx: RunnerContext = {
    runtime: deps.runtime,
    queue: deps.queue,
    owner: deps.owner,
    runBotCallbackTurn: deps.runBotCallbackTurn,
    config: resolveRunnerConfig(deps.options),
    activeWatches,
    state,
    withDbSlot: createDbSlotLimiter(),
  };

  function stop(options?: { simulateCrash?: boolean }): void {
    state.stopped = true;
    if (options?.simulateCrash) {
      state.crashed = true;
    }
    for (const entry of activeWatches.values()) {
      if (options?.simulateCrash) {
        entry.crashed = true;
      }
      entry.controller.abort(new Error("Background Agent runner stopping."));
    }
    activeWatches.clear();
  }

  return {
    sweepControl: () => sweepControl(ctx),
    sweepCallbacks: () => sweepCallbacks(ctx),
    sweepDispatch: () => sweepDispatch(ctx),
    sweepWatch: () => sweepWatch(ctx),
    sweepReap: () => sweepReap(ctx),
    reapOnce: () => reapOnce(ctx),
    stop,
    activeWatchCount: () => activeWatches.size,
  };
}
