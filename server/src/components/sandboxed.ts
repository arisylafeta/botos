const RETIRED =
  "Legacy sandboxed components have been retired in favor of Workspace Artifacts (/api/artifacts).";

export type SandboxedRecord = {
  name: string;
  title: string;
  draftDescription: string;
  draftHtml: string;
  draftCss: string;
  draftJsFunctions: string;
  draftArgumentSchema: Record<string, unknown>;
  publishedHtml: string | null;
  publishedCss: string | null;
  publishedJsFunctions: string | null;
  publishedArgumentSchema: Record<string, unknown> | null;
  sampleArguments: Record<string, unknown>;
  revision: number;
  published: boolean;
  publishedAt: string | null;
  authoredBy: string | null;
  hasUnpublishedChanges: boolean;
};
export type PublishedSandboxed = {
  name: string;
  html: string;
  css: string;
  jsFunctions: string;
  argumentSchema: Record<string, unknown>;
};

export class SandboxedNotFoundError extends Error {
  override name = "SandboxedNotFoundError";
  constructor(name: string) {
    super(`No component is called ${name}.`);
  }
}
export class SandboxedNameRefusedError extends Error {
  override name = "SandboxedNameRefusedError";
}
export class SandboxedPublicationRefusedError extends Error {
  override name = "SandboxedPublicationRefusedError";
}

export const SANDBOXED_PREFIX = "custom_";
export const sandboxedNameFor = (s: string) => `${SANDBOXED_PREFIX}${s}`;
const refuse = (): never => {
  throw new SandboxedPublicationRefusedError(RETIRED);
};
const missing = (name: string): never => {
  throw new SandboxedNotFoundError(name);
};

export function createSandboxedStore(_db?: unknown, _audit?: unknown) {
  return {
    list: async (): Promise<SandboxedRecord[]> => [],
    save: async (_input?: unknown): Promise<SandboxedRecord> => refuse(),
    publish: async (_n: string, _b: string): Promise<SandboxedRecord> =>
      refuse(),
    unpublish: async (n: string, _b: string): Promise<void> => missing(n),
    remove: async (n: string, _b: string): Promise<void> => missing(n),
    published: async (): Promise<PublishedSandboxed[]> => [],
  };
}
export type SandboxedStore = ReturnType<typeof createSandboxedStore>;
