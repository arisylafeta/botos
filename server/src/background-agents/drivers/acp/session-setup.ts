import {
  pickFirstMatchingValue,
  preferredModesForPermission,
} from "../acp-normalizer";
import {
  ACP_ERROR_AUTH_REQUIRED,
  ACP_ERROR_METHOD_NOT_FOUND,
  ACP_ERROR_SESSION_NOT_FOUND,
  type AcpInitializeResult,
  type AcpRpcClient,
  AcpRpcError,
  type AcpSessionSetupResult,
} from "../acp-rpc";
import type { DriverConnectionContext, DriverStartInput } from "../types";
import type { ActiveAcpSession } from "./transport-factory";

export async function tryAuthenticateWithApiKey(
  client: AcpRpcClient,
  initResult: AcpInitializeResult,
  token: string,
  rpcTimeoutMs: number,
): Promise<boolean> {
  const methods = initResult.authMethods ?? [];
  const apiMethod =
    methods.find((m) => m.id === "gemini-api-key") ??
    methods.find(
      (m) =>
        m.id.toLowerCase().includes("api-key") ||
        m.id.toLowerCase().includes("api_key"),
    );
  if (!apiMethod) return false;
  await client.request(
    "authenticate",
    { methodId: apiMethod.id, _meta: { "api-key": token } },
    rpcTimeoutMs,
  );
  return true;
}

export async function initializeAcpClient(
  client: AcpRpcClient,
  ctx: DriverConnectionContext,
  rpcTimeoutMs: number,
): Promise<AcpInitializeResult> {
  // Deliberately omit `clientCapabilities.fs` so Gemini CLI and worktree agents edit files
  // directly inside the confined workspace without RPC file proxying.
  const initResult =
    (await client.request<AcpInitializeResult>(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: { auth: { terminal: false } },
        clientInfo: { name: "supabots", version: "1.0.0" },
      },
      rpcTimeoutMs,
    )) ?? {};

  if (ctx.authMode === "api_key" && ctx.secrets?.outboundToken) {
    await tryAuthenticateWithApiKey(
      client,
      initResult,
      ctx.secrets.outboundToken,
      rpcTimeoutMs,
    );
  }
  return initResult;
}

export async function setupAcpSession(
  session: ActiveAcpSession,
  ctx: DriverConnectionContext,
  input: DriverStartInput,
  cwd: string,
  mcpServers: Array<Record<string, unknown>>,
  rpcTimeoutMs: number,
): Promise<AcpSessionSetupResult> {
  const caps = session.initResult.agentCapabilities;
  const invokeWithAuthRetry = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      if (
        error instanceof AcpRpcError &&
        error.code === ACP_ERROR_AUTH_REQUIRED &&
        ctx.secrets?.outboundToken &&
        (await tryAuthenticateWithApiKey(
          session.client,
          session.initResult,
          ctx.secrets.outboundToken,
          rpcTimeoutMs,
        ))
      ) {
        return await fn();
      }
      throw error;
    }
  };

  if (input.forkFromExternalSessionId) {
    if (!caps?.sessionCapabilities?.fork) {
      throw new Error(
        `ACP agent "${ctx.slug}" does not advertise sessionCapabilities.fork.`,
      );
    }
    try {
      return await invokeWithAuthRetry(() =>
        session.client.request<AcpSessionSetupResult>(
          "session/fork",
          { sessionId: input.forkFromExternalSessionId, cwd, mcpServers },
          rpcTimeoutMs,
        ),
      );
    } catch (error) {
      if (
        error instanceof AcpRpcError &&
        error.code === ACP_ERROR_SESSION_NOT_FOUND
      ) {
        throw new AcpRpcError(
          ACP_ERROR_SESSION_NOT_FOUND,
          `ACP session "${input.forkFromExternalSessionId}" could not be forked (-32002: session not found or owned by IDE/App).`,
          error.data,
        );
      }
      throw error;
    }
  }

  if (input.externalSessionId) {
    const resumeMethod = caps?.sessionCapabilities?.resume
      ? "session/resume"
      : caps?.loadSession
        ? "session/load"
        : null;
    if (resumeMethod) {
      if (resumeMethod === "session/load") session.replayingHistory = true;
      try {
        return await invokeWithAuthRetry(() =>
          session.client.request<AcpSessionSetupResult>(
            resumeMethod,
            { sessionId: input.externalSessionId, cwd, mcpServers },
            rpcTimeoutMs,
          ),
        );
      } catch (error) {
        if (
          error instanceof AcpRpcError &&
          error.code === ACP_ERROR_SESSION_NOT_FOUND
        ) {
          session.onEvent({
            type: "status",
            status: "running",
            label:
              "Previous ACP session unavailable (-32002); starting fresh session",
            ts: Date.now(),
          });
        } else {
          throw error;
        }
      } finally {
        session.replayingHistory = false;
      }
    }
  }

  return await invokeWithAuthRetry(() =>
    session.client.request<AcpSessionSetupResult>(
      "session/new",
      { cwd, mcpServers },
      rpcTimeoutMs,
    ),
  );
}

export async function configureAcpSession(
  client: AcpRpcClient,
  sessionId: string,
  setup: AcpSessionSetupResult,
  input: DriverStartInput,
  rpcTimeoutMs: number,
): Promise<void> {
  const configOptions = setup.configOptions ?? [];
  const preferredModes = preferredModesForPermission(input.permissionMode);
  let fallbackToLegacySetters = configOptions.length === 0;

  if (configOptions.length > 0) {
    const setOpt = async (
      configId: string,
      value: string,
    ): Promise<boolean> => {
      try {
        await client.request(
          "session/set_config_option",
          { sessionId, configId, value },
          rpcTimeoutMs,
        );
        return true;
      } catch (error) {
        if (
          error instanceof AcpRpcError &&
          error.code === ACP_ERROR_METHOD_NOT_FOUND
        ) {
          fallbackToLegacySetters = true;
          return false;
        }
        throw error;
      }
    };

    const modeOpt = configOptions.find(
      (opt) => opt.id === "mode" || opt.category === "mode",
    );
    if (modeOpt) {
      const available = (modeOpt.options ?? []).map((o) => o.value);
      const chosen = pickFirstMatchingValue(preferredModes, available);
      if (chosen && chosen !== modeOpt.currentValue) {
        await setOpt(modeOpt.id, chosen);
      }
    }

    if (input.model && !fallbackToLegacySetters) {
      const modelOpt = configOptions.find(
        (opt) => opt.id === "model" || opt.category === "model",
      );
      if (modelOpt && input.model !== modelOpt.currentValue) {
        await setOpt(modelOpt.id, input.model);
      }
    }

    if (input.effort && !fallbackToLegacySetters) {
      const effortOpt = configOptions.find(
        (opt) =>
          opt.id === "thought_level" ||
          opt.id === "effort" ||
          opt.category === "thought_level",
      );
      if (effortOpt) {
        const available = (effortOpt.options ?? []).map((o) => o.value);
        const chosen =
          pickFirstMatchingValue([input.effort], available) ?? input.effort;
        if (chosen !== effortOpt.currentValue) {
          await setOpt(effortOpt.id, chosen);
        }
      }
    }
  }

  if (!fallbackToLegacySetters) return;

  const tryLegacy = async (
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> => {
    try {
      await client.request(method, params, rpcTimeoutMs);
    } catch (error) {
      if (
        !(
          error instanceof AcpRpcError &&
          error.code === ACP_ERROR_METHOD_NOT_FOUND
        )
      ) {
        throw error;
      }
    }
  };

  if (setup.modes?.availableModes && setup.modes.availableModes.length > 0) {
    const chosenMode = pickFirstMatchingValue(
      preferredModes,
      setup.modes.availableModes.map((m) => m.id),
    );
    if (chosenMode && chosenMode !== setup.modes.currentModeId) {
      await tryLegacy("session/set_mode", { sessionId, modeId: chosenMode });
    }
  }
  if (input.model) {
    await tryLegacy("session/set_model", { sessionId, modelId: input.model });
  }
}
