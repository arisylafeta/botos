/**
 * Supabots Composition Root (`server/src/bootstrap.ts`).
 *
 * Outermost runtime root (0 incoming edges from any domain/boot/route/transport module;
 * invoked solely by the thin `server/src/index.ts` entrypoint). Composes the linear
 * boot pipeline, starts declarative `ServerModule` sweeps, opens the HTTP/WebSocket
 * front door on `config.bindHost`, and tears down every resource on SIGINT/SIGTERM.
 */
import { fixSettings } from "./admin/settings-store";
import { DEV_ACTOR } from "./auth/dev-actor";
import { type ServerModule, startServerModules } from "./boot/module";
import { wireAgentResolver } from "./boot/wire-agent-resolver";
import { assembleBootApp } from "./boot/wire-app-assembly";
import { createBootBindings } from "./boot/wire-bindings";
import { wireCoreServices } from "./boot/wire-core";
import { wireDomainEngines } from "./boot/wire-engines";
import { wireGovernanceServices } from "./boot/wire-governance";
import { wireModelsAndMemory } from "./boot/wire-models-memory";
import { wirePluginsAndTriggers } from "./boot/wire-plugins";
import { buildRuntimeSweeps } from "./boot/wire-sweeps";
import { wireTurnRuntime } from "./boot/wire-turn-runtime";
import { wireWorkersAndControls } from "./boot/wire-workers";
import { loadConfig } from "./config";
import { setEdition } from "./edition";
import { startHttpServer } from "./http-server";
import { initLangfuseTelemetry, shutdownLangfuse } from "./telemetry/langfuse";

export async function bootServer(): Promise<void> {
  const config = loadConfig();
  if (config.loopbackDev?.banner) {
    console.warn(config.loopbackDev.banner);
  }
  initLangfuseTelemetry();
  setEdition(config.edition);
  if (config.singleUser) {
    fixSettings({ modelAllowlist: { enabled: false, models: [] } });
  }

  process.on("unhandledRejection", (reason) => {
    console.error(
      JSON.stringify({
        type: "unhandled-rejection",
        message: reason instanceof Error ? reason.message : String(reason),
        code:
          reason && typeof reason === "object" && "code" in reason
            ? String((reason as { code: unknown }).code)
            : undefined,
        note: "The server kept running. A remote agent's connection failing must not stop everyone else.",
      }),
    );
  });

  const bindings = createBootBindings();
  const core = await wireCoreServices(config, bindings);
  const gov = wireGovernanceServices(config, core, bindings);
  const plugins = await wirePluginsAndTriggers(config, core, gov, bindings);
  const mm = await wireModelsAndMemory(config, core, gov, plugins, bindings);
  const rt = wireTurnRuntime(config, core, gov, plugins, mm, bindings);
  const resolver = wireAgentResolver(
    config,
    core,
    gov,
    plugins,
    mm,
    rt,
    bindings,
  );
  const engines = wireDomainEngines(
    config,
    core,
    gov,
    plugins,
    mm,
    rt,
    bindings,
  );
  const workers = await wireWorkersAndControls(
    config,
    core,
    gov,
    plugins,
    mm,
    rt,
    resolver,
    engines,
    bindings,
  );
  const sweeps = buildRuntimeSweeps(
    config,
    core,
    gov,
    plugins,
    mm,
    rt,
    engines,
    workers,
    bindings,
  );
  const app = assembleBootApp(
    config,
    core,
    gov,
    plugins,
    mm,
    rt,
    resolver,
    engines,
    workers,
    bindings,
  );

  const lifecycleModule: ServerModule = {
    name: "runtime-lifecycle",
    sweeps,
    stop: async () => {
      mm.fauxDemoProvider?.unregister();
      mm.webProviderOAuth.dispose();
      workers.backgroundAgentRunners.stop();
      await Promise.allSettled([
        shutdownLangfuse(),
        core.channelActivityListener.stop(),
        core.policyListener.stop(),
        workers.workOfferedListener?.stop() ?? Promise.resolve(),
        workers.bgWorkOfferedListener?.stop() ?? Promise.resolve(),
        rt.backgroundAgentRuntime.disposeAll(),
        rt.backgroundAgentMcp.close(),
        Promise.resolve(gov.retentionSweeps.stop()),
      ]);
    },
  };
  const started = await startServerModules([lifecycleModule]);

  const httpServer = startHttpServer({
    port: config.port,
    hostname: config.bindHost,
    config,
    resolveRequestActor: core.resolveRequestActor,
    agentProfileStore: core.agentProfileStore,
    computerGateway: gov.computerGateway,
    app,
  });

  if (config.singleUser && !config.loopbackDev?.enabled) {
    console.warn(
      "No identity provider is configured, so every request is treated as " +
        `${DEV_ACTOR.email} (administrator). Configure GOOGLE_OAUTH_*, ` +
        "MICROSOFT_OAUTH_* or OKTA_OAUTH_* before anybody else can reach this.",
    );
  }

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void Promise.allSettled([started.stop(), httpServer.stop()]).finally(() =>
        process.exit(0),
      );
    });
  }

  console.info(
    `Supabots server listening on http://${config.bindHost}:${config.port}`,
  );
}
