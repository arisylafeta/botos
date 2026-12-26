import { readFile } from "node:fs/promises";
import type { ComputerKey } from "./computer-key";

const SERVICE_ACCOUNT = "/var/run/secrets/kubernetes.io/serviceaccount";
export const SANDBOX_GROUP = "agents.x-k8s.io";
export const SANDBOX_VERSION = "v1beta1";

export class SandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxError";
  }
}

export type Sandbox = {
  metadata?: { name?: string; creationTimestamp?: string; generation?: number };
  spec?: {
    operatingMode?: "Running" | "Suspended";
    podTemplate?: PodTemplate;
  };
  status?: {
    serviceFQDN?: string;
    conditions?: {
      type?: string;
      status?: string;
      reason?: string;
      observedGeneration?: number;
      lastTransitionTime?: string;
    }[];
    podIPs?: string[];
    nodeName?: string;
  };
};

export type PodTemplate = {
  spec?: {
    containers?: { name?: string; image?: string }[];
    initContainers?: { name?: string; image?: string }[];
  };
};

/** Comparable string of container/initContainer images for upgrade detection. */
export function imagesOf(podTemplate: unknown): string {
  const spec = (podTemplate as PodTemplate | undefined)?.spec;
  const list = (
    kind: string,
    containers: { name?: string; image?: string }[] | undefined,
  ) =>
    (containers ?? []).map(
      (container) => `${kind}/${container.name ?? ""}=${container.image ?? ""}`,
    );
  return [
    ...list("container", spec?.containers),
    ...list("init", spec?.initContainers),
  ]
    .sort()
    .join(",");
}

const COMPUTER_TOKEN = "COMPUTER_TOKEN";

/** Cuts a per-computer pod template with isolated/person env vars and its own derived token. */
export function podTemplateFor(
  podTemplate: unknown,
  key: ComputerKey,
  token?: string,
): unknown {
  const template = podTemplate as
    | { spec?: { containers?: Record<string, unknown>[] } }
    | undefined;
  const containers = template?.spec?.containers;
  if (!template?.spec || !Array.isArray(containers)) return podTemplate;
  const told =
    key.kind === "bot"
      ? [
          { name: "COMPUTER_BOT_ID", value: key.botId },
          { name: "COMPUTER_SEPARATE_WORKSPACES", value: "off" },
        ]
      : [
          { name: "COMPUTER_PERSON_ID", value: key.personId },
          { name: "COMPUTER_SEPARATE_WORKSPACES", value: "on" },
        ];
  return {
    ...template,
    spec: {
      ...template.spec,
      containers: containers.map((container) => {
        const env = Array.isArray(container.env)
          ? (container.env as { name?: unknown }[]).filter(
              (variable) =>
                variable.name !== "COMPUTER_BOT_ID" &&
                variable.name !== "COMPUTER_PERSON_ID" &&
                variable.name !== "COMPUTER_SEPARATE_WORKSPACES" &&
                variable.name !== COMPUTER_TOKEN,
            )
          : [];
        return {
          ...container,
          env: [
            ...env,
            ...told,
            ...(token ? [{ name: COMPUTER_TOKEN, value: token }] : []),
          ],
        };
      }),
    },
  };
}

/** Whether every container holds the computer's own inline `COMPUTER_TOKEN` (not a Secret ref). */
export function holdsToken(podTemplate: unknown, token: string): boolean {
  const containers =
    (podTemplate as { spec?: { containers?: { env?: unknown }[] } } | undefined)
      ?.spec?.containers ?? [];
  return containers.every((container) =>
    (Array.isArray(container.env) ? container.env : []).some(
      (variable: { name?: unknown; value?: unknown; valueFrom?: unknown }) =>
        variable.name === COMPUTER_TOKEN &&
        variable.value === token &&
        variable.valueFrom === undefined,
    ),
  );
}

/** Reads and validates the mounted Sandbox pod template JSON file. */
export async function readSandboxTemplate(
  path: string,
): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    throw new SandboxError(
      `COMPUTER_SANDBOX_TEMPLATE_FILE points at ${path}, which cannot be read. That file is what a Bot's computer is cut from; the chart mounts it when computers.mode is sandbox.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SandboxError(
      `${path} is not valid JSON, so there is nothing to make a computer from.`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new SandboxError(
      `${path} is not valid JSON, so there is nothing to make a computer from.`,
    );
  }
  const podTemplate = (parsed as Record<string, unknown>).podTemplate;
  if (!podTemplate) {
    throw new SandboxError(
      `${path} has no podTemplate, so there is nothing to make a computer from.`,
    );
  }
  return parsed as Record<string, unknown>;
}

const TOKEN_MEMO_MS = 30_000;

/** Reads in-cluster Kubernetes API server config, CA cert, and rotated service-account token. */
export async function inClusterConfig(): Promise<{
  apiServer: string;
  token: () => Promise<string>;
  ca: string;
}> {
  const host = process.env.KUBERNETES_SERVICE_HOST;
  const port = process.env.KUBERNETES_SERVICE_PORT ?? "443";
  if (!host) {
    throw new SandboxError(
      "COMPUTER_PROVIDER=sandbox needs to run inside a cluster: KUBERNETES_SERVICE_HOST is not set, so there is no API server to ask for a Bot's computer.",
    );
  }
  const ca = await readFile(`${SERVICE_ACCOUNT}/ca.crt`, "utf8");
  let cached: { value: string; readAt: number } | undefined;
  const token = async () => {
    if (cached && Date.now() - cached.readAt < TOKEN_MEMO_MS)
      return cached.value;
    const value = (await readFile(`${SERVICE_ACCOUNT}/token`, "utf8")).trim();
    cached = { value, readAt: Date.now() };
    return value;
  };
  await token();
  return { apiServer: `https://${host}:${port}`, token, ca };
}

/** Collision-resistant DNS-safe Kubernetes Sandbox name (`bot-*` or `person-*`). */
export function sandboxNameFor(key: ComputerKey | string): string {
  const resolved: ComputerKey =
    typeof key === "string" ? { kind: "bot", botId: key } : key;
  const id = resolved.kind === "bot" ? resolved.botId : resolved.personId;
  const slug = id
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "");
  let hash = 5381;
  for (let index = 0; index < id.length; index += 1) {
    hash = ((hash << 5) + hash + id.charCodeAt(index)) >>> 0;
  }
  const suffix = hash.toString(36);
  const prefix = resolved.kind === "bot" ? "bot" : "person";
  return `${prefix}-${slug.slice(0, 40) || "unnamed"}-${suffix}`;
}

/** Extracts the owner `ComputerKey` from a Sandbox's annotations. */
export function keyOfSandbox(sandbox: Sandbox): ComputerKey {
  const annotations =
    (sandbox.metadata as { annotations?: Record<string, string> })
      ?.annotations ?? {};
  const person = annotations["openbot.dev/person-id"];
  if (person) return { kind: "person", personId: person };
  return {
    kind: "bot",
    botId: annotations["openbot.dev/bot-id"] ?? sandbox.metadata?.name ?? "",
  };
}

export function conditionOf(
  sandbox: Sandbox,
  type: string,
): string | undefined {
  return sandbox.status?.conditions?.find((c) => c.type === type)?.status;
}

export function isReady(sandbox: Sandbox): boolean {
  return conditionOf(sandbox, "Ready") === "True";
}

export function isSuspended(sandbox: Sandbox): boolean {
  return (
    sandbox.spec?.operatingMode === "Suspended" ||
    conditionOf(sandbox, "Suspended") === "True"
  );
}

/** True when a suspending Sandbox's pod termination has settled at its current generation. */
export function suspendSettled(sandbox: Sandbox): boolean {
  if (sandbox.spec?.operatingMode !== "Suspended") return true;
  const suspended = sandbox.status?.conditions?.find(
    (condition) => condition.type === "Suspended",
  );
  if (!suspended) return true;
  const generation = sandbox.metadata?.generation;
  return (
    suspended.status === "True" &&
    (generation === undefined ||
      (suspended.observedGeneration ?? 0) >= generation)
  );
}
