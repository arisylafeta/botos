import { fileURLToPath } from "node:url";
import type { ComposioVendor } from "./client/model";

export type ComposioSdkOptions = {
  apiKey: string;
  allowTracking: boolean;
  disableVersionCheck: boolean;
};

type ComposioSdkClient = {
  tools: { list: ComposioVendor["tools"]["list"] };
  toolkits: ComposioVendor["toolkits"];
  authConfigs: { delete: ComposioVendor["authConfigs"]["delete"] };
  connectedAccounts: {
    create: ComposioVendor["connectedAccounts"]["create"];
    delete: ComposioVendor["connectedAccounts"]["delete"];
  };
};

export type ComposioSdkInstance = {
  getClient(): ComposioSdkClient;
  tools: {
    getRawComposioToolBySlug: ComposioVendor["tools"]["getRawComposioToolBySlug"];
    execute: ComposioVendor["tools"]["execute"];
  };
  authConfigs: {
    list: ComposioVendor["authConfigs"]["list"];
    create: ComposioVendor["authConfigs"]["create"];
  };
  connectedAccounts: {
    list: ComposioVendor["connectedAccounts"]["list"];
    link: ComposioVendor["connectedAccounts"]["link"];
  };
};

type ComposioConstructor = new (
  options: ComposioSdkOptions,
) => ComposioSdkInstance;

function resolveComposioEntry(): string | null {
  const candidates = [
    import.meta.dir,
    fileURLToPath(new URL("../../../server/src/index.ts", import.meta.url)),
  ];
  for (const from of candidates) {
    try {
      return Bun.resolveSync("@composio/core", from);
    } catch {
      // Optional peerDependency may reside in the host workspace or be omitted.
    }
  }
  return null;
}

let cachedCtor: ComposioConstructor | null = null;
const entry = resolveComposioEntry();
if (entry !== null) {
  const mod = (await import(entry)) as { Composio?: ComposioConstructor };
  if (typeof mod.Composio === "function") {
    cachedCtor = mod.Composio;
  }
}

export function instantiateComposio(
  options: ComposioSdkOptions,
): ComposioSdkInstance {
  if (cachedCtor === null) {
    throw new Error(
      'Optional peer dependency "@composio/core" is not installed. Install @composio/core to enable the Composio extension.',
    );
  }
  return new cachedCtor(options);
}
