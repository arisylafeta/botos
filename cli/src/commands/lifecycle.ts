import { CliError, type ParsedArgs } from "../args.js";
import { resolveHome } from "../config.js";
import type { Runtime } from "../runtime.js";
import {
  compose,
  DEPLOYMENT_PATH,
  probe,
  requireStack,
  type Stack,
  serviceStates,
  summarizeDeployment,
  waitForHealth,
} from "../stack.js";

const DEFAULT_TIMEOUT_SECONDS = 300;

function stackFor(args: ParsedArgs, runtime: Runtime): Stack {
  return requireStack(resolveHome(args.values.home, runtime.env));
}

function timeoutOf(args: ParsedArgs): number {
  const raw = args.values.timeout;
  if (raw === undefined) return DEFAULT_TIMEOUT_SECONDS;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new CliError(`--timeout must be a number of seconds (got "${raw}")`);
  }
  return seconds;
}

async function startAndWait(
  args: ParsedArgs,
  runtime: Runtime,
  stack: Stack,
): Promise<void> {
  await compose(runtime, stack, "up", "-d", "--remove-orphans");
  runtime.out(`Waiting for BotOS to answer ${stack.localUrl}/health ...`);
  if (!(await waitForHealth(runtime, stack, timeoutOf(args)))) {
    throw new CliError(
      "BotOS did not become healthy in time. See `botos logs botos` and `botos doctor`.",
    );
  }
  runtime.out(`✔ BotOS is up: ${stack.url}`);
}

export async function up(args: ParsedArgs, runtime: Runtime): Promise<void> {
  await startAndWait(args, runtime, stackFor(args, runtime));
}

export async function down(args: ParsedArgs, runtime: Runtime): Promise<void> {
  const stack = stackFor(args, runtime);
  await compose(runtime, stack, "down");
  runtime.out("✔ BotOS stopped. Your data is kept in Docker volumes.");
}

export async function logs(args: ParsedArgs, runtime: Runtime): Promise<void> {
  const stack = stackFor(args, runtime);
  const tail = args.values.tail ?? "100";
  if (!/^(\d+|all)$/.test(tail))
    throw new CliError(`--tail must be a number or "all"`);
  const follow = args.flags.follow ?? true;
  await compose(
    runtime,
    stack,
    "logs",
    ...(follow ? ["-f"] : []),
    `--tail=${tail}`,
    ...args.positionals,
  );
}

/** Pulls newer images (or rebuilds from SUPABOTS_SOURCE) and restarts onto them. */
export async function update(
  args: ParsedArgs,
  runtime: Runtime,
): Promise<void> {
  const stack = stackFor(args, runtime);
  if (stack.env.SUPABOTS_SOURCE) {
    runtime.out(`Rebuilding images from ${stack.env.SUPABOTS_SOURCE} ...`);
    await compose(runtime, stack, "build", "--pull");
  } else {
    runtime.out("Pulling the latest images ...");
    await compose(runtime, stack, "pull");
  }
  await startAndWait(args, runtime, stack);
}

export async function status(
  args: ParsedArgs,
  runtime: Runtime,
): Promise<void> {
  const stack = stackFor(args, runtime);
  runtime.out(`BotOS home: ${stack.home}`);
  runtime.out(`Address:    ${stack.url}`);

  const states = await serviceStates(runtime, stack);
  runtime.out("");
  if (states === undefined) {
    runtime.out("Containers: unknown (is Docker running?)");
  } else if (states.length === 0) {
    runtime.out("Containers: none — run `botos up`");
  } else {
    runtime.out("Containers:");
    for (const s of states) {
      runtime.out(
        `  ${s.service.padEnd(16)} ${s.state}${s.health ? ` (${s.health})` : ""}`,
      );
    }
  }

  const health = await probe(runtime, `${stack.localUrl}/health`);
  runtime.out("");
  runtime.out(
    `Health:     ${health.ok ? "ok" : `down (${health.status ?? health.error ?? "no answer"})`}`,
  );
  if (health.ok) {
    const deployment = await probe(
      runtime,
      `${stack.localUrl}${DEPLOYMENT_PATH}`,
    );
    runtime.out(
      `Deployment: ${deployment.ok ? summarizeDeployment(deployment.body) : `unavailable (${deployment.status ?? deployment.error})`}`,
    );
  }
}
