import { z } from "zod";
import type { SafeFetchFn, ToolInput } from "./tool";

export { z };

/** Pure Layer 0 structural contract matching Pi's `ApiProvider` without importing Pi. */
export interface ApiProviderLike<TApi extends string = string> {
  readonly api: TApi;
  readonly stream: (...args: readonly never[]) => unknown;
  readonly streamSimple: (...args: readonly never[]) => unknown;
}

export interface ProviderRuntimeContext {
  readonly safeFetch: SafeFetchFn;
  readonly signal?: AbortSignal;
}

export interface ProviderSpec<
  TApi extends string = string,
  TConfig extends ToolInput = ToolInput,
  TProvider extends ApiProviderLike<TApi> = ApiProviderLike<TApi>,
> {
  readonly id: string;
  readonly label: string;
  readonly api: TApi;
  readonly envKeys: readonly string[];
  readonly allowedBaseUrls?: readonly string[];
  readonly configSchema: TConfig;
  readonly createApiProvider: (
    config: z.infer<TConfig>,
    runtime?: ProviderRuntimeContext,
  ) => TProvider;
}

export interface CompiledProviderSpec<
  TApi extends string = string,
  TConfig extends ToolInput = ToolInput,
  TProvider extends ApiProviderLike<TApi> = ApiProviderLike<TApi>,
> extends ProviderSpec<TApi, TConfig, TProvider> {
  readonly envKeys: readonly string[];
  readonly allowedBaseUrls: readonly string[];
}

const PROVIDER_ID_RE = /^[a-z][a-z0-9-]{1,47}$/;
const ENV_KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const LEGACY_PREFIX_RE = /^(?:OPENBOT|BOTOS)_/;

function normalizeAllowedOrigin(providerId: string, rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Provider "${providerId}" invalid allowedBaseUrl.`);
  }
  if (parsed.protocol !== "https:")
    throw new Error(`Provider "${providerId}" allowedBaseUrl must use https:.`);
  if (parsed.username || parsed.password)
    throw new Error(`Provider "${providerId}" allowedBaseUrl embeds secrets.`);
  return parsed.origin;
}

export function defineProvider<
  TApi extends string,
  TConfig extends ToolInput,
  TProvider extends ApiProviderLike<TApi> = ApiProviderLike<TApi>,
>(
  spec: ProviderSpec<TApi, TConfig, TProvider>,
): Readonly<CompiledProviderSpec<TApi, TConfig, TProvider>> {
  if (!PROVIDER_ID_RE.test(spec.id))
    throw new Error(`Provider id "${spec.id}" must be kebab-case.`);
  if (!spec.label.trim() || !spec.api.trim() || spec.envKeys.length === 0)
    throw new Error(`Provider "${spec.id}" requires label, api, and envKeys.`);
  for (const key of spec.envKeys) {
    if (!ENV_KEY_RE.test(key) || LEGACY_PREFIX_RE.test(key))
      throw new Error(`Provider "${spec.id}" has invalid envKey "${key}".`);
  }
  if (spec.configSchema.def.catchall?._zod.def.type !== "never")
    throw new Error(`Provider "${spec.id}" configSchema must use .strict().`);
  return Object.freeze({
    ...spec,
    envKeys: Object.freeze([...spec.envKeys]),
    allowedBaseUrls: Object.freeze(
      (spec.allowedBaseUrls ?? []).map((u) =>
        normalizeAllowedOrigin(spec.id, u),
      ),
    ),
  });
}
