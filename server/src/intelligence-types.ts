/**
 * Local structural types replacing `@copilotkit/runtime/v2` Cloud/Intelligence types
 * so BotOS has zero `@copilotkit/*` package dependencies while keeping internal
 * learning/memory/recorder seams type-safe.
 */

export type PlanLanguageModelV3 = {
  readonly specificationVersion: "v3";
  readonly provider: string;
  readonly modelId: string;
  readonly supportedUrls:
    | PromiseLike<Record<string, RegExp[]>>
    | Record<string, RegExp[]>;
  // biome-ignore lint/suspicious/noExplicitAny: structural shim
  doGenerate(options: any): Promise<any>;
  // biome-ignore lint/suspicious/noExplicitAny: structural shim
  doStream(options: any): Promise<{
    // biome-ignore lint/suspicious/noExplicitAny: structural shim
    stream: ReadableStream<any>;
    // biome-ignore lint/suspicious/noExplicitAny: structural shim
    [key: string]: any;
  }>;
};

export type CopilotRuntimeBeforeHandler = (params: {
  request: Request;
  // biome-ignore lint/suspicious/noExplicitAny: structural shim
  route: any;
  // biome-ignore lint/suspicious/noExplicitAny: structural shim
  [key: string]: any;
}) => Promise<Request | Response | undefined> | Request | Response | undefined;

export type CopilotRuntimeHooks = {
  onBeforeHandler?: CopilotRuntimeBeforeHandler;
};

export type GetTrajectoryLearningContainerIds = (
  params: {
    trajectoryId: string;
    // biome-ignore lint/suspicious/noExplicitAny: structural shim
    user?: any;
    request?: Request;
    // biome-ignore lint/suspicious/noExplicitAny: structural shim
    [key: string]: any;
  },
  signal?: AbortSignal,
) => Promise<string[] | null | undefined> | string[] | null | undefined;

export type RuntimeEntitlementResponse =
  | {
      status: "ready";
      entitlement: {
        active: boolean;
        planCode?: string;
        source?: string;
        // biome-ignore lint/suspicious/noExplicitAny: structural shim
        [key: string]: any;
      };
    }
  | {
      status:
        | "unavailable"
        | "error"
        | "not_configured"
        | "not_entitled"
        | string;
      // biome-ignore lint/suspicious/noExplicitAny: structural shim
      [key: string]: any;
    };

export type IntelligenceMemoryItem = {
  id: string;
  content: string;
  scope: string;
  invalidatedAt: string | null;
  score?: number;
  // biome-ignore lint/suspicious/noExplicitAny: structural shim
  [key: string]: any;
};

export type IntelligenceLearningApi = {
  // biome-ignore lint/suspicious/noExplicitAny: structural shim
  getLearningContainer: (...args: any[]) => Promise<any>;
  // biome-ignore lint/suspicious/noExplicitAny: structural shim
  listLearningRuns: (...args: any[]) => Promise<any>;
  // biome-ignore lint/suspicious/noExplicitAny: structural shim
  startLearningRun: (...args: any[]) => Promise<any>;
  // biome-ignore lint/suspicious/noExplicitAny: structural shim
  listLearningCandidates: (...args: any[]) => Promise<any>;
  // biome-ignore lint/suspicious/noExplicitAny: structural shim
  getLearningCandidate: (...args: any[]) => Promise<any>;
  // biome-ignore lint/suspicious/noExplicitAny: structural shim
  getLearningInsightEvidence: (...args: any[]) => Promise<any>;
  // biome-ignore lint/suspicious/noExplicitAny: structural shim
  reviewLearningCandidate: (...args: any[]) => Promise<any>;
};

export type IntelligenceClientLike = {
  getRuntimeEntitlements(
    ...args: unknown[]
  ): Promise<RuntimeEntitlementResponse>;
  getThreadMessages(params: { threadId: string; userId: string }): Promise<{
    messages: {
      id: string;
      role: string;
      content?: unknown;
      activityType?: string;
      toolCalls?: { id: string; name: string; args: string }[];
      toolCallId?: string;
    }[];
  }>;
  getLearnedSkillsSnapshot(
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  getInspectorLearning(
    params: Record<string, unknown>,
    // biome-ignore lint/suspicious/noExplicitAny: structural shim
  ): Promise<any>;
  getInspectorMetadata(): Promise<{
    identity?: {
      organizationName?: string;
      projectName?: string;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  }>;
  listMemories(params: Record<string, unknown>): Promise<{
    memories: IntelligenceMemoryItem[];
    [key: string]: unknown;
  }>;
  createMemory(
    params: Record<string, unknown>,
  ): Promise<{ id: string; [key: string]: unknown }>;
  updateMemory(
    params: Record<string, unknown>,
  ): Promise<{ id: string; [key: string]: unknown }>;
  removeMemory(params: Record<string, unknown>): Promise<unknown>;
  recallMemories(params: Record<string, unknown>): Promise<{
    memories: IntelligenceMemoryItem[];
    [key: string]: unknown;
  }>;
  experimental: {
    learning: IntelligenceLearningApi;
  };
};
