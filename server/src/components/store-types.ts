export type ComponentRecord = {
  name: string;
  title: string;
  kind: string;
  draftDescription: string;
  publishedDescription: string | null;
  published: boolean;
  publishedAt: string | null;
  updatedBy: string | null;
  updatedAt: string;
  /** Whether the draft says something the published version does not. */
  hasUnpublishedChanges: boolean;
  /** The Bots held back from this. Every other Bot, including ones added later, may use it. */
  withheldFrom: string[];
  /** The data functions this component may call. Empty means it may call none. */
  functions: string[];
};

/** What one Bot may answer with, which is all the app needs to register its tools. */
export type GrantedComponent = {
  name: string;
  /** The published description. A draft is never sent anywhere a model can read it. */
  description: string;
};

/**
 * The outcome of asking whether a Bot may use a component right now.
 *
 * `reason` is written to be read by the model and shown to the person, so it says what happened and
 * what it means rather than naming a table.
 */
export type ComponentDecision =
  | { allowed: true; description: string }
  | { allowed: false; reason: string };

export class ComponentNotFoundError extends Error {
  constructor(name: string) {
    super(`No component is called ${name}.`);
    this.name = "ComponentNotFoundError";
  }
}

/**
 * The generic publication path found a playground component.
 *
 * Its source is not in this table and a generic write would publish the governance half alone. The
 * route catches this and delegates to the sandboxed store, which owns the two-row transaction.
 */
export class SandboxedPublicationRequiredError extends Error {
  constructor(name: string) {
    super(
      `${name} is a playground component and must be published from its source.`,
    );
    this.name = "SandboxedPublicationRequiredError";
  }
}

/** What a build says it can draw. The app announces this; the server keeps no copy of its own. */
export type CatalogueEntry = {
  name: string;
  title: string;
  kind: string;
  description: string;
};

export type ComponentStore = {
  /**
   * Learn about components this deployment has not seen before (additive, never overwriting).
   * Safe to call on every page load; build wording updates go through {@link ComponentStore.followBuild}.
   */
  syncCatalogue(entries: CatalogueEntry[]): Promise<{ added: string[] }>;
  /**
   * Bring rows nobody here has touched up to the build's own title and description (`HEADLESS_COMPONENTS`).
   * Never overwrites rows an administrator edited, nor touches grants, functions, or published state.
   */
  followBuild(
    defaults: readonly { name: string; title: string; description: string }[],
  ): Promise<string[]>;
  list(): Promise<ComponentRecord[]>;
  /** What this Bot may answer with: everything published, less whatever it has been held back from. */
  listForAgent(agentId: string): Promise<GrantedComponent[]>;
  /** The single decision point for whether a Bot may use a component right now. */
  decide(name: string, agentId: string): Promise<ComponentDecision>;
  /** Stop holding this Bot back from this component. Takes no actor: it writes no row. */
  grant(name: string, agentId: string): Promise<void>;
  /** Hold this Bot back from this one component. Every other Bot is unaffected. */
  revoke(name: string, agentId: string, by: string): Promise<void>;
  grantFunction(name: string, functionName: string, by: string): Promise<void>;
  /**
   * Gives a component several functions in one statement, returning only the newly granted names.
   */
  grantFunctions(
    name: string,
    functionNames: readonly string[],
    by: string,
  ): Promise<string[]>;
  revokeFunction(name: string, functionName: string): Promise<void>;
  /**
   * May this component call this function? Kept separate from {@link ComponentStore.decide}
   * because a caller must satisfy both the Bot grant and the data-function grant.
   */
  mayCall(name: string, functionName: string): Promise<boolean>;
  /** Run a data function against this deployment. Permission is the caller's question, not this one's. */
  callFunction(
    functionName: string,
    args: Record<string, unknown>,
  ): Promise<unknown>;
  publish(name: string, by: string): Promise<void>;
  unpublish(name: string, by: string): Promise<void>;
  saveDraft(name: string, description: string, by: string): Promise<void>;
};

/**
 * Who a row says last changed it when nobody here has: the build that announced it. Every edit an
 * administrator makes (a draft, a publish, an unpublish) writes their own name instead, which is how
 * `followBuild` tells a row it may keep up to date from one it must leave alone.
 */
export const BUILD = "the build";
