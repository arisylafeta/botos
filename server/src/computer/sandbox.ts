/** Per-person and per-isolated-Bot computers backed by `agents.x-k8s.io/v1beta1` Sandboxes. */
import {
  type ComputerKey,
  type ComputerSeat,
  computerKeyText,
} from "./computer-key";
import { ownComputerToken } from "./computer-token";
import type {
  ComputerLocation,
  ComputerProvider,
  ComputerTarget,
  ComputerUpdate,
} from "./provider-types";
import {
  createSandboxK8sClient,
  desiredSandbox,
  type SandboxProviderOptions,
  stillStarting,
  within,
} from "./sandbox-k8s";
import {
  holdsToken,
  imagesOf,
  inClusterConfig,
  isReady,
  isSuspended,
  keyOfSandbox,
  podTemplateFor,
  readSandboxTemplate,
  type Sandbox,
  SandboxError,
  sandboxNameFor,
  suspendSettled,
} from "./sandbox-template";
import type { ComputerStatus } from "./schema";

export {
  imagesOf,
  inClusterConfig,
  podTemplateFor,
  readSandboxTemplate,
  SandboxError,
  type SandboxProviderOptions,
  sandboxNameFor,
};

export function createSandboxComputerProvider(
  options: SandboxProviderOptions,
): ComputerProvider & {
  update(key: ComputerKey): Promise<ComputerUpdate>;
  restarting(key: ComputerKey): Promise<void> | undefined;
} {
  const k8s = createSandboxK8sClient(options);
  const lastRestart = new Map<string, Promise<void>>();

  const tokenOf = (key: ComputerKey) =>
    options.computerToken
      ? ownComputerToken(options.computerToken, key)
      : undefined;

  const templateFor = (key: ComputerKey) =>
    podTemplateFor(options.template.podTemplate, key, tokenOf(key));

  function holdsOwnToken(sandbox: Sandbox, key: ComputerKey): boolean {
    const token = tokenOf(key);
    return token === undefined || holdsToken(sandbox.spec?.podTemplate, token);
  }

  function isOutOfDate(sandbox: Sandbox, key: ComputerKey): boolean {
    return (
      imagesOf(sandbox.spec?.podTemplate) !==
        imagesOf(options.template.podTemplate) || !holdsOwnToken(sandbox, key)
    );
  }

  const replaceTemplate = (
    key: ComputerKey,
    operatingMode: "Running" | "Suspended",
  ) => k8s.replaceTemplate(key, templateFor(key), operatingMode);

  /** Waits for old pod suspension after template swap, then resumes and waits for readiness. */
  function restart(
    key: ComputerKey,
    generation: number | undefined,
  ): Promise<void> {
    const id = computerKeyText(key);
    const restarted = (async () => {
      if (!(await k8s.waitForSuspended(key, generation))) {
        throw new SandboxError(
          `The computer for ${computerKeyText(key)} did not stop within ${Math.round(k8s.resumeTimeoutMs / 1000)}s to take its new image.`,
        );
      }
      if (!(await k8s.read(key))) return;
      await k8s.call(`/${sandboxNameFor(key)}`, {
        method: "PATCH",
        contentType: "application/merge-patch+json",
        body: JSON.stringify({ spec: { operatingMode: "Running" } }),
      });
      await k8s.waitForReady(key);
    })();
    lastRestart.set(id, restarted);
    restarted
      .catch((error: unknown) => {
        console.error(
          JSON.stringify({
            type: "computer-sandbox-update-resume-failed",
            computer: id,
            reason: error instanceof Error ? error.message : String(error),
            note: "The computer is on its new image and suspended; the next action wakes it.",
          }),
        );
      })
      .finally(() => {
        if (lastRestart.get(id) === restarted) lastRestart.delete(id);
      });
    return restarted;
  }

  return {
    name: "sandbox",
    isolation: "per-person",
    tokenFor: (key, deploymentToken) => ownComputerToken(deploymentToken, key),

    async locate(seat: ComputerSeat): Promise<string> {
      const key = seat.key;
      const deadline = Date.now() + k8s.locateWaitMs;
      const left = () => Math.max(0, deadline - Date.now());
      const pending = lastRestart.get(computerKeyText(key));
      if (pending) await within(key, pending, left());
      const existing = await k8s.read(key);
      if (!existing) {
        await k8s.call("", {
          method: "POST",
          contentType: "application/json",
          body: JSON.stringify(
            desiredSandbox(
              options.namespace,
              options.template,
              key,
              templateFor(key),
            ),
          ),
        });
      } else if (isSuspended(existing)) {
        if (
          !suspendSettled(existing) &&
          !(await k8s.waitForSuspended(
            key,
            existing.metadata?.generation,
            left(),
          ))
        ) {
          stillStarting(key, k8s.locateWaitMs);
        }
        if (isOutOfDate(existing, key)) {
          await replaceTemplate(key, "Running");
          console.info(
            JSON.stringify({
              type: "computer-sandbox-updated",
              computer: computerKeyText(key),
              reason: holdsOwnToken(existing, key)
                ? "it was woken, and its image differed from the current one"
                : "it was woken, and it held a token other than its own",
              from: imagesOf(existing.spec?.podTemplate),
              to: imagesOf(options.template.podTemplate),
            }),
          );
        } else {
          await k8s.call(`/${sandboxNameFor(key)}`, {
            method: "PATCH",
            contentType: "application/merge-patch+json",
            body: JSON.stringify({ spec: { operatingMode: "Running" } }),
          });
        }
      } else if (!holdsOwnToken(existing, key)) {
        const patched = await replaceTemplate(key, "Suspended");
        console.info(
          JSON.stringify({
            type: "computer-sandbox-updated",
            computer: computerKeyText(key),
            reason: "it held a token other than its own",
          }),
        );
        await within(key, restart(key, patched?.metadata?.generation), left());
      }

      const ready = await k8s.waitForReady(key, left());
      const fqdn = ready.status?.serviceFQDN;
      if (!fqdn) {
        throw new SandboxError(
          `The computer for ${computerKeyText(key)} is ready but reported no address, so it cannot be reached.`,
        );
      }
      return `http://${fqdn}:4100`;
    },

    async status(seat: ComputerSeat): Promise<ComputerStatus> {
      const botId = seat.botId;
      try {
        const sandbox = await k8s.read(seat.key);
        if (!sandbox || isSuspended(sandbox)) return { botId, state: "absent" };
        if (isReady(sandbox)) return { botId, state: "ready" };
        return { botId, state: "starting" };
      } catch (error) {
        return {
          botId,
          state: "unreachable",
          reason:
            error instanceof Error && error.message.length > 0
              ? error.message
              : "The cluster could not be asked about this computer.",
        };
      }
    },

    async stop(target: ComputerTarget): Promise<{ wasRunning: boolean }> {
      const sandbox = await k8s.read(target.key);
      if (!sandbox || isSuspended(sandbox)) return { wasRunning: false };
      await k8s.call(`/${sandboxNameFor(target.key)}`, {
        method: "PATCH",
        contentType: "application/merge-patch+json",
        body: JSON.stringify({ spec: { operatingMode: "Suspended" } }),
      });
      return { wasRunning: true };
    },

    async reset(target: ComputerTarget): Promise<{ cleared: boolean }> {
      const sandbox = await k8s.read(target.key);
      if (!sandbox) return { cleared: false };
      await k8s.call(`/${sandboxNameFor(target.key)}`, { method: "DELETE" });
      return { cleared: true };
    },

    async update(key: ComputerKey) {
      const sandbox = await k8s.read(key);
      if (!sandbox) return { updated: false, wasRunning: false };
      const from = imagesOf(sandbox.spec?.podTemplate);
      const to = imagesOf(options.template.podTemplate);
      if (!isOutOfDate(sandbox, key)) {
        return { updated: false, wasRunning: !isSuspended(sandbox), from, to };
      }
      if (isSuspended(sandbox)) {
        await replaceTemplate(key, "Suspended");
        return { updated: true, wasRunning: false, from, to };
      }
      const patched = await replaceTemplate(key, "Suspended");
      void restart(key, patched?.metadata?.generation).catch(() => undefined);
      return { updated: true, wasRunning: true, from, to };
    },

    restarting(key: ComputerKey): Promise<void> | undefined {
      return lastRestart.get(computerKeyText(key));
    },

    async list(): Promise<ComputerLocation[]> {
      const body = (await k8s.call("")) as { items?: Sandbox[] } | undefined;
      return (body?.items ?? []).map((sandbox) => ({
        key: keyOfSandbox(sandbox),
        status:
          isSuspended(sandbox) || !isReady(sandbox) ? "stopped" : "running",
        updateAvailable: isOutOfDate(sandbox, keyOfSandbox(sandbox)),
        url: sandbox.status?.serviceFQDN
          ? `http://${sandbox.status.serviceFQDN}:4100`
          : "",
        ...(sandbox.metadata?.creationTimestamp
          ? { startedAt: sandbox.metadata.creationTimestamp }
          : {}),
      }));
    },

    async sessionOf(seat: ComputerSeat): Promise<string | undefined> {
      const sandbox = await k8s.read(seat.key);
      if (!sandbox || isSuspended(sandbox)) return undefined;
      const ready = sandbox.status?.conditions?.find(
        (condition) => condition.type === "Ready",
      );
      return ready?.status === "True" ? ready.lastTransitionTime : undefined;
    },
  };
}
