import { createRequire } from "node:module";
import path from "node:path";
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

let cachedCtor: ComposioConstructor | null = null;

/** Lazily load the optional `@composio/core` peer dependency on first client instantiation. */
function loadComposioCtor(): ComposioConstructor {
  if (cachedCtor !== null) return cachedCtor;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const serverDir = path.resolve(here, "../../../server");
  const req = createRequire(import.meta.url);
  for (const baseDir of [here, serverDir]) {
    try {
      const target = Bun.resolveSync("@composio/core", baseDir);
      const mod = req(target) as { Composio?: ComposioConstructor };
      if (typeof mod.Composio === "function") {
        cachedCtor = mod.Composio;
        return cachedCtor;
      }
    } catch {
      // Optional peerDependency may reside in the host workspace or be omitted.
    }
  }
  throw new Error(
    'Optional peer dependency "@composio/core" is not installed. Install @composio/core to enable the Composio extension.',
  );
}

export function instantiateComposio(
  options: ComposioSdkOptions,
): ComposioSdkInstance {
  const Ctor = loadComposioCtor();
  return new Ctor(options);
}
