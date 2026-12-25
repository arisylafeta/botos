import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  backgroundAgentsStreamUrl,
  createBackgroundAgent,
  deleteBackgroundAgent,
  detectLocalBackgroundAgents,
  getBackgroundAgent,
  getBackgroundAgentSession,
  getDetectedLocalBackgroundAgents,
  grantBotBackgroundAgent,
  importBackgroundAgentRegistry,
  listAgentGrants,
  listBackgroundAgentRegistry,
  listBackgroundAgentSessions,
  listBackgroundAgents,
  listBotBackgroundAgents,
  probeBackgroundAgent,
  probeDraftBackgroundAgent,
  replaceBotBackgroundAgents,
  revokeBotBackgroundAgent,
  rotateBackgroundAgentToken,
  sendBackgroundAgentSessionAction,
  updateBackgroundAgent,
} from "./api";
import type {
  BackgroundAgentSession,
  CreateBackgroundAgentInput,
  ProbeDraftInput,
  SessionActionInput,
  UpdateBackgroundAgentInput,
} from "./types";

export const backgroundAgentKeys = {
  all: ["background-agents"] as const,
  list: (options?: { includeCatalog?: boolean; includeDetected?: boolean }) =>
    [...backgroundAgentKeys.all, "list", options ?? {}] as const,
  detail: (id: string) => [...backgroundAgentKeys.all, "detail", id] as const,
  grants: (id: string) => [...backgroundAgentKeys.all, "grants", id] as const,
  botGrants: (botId: string) =>
    [...backgroundAgentKeys.all, "bot-grants", botId] as const,
  registry: () => [...backgroundAgentKeys.all, "registry"] as const,
  detected: () => [...backgroundAgentKeys.all, "detected"] as const,
  sessions: (filters?: {
    botId?: string;
    backgroundAgentId?: string;
    status?: string;
  }) => [...backgroundAgentKeys.all, "sessions", filters ?? {}] as const,
  sessionDetail: (sessionId: string) =>
    [...backgroundAgentKeys.all, "session", sessionId] as const,
};

export function backgroundAgentsQueryOptions(
  options: { includeCatalog?: boolean; includeDetected?: boolean } = {},
) {
  return queryOptions({
    queryKey: backgroundAgentKeys.list(options),
    queryFn: ({ signal }) => listBackgroundAgents({ ...options, signal }),
    staleTime: 15_000,
  });
}

export function backgroundAgentDetailQueryOptions(id: string) {
  return queryOptions({
    queryKey: backgroundAgentKeys.detail(id),
    queryFn: ({ signal }) => getBackgroundAgent(id, signal),
    staleTime: 15_000,
  });
}

export function backgroundAgentGrantsQueryOptions(id: string) {
  return queryOptions({
    queryKey: backgroundAgentKeys.grants(id),
    queryFn: ({ signal }) => listAgentGrants(id, signal),
    staleTime: 15_000,
  });
}

export function botBackgroundAgentsQueryOptions(botId: string) {
  return queryOptions({
    queryKey: backgroundAgentKeys.botGrants(botId),
    queryFn: ({ signal }) => listBotBackgroundAgents(botId, signal),
    staleTime: 15_000,
  });
}

export function backgroundAgentRegistryQueryOptions() {
  return queryOptions({
    queryKey: backgroundAgentKeys.registry(),
    queryFn: ({ signal }) => listBackgroundAgentRegistry(signal),
    staleTime: 60_000,
  });
}

export function detectedLocalBackgroundAgentsQueryOptions() {
  return queryOptions({
    queryKey: backgroundAgentKeys.detected(),
    queryFn: ({ signal }) => getDetectedLocalBackgroundAgents(signal),
    staleTime: 30_000,
  });
}

export function backgroundAgentSessionsQueryOptions(
  filters: {
    botId?: string;
    backgroundAgentId?: string;
    status?: string;
    limit?: number;
  } = {},
) {
  return queryOptions({
    queryKey: backgroundAgentKeys.sessions(filters),
    queryFn: ({ signal }) =>
      listBackgroundAgentSessions({ ...filters, signal }),
    staleTime: 8_000,
  });
}

export function backgroundAgentSessionDetailQueryOptions(sessionId: string) {
  return queryOptions({
    queryKey: backgroundAgentKeys.sessionDetail(sessionId),
    queryFn: ({ signal }) => getBackgroundAgentSession(sessionId, signal),
    staleTime: 5_000,
  });
}

/** Returns true when a session is still live or awaiting human/Bot attention. */
export function isActiveBackgroundSession(
  session: BackgroundAgentSession,
): boolean {
  return (
    session.status === "active" ||
    session.status === "running" ||
    session.status === "waiting_permission" ||
    session.status === "waiting_bot" ||
    session.status === "waiting_human"
  );
}

/** Returns true when a session belongs in the pinned Needs Decision bucket. */
export function isNeedsDecisionSession(
  session: BackgroundAgentSession,
): boolean {
  return (
    Boolean(session.pendingDecision) ||
    session.status === "waiting_permission" ||
    session.status === "waiting_human" ||
    session.runStatus === "waiting_permission" ||
    session.runStatus === "waiting_input"
  );
}

/** Convenience hook for listing connected Background Agents. */
export function useBackgroundAgents(
  options: { includeCatalog?: boolean; includeDetected?: boolean } = {},
) {
  return useQuery(backgroundAgentsQueryOptions(options));
}

/** Convenience hook for listing Background Agent sessions / Mission Control runs. */
export function useBackgroundAgentSessions(
  filters: {
    botId?: string;
    backgroundAgentId?: string;
    status?: string;
    limit?: number;
    refetchInterval?: number | false;
  } = {},
) {
  const { refetchInterval, ...rest } = filters;
  return useQuery({
    ...backgroundAgentSessionsQueryOptions(rest),
    ...(refetchInterval !== undefined ? { refetchInterval } : {}),
  });
}

export function useCreateBackgroundAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateBackgroundAgentInput) =>
      createBackgroundAgent(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: backgroundAgentKeys.all });
    },
  });
}

export function useUpdateBackgroundAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: string;
      input: UpdateBackgroundAgentInput;
    }) => updateBackgroundAgent(id, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: backgroundAgentKeys.all });
    },
  });
}

export function useDeleteBackgroundAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteBackgroundAgent(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: backgroundAgentKeys.all });
    },
  });
}

export function useProbeBackgroundAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => probeBackgroundAgent(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: backgroundAgentKeys.all });
    },
  });
}

export function useProbeDraftBackgroundAgent() {
  return useMutation({
    mutationFn: (input: ProbeDraftInput) => probeDraftBackgroundAgent(input),
  });
}

export function useToggleBotBackgroundAgentGrant() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      backgroundAgentId,
      botId,
      granted,
      policy,
    }: {
      backgroundAgentId: string;
      botId: string;
      granted: boolean;
      policy?: "auto" | "ask";
    }) => {
      if (granted) {
        return grantBotBackgroundAgent(
          backgroundAgentId,
          botId,
          policy ? { policy } : undefined,
        );
      }
      return revokeBotBackgroundAgent(backgroundAgentId, botId);
    },
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({
        queryKey: backgroundAgentKeys.grants(vars.backgroundAgentId),
      });
      void queryClient.invalidateQueries({
        queryKey: backgroundAgentKeys.botGrants(vars.botId),
      });
      void queryClient.invalidateQueries({ queryKey: backgroundAgentKeys.all });
    },
  });
}

export function useReplaceBotBackgroundAgents() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      botId,
      backgroundAgentIds,
    }: {
      botId: string;
      backgroundAgentIds: string[];
    }) => replaceBotBackgroundAgents(botId, backgroundAgentIds),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({
        queryKey: backgroundAgentKeys.botGrants(vars.botId),
      });
      void queryClient.invalidateQueries({ queryKey: backgroundAgentKeys.all });
    },
  });
}

export function useRotateBackgroundAgentToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      action,
      target,
    }: {
      id: string;
      action: "rotate" | "revoke";
      target: "callback_token" | "webhook_secret";
    }) => rotateBackgroundAgentToken(id, { action, target }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: backgroundAgentKeys.all });
    },
  });
}

export function useDetectLocalBackgroundAgents() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => detectLocalBackgroundAgents(),
    onSuccess: (data) => {
      queryClient.setQueryData(backgroundAgentKeys.detected(), data);
    },
  });
}

export function useImportBackgroundAgentRegistry() {
  return useMutation({
    mutationFn: (input: {
      url?: string;
      agentId?: string;
      manifest?: unknown;
    }) => importBackgroundAgentRegistry(input),
  });
}

export function useBackgroundAgentSessionAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      sessionId,
      input,
    }: {
      sessionId: string;
      input: SessionActionInput;
    }) => sendBackgroundAgentSessionAction(sessionId, input),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({
        queryKey: backgroundAgentKeys.sessionDetail(vars.sessionId),
      });
      void queryClient.invalidateQueries({
        queryKey: backgroundAgentKeys.all,
      });
    },
  });
}

export const BACKGROUND_AGENT_STREAM_EVENTS = [
  "connected",
  "session.updated",
  "run.updated",
  "message.appended",
  "progress",
  "permission.requested",
  "permission.resolved",
  "agent.status",
  "bg.connected",
  "bg.session.updated",
  "bg.run.updated",
  "bg.permission.requested",
  "bg.input.requested",
  "bg.agent.updated",
] as const;

const STREAM_CONNECTED_EVENTS = new Set<string>(["connected", "bg.connected"]);
const STREAM_AGENT_EVENTS = new Set<string>([
  "agent.status",
  "bg.agent.updated",
]);
const STREAM_INVALIDATION_THROTTLE_MS = 1_500;

/**
 * Live SSE subscription to `/api/background-agents/stream` that invalidates scoped query caches
 * on a throttled cadence whenever Background Agent sessions, runs, or permissions change.
 */
export function useBackgroundAgentStream(enabled = true) {
  const queryClient = useQueryClient();
  const [connected, setConnected] = useState(false);
  const retryDelayRef = useRef(2_000);

  useEffect(() => {
    const EventSourceCtor =
      typeof window !== "undefined" ? window.EventSource : undefined;
    if (!enabled || !EventSourceCtor) return;

    let disposed = false;
    let source: InstanceType<typeof EventSourceCtor> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingAgents = false;
    let pendingSessions = false;
    const pendingSessionIds = new Set<string>();

    const flushInvalidations = () => {
      flushTimer = null;
      if (disposed) return;
      if (pendingAgents) {
        pendingAgents = false;
        void queryClient.invalidateQueries({
          queryKey: [...backgroundAgentKeys.all, "list"],
        });
      }
      if (pendingSessions) {
        pendingSessions = false;
        void queryClient.invalidateQueries({
          queryKey: [...backgroundAgentKeys.all, "sessions"],
        });
      }
      if (pendingSessionIds.size > 0) {
        for (const sessionId of pendingSessionIds) {
          void queryClient.invalidateQueries({
            queryKey: backgroundAgentKeys.sessionDetail(sessionId),
          });
        }
        pendingSessionIds.clear();
      }
    };

    const scheduleFlush = () => {
      if (flushTimer || disposed) return;
      flushTimer = setTimeout(
        flushInvalidations,
        STREAM_INVALIDATION_THROTTLE_MS,
      );
    };

    const connect = () => {
      if (disposed) return;
      const es = new EventSourceCtor(backgroundAgentsStreamUrl(), {
        withCredentials: true,
      });
      source = es;

      const onConnected = () => {
        if (disposed) return;
        setConnected(true);
        retryDelayRef.current = 2_000;
      };

      const makeHandler = (eventName: string) => (event: Event) => {
        if (disposed) return;
        setConnected(true);
        retryDelayRef.current = 2_000;

        if (STREAM_AGENT_EVENTS.has(eventName)) {
          pendingAgents = true;
        } else {
          pendingSessions = true;
          const rawData = (event as MessageEvent).data;
          if (typeof rawData === "string" && rawData.startsWith("{")) {
            try {
              const parsed = JSON.parse(rawData) as { sessionId?: unknown };
              if (typeof parsed.sessionId === "string" && parsed.sessionId) {
                pendingSessionIds.add(parsed.sessionId);
              }
            } catch {
              // Ignore malformed SSE payload
            }
          }
        }
        scheduleFlush();
      };

      for (const evt of BACKGROUND_AGENT_STREAM_EVENTS) {
        es.addEventListener(
          evt,
          STREAM_CONNECTED_EVENTS.has(evt) ? onConnected : makeHandler(evt),
        );
      }

      es.onerror = () => {
        setConnected(false);
        es.close();
        if (source === es) source = null;
        if (disposed) return;
        const delay = retryDelayRef.current;
        retryDelayRef.current = Math.min(30_000, delay * 2);
        retryTimer = setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      disposed = true;
      setConnected(false);
      if (retryTimer) clearTimeout(retryTimer);
      if (flushTimer) clearTimeout(flushTimer);
      if (source) {
        source.close();
        source = null;
      }
    };
  }, [enabled, queryClient]);

  return { connected };
}
