import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CliError, type ParsedArgs } from "../args.js";
import {
  DEFAULT_COMPUTER_IMAGE,
  DEFAULT_IMAGE,
  DEFAULT_OLLAMA_URL,
  DEFAULT_PORT,
  hasSignIn,
  isProviderId,
  normalizeDomain,
  PROVIDER_IDS,
  PROVIDERS,
  type ProviderId,
  parsePort,
  publicUrl,
  readProviderCredential,
  resolveHome,
  resolveSecrets,
  type SetupConfig,
  validateSetupConfig,
} from "../config.js";
import { readEnvFile, renderEnv, writePrivateFile } from "../env-file.js";
import type { Prompter } from "../prompt.js";
import type { Runtime } from "../runtime.js";
import { stackPaths } from "../stack.js";
import { renderCaddyfile, renderCompose } from "../templates.js";
import { up } from "./lifecycle.js";

/** The provider an existing `.env` was set up with, so a re-run starts from it. */
export function providerFromEnv(
  env: Record<string, string>,
): ProviderId | undefined {
  switch (env.SUPABOTS_PROVIDER) {
    case "anthropic": {
      const oauthKey = PROVIDERS["claude-oauth"].credentialKey;
      return oauthKey && env[oauthKey] ? "claude-oauth" : "anthropic";
    }
    case "google":
    case "openai":
    case "openrouter":
    case "ollama":
      return env.SUPABOTS_PROVIDER;
    default:
      return undefined;
  }
}

function parseProvider(value: string): ProviderId {
  const normalized = value.trim().toLowerCase();
  const aliases: Record<string, ProviderId> = {
    claude: "anthropic",
    gemini: "google",
    "claude-subscription": "claude-oauth",
  };
  const id = aliases[normalized] ?? normalized;
  if (!isProviderId(id)) {
    throw new CliError(
      `Unknown provider "${value}". Choose one of: ${PROVIDER_IDS.join(", ")}`,
    );
  }
  return id;
}

function resolveSource(path: string | undefined): string | undefined {
  if (path === undefined || path.trim() === "") return undefined;
  const absolute = resolve(path.trim());
  if (!existsSync(join(absolute, "server", "Dockerfile"))) {
    throw new CliError(
      `--source ${absolute} is not a BotOS checkout (no server/Dockerfile there)`,
    );
  }
  return absolute;
}

/** Turns flags, the existing `.env` and the environment into a config, without asking anything. */
export function configFromArgs(
  args: ParsedArgs,
  runtime: Pick<Runtime, "env">,
  existing: Record<string, string>,
  home: string,
): SetupConfig {
  const { values, flags } = args;
  const provider = values.provider
    ? parseProvider(values.provider)
    : (providerFromEnv(existing) ?? "anthropic");
  const spec = PROVIDERS[provider];
  const switchedProvider = provider !== providerFromEnv(existing);

  // A key on the command line, else in this shell's environment, else the one already in .env
  // (only when the provider is unchanged, so a re-run never carries one vendor's key to another).
  const credential = spec.credentialKey
    ? (values["api-key"] ??
      readProviderCredential(spec, runtime.env)?.value ??
      (switchedProvider
        ? undefined
        : readProviderCredential(spec, existing)?.value))
    : undefined;

  const profiles = (existing.COMPOSE_PROFILES ?? "")
    .split(",")
    .map((p) => p.trim());

  return validateSetupConfig({
    home,
    provider,
    model:
      values.model ?? (switchedProvider ? undefined : existing.SUPABOTS_MODEL),
    credential,
    ollamaUrl:
      provider === "ollama"
        ? (values["ollama-url"] ??
          values["api-key"] ??
          existing.OLLAMA_BASE_URL ??
          DEFAULT_OLLAMA_URL)
        : undefined,
    domain: normalizeDomain(values.domain ?? existing.SUPABOTS_DOMAIN),
    port: parsePort(values.port ?? existing.SUPABOTS_HTTP_PORT, DEFAULT_PORT),
    image: values.image ?? existing.SUPABOTS_IMAGE ?? DEFAULT_IMAGE,
    computerImage: existing.SUPABOTS_COMPUTER_IMAGE ?? DEFAULT_COMPUTER_IMAGE,
    source: resolveSource(values.source ?? existing.SUPABOTS_SOURCE),
    withComputer: flags["with-computer"] ?? profiles.includes("computer"),
    googleClientId:
      values["google-client-id"] ?? existing.GOOGLE_OAUTH_CLIENT_ID,
    googleClientSecret:
      values["google-client-secret"] ?? existing.GOOGLE_OAUTH_CLIENT_SECRET,
  });
}

/** The Hermes-style wizard: each question starts from what the flags and `.env` already say. */
export async function runWizard(
  start: SetupConfig,
  prompter: Prompter,
  out: (text: string) => void,
): Promise<SetupConfig> {
  out(
    "\nBotOS setup — a self-hosted multi-agent workspace, running in Docker on this machine.",
  );
  out(
    `Settings go to ${start.home}. Press Enter to keep the value in [brackets].`,
  );

  const providerIndex = await prompter.choose(
    "Which model provider should your Bots use?",
    PROVIDER_IDS.map((id) => PROVIDERS[id].label),
    PROVIDER_IDS.indexOf(start.provider),
  );
  const provider = PROVIDER_IDS[providerIndex] as ProviderId;
  const spec = PROVIDERS[provider];
  const sameProvider = provider === start.provider;

  let credential = sameProvider ? start.credential : undefined;
  let ollamaUrl = start.ollamaUrl;
  if (spec.credentialKey) {
    if (provider === "claude-oauth") {
      out(
        "  Run `claude setup-token` with Claude Code to print a long-lived token.",
      );
    }
    const typed = await prompter.secret(
      credential
        ? `${spec.credentialPrompt} — Enter keeps the current one`
        : (spec.credentialPrompt as string),
    );
    credential = typed || credential;
    if (!credential)
      out("  No key given: add it to .env later, then run `botos up`.");
  } else {
    ollamaUrl = await prompter.ask(
      "Ollama URL, as the BotOS container reaches it",
      start.ollamaUrl ?? DEFAULT_OLLAMA_URL,
    );
  }

  const model = await prompter.ask(
    "Model id (blank for the provider's default)",
    sameProvider ? start.model : undefined,
  );

  const where = await prompter.choose(
    "Where does this BotOS run?",
    [
      "This machine only — http://127.0.0.1, one administrator, no sign-in",
      "A server with a public domain — HTTPS via Caddy, Google sign-in",
    ],
    start.domain ? 1 : 0,
  );

  let domain: string | undefined;
  let googleClientId = start.googleClientId;
  let googleClientSecret = start.googleClientSecret;
  if (where === 1) {
    for (;;) {
      try {
        domain = normalizeDomain(
          await prompter.ask("Domain (DNS must point here)", start.domain),
        );
        if (domain) break;
      } catch (error) {
        out(`  ${(error as Error).message}`);
      }
    }
    out(
      `  Google sign-in: create an OAuth client with redirect URI https://${domain}/api/auth/callback/google`,
    );
    googleClientId =
      (await prompter.ask(
        "Google OAuth client id (blank to add later)",
        googleClientId,
      )) || undefined;
    if (googleClientId) {
      const secret = await prompter.secret(
        googleClientSecret
          ? "Google OAuth client secret — Enter keeps the current one"
          : "Google OAuth client secret",
      );
      googleClientSecret = secret || googleClientSecret;
    }
  }

  let port = start.port;
  for (;;) {
    try {
      port = parsePort(
        await prompter.ask("Local port for BotOS", String(start.port)),
      );
      break;
    } catch (error) {
      out(`  ${(error as Error).message}`);
    }
  }

  const withComputer = await prompter.confirm(
    "Add an agent computer (a browser and shell your Bots can use)?",
    start.withComputer,
  );

  return validateSetupConfig({
    ...start,
    provider,
    credential,
    ollamaUrl: provider === "ollama" ? ollamaUrl : undefined,
    model: model || undefined,
    domain,
    googleClientId,
    googleClientSecret,
    port,
    withComputer,
  });
}

export interface WrittenSetup {
  config: SetupConfig;
  files: string[];
}

/** Writes `.env` (0600), `compose.yaml` and, with a domain, `Caddyfile`. */
export function writeSetup(
  config: SetupConfig,
  cliVersion: string,
  now = new Date(),
): WrittenSetup {
  mkdirSync(config.home, { recursive: true, mode: 0o700 });
  const { envPath, composePath, caddyfilePath } = stackPaths(config.home);
  const secrets = resolveSecrets(readEnvFile(envPath));
  writePrivateFile(envPath, renderEnv(config, secrets, now));
  writeFileSync(composePath, renderCompose(config, cliVersion), {
    mode: 0o644,
  });
  const files = [envPath, composePath];
  if (config.domain) {
    writeFileSync(caddyfilePath, renderCaddyfile(config.domain), {
      mode: 0o644,
    });
    files.push(caddyfilePath);
  }
  return { config, files };
}

export async function setup(
  args: ParsedArgs,
  runtime: Runtime,
  options: { version: string; prompter?: () => Prompter },
): Promise<void> {
  const home = resolveHome(args.values.home, runtime.env);
  const { envPath } = stackPaths(home);
  const existing = readEnvFile(envPath);
  const interactive =
    !args.flags.yes && runtime.interactive && options.prompter !== undefined;

  let config = configFromArgs(args, runtime, existing, home);
  let start = args.flags.start;

  const docker = await runtime.run("docker", ["compose", "version", "--short"]);
  const dockerReady = docker.code === 0;
  if (!dockerReady) {
    runtime.err(
      "! Docker with Compose v2 was not found. BotOS runs in Docker: install Docker Desktop or Docker Engine, then run `botos up`.",
    );
  }

  if (interactive && options.prompter) {
    const prompter = options.prompter();
    try {
      config = await runWizard(config, prompter, runtime.out);
      if (start === undefined)
        start = await prompter.confirm("Start BotOS now?", dockerReady);
    } finally {
      prompter.close();
    }
  }

  const { files } = writeSetup(config, options.version);
  const spec = PROVIDERS[config.provider];

  runtime.out("");
  runtime.out(
    `✔ Wrote ${files[0]} (mode 600, secrets generated and kept private)`,
  );
  for (const file of files.slice(1)) runtime.out(`✔ Wrote ${file}`);
  runtime.out(`  Provider: ${spec.label}`);
  if (spec.credentialKey) {
    runtime.out(
      `  Credential: ${config.credential ? `${spec.credentialKey} configured` : `${spec.credentialKey} missing — add it to ${envPath}`}`,
    );
  } else {
    runtime.out(`  Ollama: ${config.ollamaUrl}`);
  }
  if (config.model) runtime.out(`  Model: ${config.model}`);
  runtime.out(`  Address: ${publicUrl(config)}`);
  if (config.withComputer) runtime.out("  Agent computer: on");
  if (config.source) runtime.out(`  Images: built from ${config.source}`);

  const blocked = config.domain && !hasSignIn(config);
  if (blocked) {
    runtime.out("");
    runtime.out(
      `! ${config.domain} needs a sign-in provider before BotOS will start. Fill in the GOOGLE_OAUTH_* lines in ${envPath}, uncomment the access block, then run \`botos up\`.`,
    );
  }

  if (start === false || blocked) {
    if (!blocked) runtime.out("\nNext: `botos up`");
    return;
  }
  if (!dockerReady) {
    throw new CliError(
      "Not starting: Docker is not available. Install it, then run `botos up`.",
    );
  }
  runtime.out("");
  await up({ ...args, values: { ...args.values, home } }, runtime);
}
