/**
 * A small, dependency-free argument parser. `node:util`'s `parseArgs` would do most of this, but its
 * `--no-<flag>` negation needs Node 22.4, and this package promises Node 20.
 */

export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
    this.name = "CliError";
  }
}

/** Options that take a value: `--home <dir>` or `--home=<dir>`. */
export const VALUE_OPTIONS = [
  "home",
  "provider",
  "model",
  "api-key",
  "domain",
  "port",
  "image",
  "source",
  "ollama-url",
  "google-client-id",
  "google-client-secret",
  "timeout",
  "tail",
] as const;

/** Boolean switches. Each may be negated as `--no-<name>`. */
export const BOOLEAN_OPTIONS = [
  "yes",
  "with-computer",
  "start",
  "follow",
  "help",
  "version",
] as const;

const SHORT: Record<string, string> = {
  y: "yes",
  h: "help",
  v: "version",
};

export type ValueOption = (typeof VALUE_OPTIONS)[number];
export type BooleanOption = (typeof BOOLEAN_OPTIONS)[number];

export interface ParsedArgs {
  command: string | undefined;
  positionals: string[];
  values: Partial<Record<ValueOption, string>>;
  flags: Partial<Record<BooleanOption, boolean>>;
}

const valueSet = new Set<string>(VALUE_OPTIONS);
const booleanSet = new Set<string>(BOOLEAN_OPTIONS);

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const values: ParsedArgs["values"] = {};
  const flags: ParsedArgs["flags"] = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;

    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const inline = eq === -1 ? undefined : arg.slice(eq + 1);

      if (valueSet.has(name)) {
        let value = inline;
        if (value === undefined) {
          const next = argv[i + 1];
          if (next === undefined || next.startsWith("--")) {
            throw new CliError(`--${name} needs a value`);
          }
          value = next;
          i++;
        }
        values[name as ValueOption] = value;
        continue;
      }

      if (booleanSet.has(name)) {
        if (inline !== undefined) {
          throw new CliError(`--${name} does not take a value`);
        }
        flags[name as BooleanOption] = true;
        continue;
      }

      if (name.startsWith("no-") && booleanSet.has(name.slice(3))) {
        if (inline !== undefined) {
          throw new CliError(`--${name} does not take a value`);
        }
        flags[name.slice(3) as BooleanOption] = false;
        continue;
      }

      throw new CliError(`Unknown option: --${name}. Run \`botos --help\`.`);
    }

    if (arg.startsWith("-") && arg.length > 1) {
      for (const letter of arg.slice(1)) {
        const name = SHORT[letter];
        if (!name) {
          throw new CliError(
            `Unknown option: -${letter}. Run \`botos --help\`.`,
          );
        }
        flags[name as BooleanOption] = true;
      }
      continue;
    }

    positionals.push(arg);
  }

  const [command, ...rest] = positionals;
  return { command, positionals: rest, values, flags };
}
