import pkg from "../package.json" with { type: "json" };
import { CliError, parseArgs } from "./args.js";
import { doctor } from "./commands/doctor.js";
import { down, logs, status, up, update } from "./commands/lifecycle.js";
import { setup } from "./commands/setup.js";
import { DEFAULT_PORT, PROVIDER_IDS } from "./config.js";
import type { Prompter } from "./prompt.js";
import type { Runtime } from "./runtime.js";

export const VERSION: string = pkg.version;

export const HELP = `botos ${VERSION} — deploy and manage your self-hosted BotOS workspace

Usage: botos <command> [options]

Commands:
  setup, init       Configure BotOS in SUPABOTS_HOME (interactive, or --yes for defaults) and start it
  up                Start BotOS and wait until it is healthy
  down              Stop BotOS (data stays in Docker volumes)
  status            Containers, /health and the deployment summary
  logs [service]    Follow logs (services: botos, postgres, caddy, agent-computer)
  update            Pull newer images (or rebuild from --source) and restart
  doctor            Diagnose Docker, settings, ports and the running server

Setup options:
  -y, --yes                   Do not ask; take flags, then the existing .env, then defaults
  --provider <id>             ${PROVIDER_IDS.join(" | ")}
  --api-key <key>             The provider's key or token (or set it in your environment,
                              e.g. ANTHROPIC_API_KEY, so it stays out of shell history)
  --model <id>                Model id (default: the provider's default)
  --ollama-url <url>          Ollama endpoint as the container sees it
                              (default http://host.docker.internal:11434/v1)
  --domain <host>             Serve https://<host> through Caddy (needs Google sign-in)
  --google-client-id <id>     Google OAuth client for sign-in on a domain
  --google-client-secret <s>
  --port <port>               Local port, bound to 127.0.0.1 (default ${DEFAULT_PORT})
  --image <ref>               BotOS server image (default ghcr.io/arisylafeta/supabots:latest)
  --source <dir>              Build images from a local BotOS checkout instead of pulling
  --with-computer             Add the agent computer (browser and shell for Bots)
  --no-start                  Write the files but do not start BotOS

Common options:
  --home <dir>                Where settings live (default $SUPABOTS_HOME or ~/.botos)
  --timeout <seconds>         How long up/update/setup wait for /health (default 300)
  --tail <n>, --no-follow     For logs
  -h, --help                  Show this help
  -v, --version               Show the version

Examples:
  npx botos setup
  npx botos setup --yes --provider anthropic --api-key sk-ant-...
  botos setup --yes --domain bots.example.com --google-client-id ... --google-client-secret ...
  botos doctor
`;

export interface MainOptions {
  prompter?: () => Prompter;
}

/** Runs one CLI invocation and returns its exit code. */
export async function main(
  argv: readonly string[],
  runtime: Runtime,
  options: MainOptions = {},
): Promise<number> {
  try {
    const args = parseArgs(argv);
    if (args.flags.version && !args.command) {
      runtime.out(VERSION);
      return 0;
    }
    if (args.flags.help || !args.command || args.command === "help") {
      runtime.out(HELP);
      return 0;
    }

    switch (args.command) {
      case "setup":
      case "init":
        await setup(args, runtime, {
          version: VERSION,
          prompter: options.prompter,
        });
        break;
      case "up":
      case "start":
        await up(args, runtime);
        break;
      case "down":
      case "stop":
        await down(args, runtime);
        break;
      case "status":
        await status(args, runtime);
        break;
      case "logs":
        await logs(args, runtime);
        break;
      case "update":
      case "upgrade":
        await update(args, runtime);
        break;
      case "doctor":
        await doctor(args, runtime);
        break;
      default:
        throw new CliError(
          `Unknown command "${args.command}". Run \`botos --help\`.`,
        );
    }
    return 0;
  } catch (error) {
    if (error instanceof CliError) {
      runtime.err(`✖ ${error.message}`);
      return error.exitCode;
    }
    runtime.err(
      `✖ ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
    return 1;
  }
}
