import type { ComputerConfig } from "../config";
import {
  type ComputerKey,
  type ComputerSeat,
  computerKeyText,
} from "./computer-key";
import { ownComputerToken } from "./computer-token";
import {
  type ComputerLocation,
  type ComputerProvider,
  type ComputerTarget,
  type ComputerUpdate,
  describeComputerIsolation,
  type IsolationDescription,
  ProviderError,
  sharedSeatHeaders,
} from "./provider-types";
import {
  createSandboxComputerProvider,
  inClusterConfig,
  readSandboxTemplate,
} from "./sandbox";
import type { ComputerStatus } from "./schema";
import {
  createDockerSupervisorProvider,
  type SupervisorOptions,
} from "./supervisor";

export {
  type ComputerLocation,
  type ComputerProvider,
  type ComputerTarget,
  type ComputerUpdate,
  describeComputerIsolation,
  type IsolationDescription,
  ProviderError,
  sharedSeatHeaders,
};

export type SharedComputerProviderOptions = {
  baseUrl: string;
  token?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

type SharedComputerEntry = {
  seat?: string;
  botId: string;
  personId?: string;
  running?: boolean;
  status?: string;
  url?: string;
  startedAt?: string | null;
  egress?: string | null;
};

/** Provider adapter backing all Bots on one shared computer with per-seat headers. */
export function createSharedComputerProvider(
  options: SharedComputerProviderOptions,
): ComputerProvider {
  const base = options.baseUrl.replace(/\/$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 45_000;
  const carried = new Set<string>();

  function headers(seat?: {
    botId: string;
    key: ComputerKey;
  }): Record<string, string> {
    return {
      ...(seat ? sharedSeatHeaders(seat) : {}),
      ...(options.token ? { "x-openbot-computer-token": options.token } : {}),
    };
  }

  async function call(
    path: string,
    method: "GET" | "POST",
    seat?: { botId: string; key: ComputerKey },
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: headers(seat),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new ProviderError(
        `The shared computer at ${base} could not be reached (${error instanceof Error ? error.message : String(error)}).`,
      );
    }

    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    if (!response.ok) {
      throw new ProviderError(
        body?.error ?? `The shared computer answered ${response.status}.`,
      );
    }
    return body;
  }

  async function list(): Promise<ComputerLocation[]> {
    const body = (await call("/computers", "GET")) as {
      computers?: SharedComputerEntry[];
    };
    return (body?.computers ?? []).map((computer) => ({
      key: computer.personId
        ? { kind: "person" as const, personId: computer.personId }
        : { kind: "bot" as const, botId: computer.botId },
      botId: computer.botId,
      status:
        computer.status === "running" || computer.running === true
          ? "running"
          : "stopped",
      url: computer.url ?? base,
      ...(computer.startedAt ? { startedAt: computer.startedAt } : {}),
      ...(computer.egress !== undefined ? { egress: computer.egress } : {}),
    }));
  }

  async function seatsOf(
    target: ComputerTarget,
  ): Promise<{ botId: string; key: ComputerKey }[]> {
    if (target.botId) return [{ botId: target.botId, key: target.key }];
    const wanted = computerKeyText(target.key);
    return (await list())
      .filter((seat) => seat.botId && computerKeyText(seat.key) === wanted)
      .map((seat) => ({ botId: seat.botId as string, key: seat.key }));
  }

  return {
    name: "shared",
    isolation: "shared",

    async locate(seat: ComputerSeat): Promise<string> {
      if (seat.inheritsProfile && seat.key.kind === "person") {
        const id = `${computerKeyText(seat.key)}/${seat.botId}`;
        if (!carried.has(id)) {
          try {
            const body = (await call(
              "/computers/carry-over",
              "POST",
              seat,
            )) as { outcome?: string } | null;
            carried.add(id);
            if (body?.outcome === "moved") {
              console.info(
                JSON.stringify({
                  type: "computer-profile-carried-over",
                  bot: seat.botId,
                  person: seat.key.personId,
                  outcome: body.outcome,
                }),
              );
            }
          } catch (error) {
            console.warn(
              JSON.stringify({
                type: "computer-profile-carry-over-failed",
                bot: seat.botId,
                person: seat.key.personId,
                error: error instanceof Error ? error.message : String(error),
              }),
            );
          }
        }
      }
      return options.baseUrl;
    },

    /** Live run ID from the shared computer (uncached; returns undefined when unreachable). */
    async sessionOf(seat: ComputerSeat): Promise<string | undefined> {
      try {
        const body = (await call("/run", "GET", seat)) as {
          run?: unknown;
        } | null;
        return typeof body?.run === "string" && body.run.length > 0
          ? body.run
          : undefined;
      } catch {
        return undefined;
      }
    },

    async status(seat: ComputerSeat): Promise<ComputerStatus> {
      try {
        await call("/health", "GET", seat);
        return { botId: seat.botId, state: "ready" };
      } catch (error) {
        return {
          botId: seat.botId,
          state: "unreachable",
          reason:
            error instanceof Error && error.message.length > 0
              ? error.message
              : "Unknown failure.",
        };
      }
    },

    async stop(target: ComputerTarget): Promise<{ wasRunning: boolean }> {
      let wasRunning = false;
      for (const seat of await seatsOf(target)) {
        const body = (await call("/computers/stop", "POST", seat)) as {
          wasRunning?: boolean;
          stopped?: boolean;
        } | null;
        wasRunning ||= body?.wasRunning ?? body?.stopped ?? false;
      }
      return { wasRunning };
    },

    async reset(target: ComputerTarget): Promise<{ cleared: boolean }> {
      let cleared = false;
      for (const seat of await seatsOf(target)) {
        const body = (await call("/computers/reset", "POST", seat)) as {
          cleared?: boolean;
          reset?: boolean;
        } | null;
        cleared ||= body?.cleared ?? body?.reset ?? false;
      }
      return { cleared };
    },

    list,
  };
}

/** Build the computer provider selected by deployment configuration. */
export function createComputerProvider(
  config: ComputerConfig,
): ComputerProvider {
  switch (config.provider) {
    case "docker": {
      const options: SupervisorOptions = {
        baseUrl: config.baseUrl,
        ...(config.supervisorToken ? { token: config.supervisorToken } : {}),
      };
      return createDockerSupervisorProvider(options);
    }
    case "shared":
      return createSharedComputerProvider({
        baseUrl: config.baseUrl,
        ...(config.token ? { token: config.token } : {}),
      });
    case "sandbox":
      return createLazySandboxProvider(config);
  }
}

/** Lazily initializes the Kubernetes sandbox provider on first use (clearing cache on failure). */
function createLazySandboxProvider(
  config: Extract<ComputerConfig, { provider: "sandbox" }>,
): ComputerProvider {
  let built: Promise<ComputerProvider> | undefined;

  const provider = async (): Promise<ComputerProvider> => {
    built ??= (async () => {
      const [cluster, template] = await Promise.all([
        inClusterConfig(),
        readSandboxTemplate(config.templateFile),
      ]);
      return createSandboxComputerProvider({
        namespace: config.namespace,
        idleAfterMs: config.idleAfterMs,
        template,
        apiServer: cluster.apiServer,
        token: cluster.token,
        ca: cluster.ca,
        ...(config.token ? { computerToken: config.token } : {}),
      });
    })().catch((error: unknown) => {
      built = undefined;
      throw error;
    });
    return built;
  };

  return {
    name: "sandbox",
    isolation: "per-person",
    locate: async (seat) => (await provider()).locate(seat),
    status: async (seat) => (await provider()).status(seat),
    stop: async (target) => (await provider()).stop(target),
    reset: async (target) => (await provider()).reset(target),
    list: async () => (await provider()).list(),
    update: async (key) => {
      const built = await provider();
      if (!built.update)
        throw new Error("The sandbox computer provider cannot update.");
      return built.update(key);
    },
    sessionOf: async (seat) => (await provider()).sessionOf?.(seat),
    tokenFor: (key, deploymentToken) => ownComputerToken(deploymentToken, key),
  };
}
