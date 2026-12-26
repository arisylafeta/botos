import { ComputerStillStartingError } from "./client";
import { type ComputerKey, computerKeyText } from "./computer-key";
import {
  isReady,
  SANDBOX_GROUP,
  SANDBOX_VERSION,
  type Sandbox,
  SandboxError,
  sandboxNameFor,
} from "./sandbox-template";

export type SandboxProviderOptions = {
  namespace: string;
  template: Record<string, unknown>;
  idleAfterMs: number;
  apiServer?: string;
  /** Static bearer token or rotating token reader for projected service-account tokens. */
  token?: string | (() => Promise<string>);
  ca?: string;
  fetchImpl?: typeof fetch;
  /** Deployment `COMPUTER_TOKEN` used to derive each Sandbox's own token (never written directly). */
  computerToken?: string;
  resumeTimeoutMs?: number;
  /** Max `locate()` wait before returning still-starting (kept under 60s LB idle timeouts). */
  locateWaitMs?: number;
};

export const LOCATE_WAIT_MS = 45_000;

export function stillStarting(key: ComputerKey, waitedMs: number): never {
  console.warn(
    JSON.stringify({
      type: "computer-sandbox-still-starting",
      computer: computerKeyText(key),
      waitedMs,
    }),
  );
  throw new ComputerStillStartingError();
}

export async function within<T>(
  key: ComputerKey,
  work: Promise<T>,
  budgetMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), budgetMs);
  });
  try {
    const outcome = await Promise.race([work, late]);
    if (outcome === "late") return stillStarting(key, budgetMs);
    return outcome as T;
  } finally {
    clearTimeout(timer);
  }
}

/** Desired Kubernetes `Sandbox` CRD payload for initial creation. */
export function desiredSandbox(
  namespace: string,
  template: Record<string, unknown>,
  key: ComputerKey,
  podTemplate: unknown,
): Record<string, unknown> {
  return {
    apiVersion: `${SANDBOX_GROUP}/${SANDBOX_VERSION}`,
    kind: "Sandbox",
    metadata: {
      name: sandboxNameFor(key),
      namespace,
      labels: {
        "app.kubernetes.io/managed-by": "openbot",
        "openbot.dev/component": "computer",
      },
      annotations:
        key.kind === "person"
          ? {
              "openbot.dev/person-id": key.personId,
              "openbot.dev/computer": computerKeyText(key),
            }
          : {
              "openbot.dev/bot-id": key.botId,
              "openbot.dev/computer": computerKeyText(key),
            },
    },
    spec: {
      operatingMode: "Running",
      ...template,
      podTemplate,
    },
  };
}

/** Low-level HTTP and polling client for the Kubernetes `Sandbox` CRD API. */
export function createSandboxK8sClient(options: SandboxProviderOptions) {
  const doFetch = options.fetchImpl ?? fetch;
  const resumeTimeoutMs = options.resumeTimeoutMs ?? 120_000;
  const locateWaitMs = Math.min(
    resumeTimeoutMs,
    options.locateWaitMs ?? LOCATE_WAIT_MS,
  );
  const base = () =>
    `${options.apiServer}/apis/${SANDBOX_GROUP}/${SANDBOX_VERSION}/namespaces/${options.namespace}/sandboxes`;

  async function call(
    path: string,
    init: RequestInit & { contentType?: string } = {},
  ): Promise<unknown> {
    const { contentType, ...rest } = init;
    const token =
      typeof options.token === "function"
        ? await options.token()
        : options.token;
    const response = await doFetch(`${base()}${path}`, {
      ...rest,
      ...(options.ca ? { tls: { ca: options.ca } } : {}),
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(contentType ? { "content-type": contentType } : {}),
        accept: "application/json",
        ...(rest.headers ?? {}),
      },
    } as RequestInit);
    if (response.status === 404) return undefined;
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new SandboxError(
        `The cluster refused a sandbox request (${response.status}): ${body.slice(0, 300)}`,
      );
    }
    return response.json();
  }

  const read = (key: ComputerKey) =>
    call(`/${sandboxNameFor(key)}`) as Promise<Sandbox | undefined>;

  /** JSON-patches `/spec/podTemplate` whole (dropping removed fields) and `/spec/operatingMode`. */
  async function replaceTemplate(
    key: ComputerKey,
    podTemplate: unknown,
    operatingMode: "Running" | "Suspended",
  ): Promise<Sandbox | undefined> {
    return (await call(`/${sandboxNameFor(key)}`, {
      method: "PATCH",
      contentType: "application/json-patch+json",
      body: JSON.stringify([
        { op: "replace", path: "/spec/podTemplate", value: podTemplate },
        { op: "add", path: "/spec/operatingMode", value: operatingMode },
      ]),
    })) as Sandbox | undefined;
  }

  async function waitForReady(
    key: ComputerKey,
    budgetMs: number = resumeTimeoutMs,
  ): Promise<Sandbox> {
    const deadline = Date.now() + budgetMs;
    for (;;) {
      const sandbox = await read(key);
      if (sandbox && isReady(sandbox) && sandbox.status?.serviceFQDN) {
        return sandbox;
      }
      if (Date.now() >= deadline) stillStarting(key, budgetMs);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  /** Polls until `Suspended=True` at or after `generation` (ignoring stale prior conditions). */
  async function waitForSuspended(
    key: ComputerKey,
    generation: number | undefined,
    budgetMs: number = resumeTimeoutMs,
  ): Promise<boolean> {
    const deadline = Date.now() + budgetMs;
    for (;;) {
      const sandbox = await read(key);
      if (!sandbox) return true;
      const suspended = sandbox.status?.conditions?.find(
        (condition) => condition.type === "Suspended",
      );
      if (
        suspended?.status === "True" &&
        (generation === undefined ||
          (suspended.observedGeneration ?? 0) >= generation)
      ) {
        return true;
      }
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  return {
    resumeTimeoutMs,
    locateWaitMs,
    call,
    read,
    replaceTemplate,
    waitForReady,
    waitForSuspended,
  };
}
