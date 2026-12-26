import { z } from "zod";
import type { SafeFetchFn } from "./tool";

export { z };

/**
 * Pure Layer 0 structural contract matching Pi's `ApiProvider` without importing
 * `@mariozechner/pi-ai` into Layer 0. Concrete providers in `server/src/runtime/providers/`
 * supply strongly typed Pi stream implementations that structurally satisfy this interface.
 */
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
  TConfig extends z.ZodObject<z.ZodRawShape> = z.ZodObject<z.ZodRawShape>,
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
  TConfig extends z.ZodObject<z.ZodRawShape> = z.ZodObject<z.ZodRawShape>,
  TProvider extends ApiProviderLike<TApi> = ApiProviderLike<TApi>,
> extends ProviderSpec<TApi, TConfig, TProvider> {
  readonly envKeys: readonly string[];
  readonly allowedBaseUrls: readonly string[];
}

const PROVIDER_ID_RE = /^[a-z][a-z0-9-]{1,47}$/;
const ENV_KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const LEGACY_PREFIX_RE = /^(?:OPENBOT|BOTOS)_/;

function assertAllowedBaseUrl(providerId: string, rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(
      `Provider "${providerId}" has invalid allowedBaseUrl "${rawUrl}".`,
    );
  }
  if (parsed.protocol !== "https:") {
    throw new Error(
      `Provider "${providerId}" allowedBaseUrl "${rawUrl}" must use https:.`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error(
      `Provider "${providerId}" allowedBaseUrl "${rawUrl}" must not embed credentials.`,
    );
  }
  return parsed.origin;
}

export function defineProvider<
  TApi extends string,
  TConfig extends z.ZodObject<z.ZodRawShape>,
  TProvider extends ApiProviderLike<TApi> = ApiProviderLike<TApi>,
>(
  spec: ProviderSpec<TApi, TConfig, TProvider>,
): Readonly<CompiledProviderSpec<TApi, TConfig, TProvider>> {
  if (!PROVIDER_ID_RE.test(spec.id)) {
    throw new Error(
      `Provider id "${spec.id}" must be kebab-case (2..48 chars).`,
    );
  }
  if (!spec.label.trim()) {
    throw new Error(`Provider "${spec.id}" must declare a non-empty label.`);
  }
  if (!spec.api.trim()) {
    throw new Error(`Provider "${spec.id}" must declare a non-empty api id.`);
  }
  if (spec.envKeys.length === 0) {
    throw new Error(
      `Provider "${spec.id}" must declare at least one envKeys entry.`,
    );
  }
  for (const key of spec.envKeys) {
    if (!ENV_KEY_RE.test(key) || LEGACY_PREFIX_RE.test(key)) {
      throw new Error(
        `Provider "${spec.id}" has invalid envKey "${key}". Use UPPER_SNAKE_CASE without legacy prefixes.`,
      );
    }
  }
  if (spec.configSchema.def.catchall?._zod.def.type !== "never") {
    throw new Error(
      `Provider "${spec.id}" configSchema must use .strict() or z.strictObject().`,
    );
  }
  const normalizedUrls = (spec.allowedBaseUrls ?? []).map((url) =>
    assertAllowedBaseUrl(spec.id, url),
  );
  return Object.freeze({
    ...spec,
    envKeys: Object.freeze([...spec.envKeys]),
    allowedBaseUrls: Object.freeze(normalizedUrls),
  });
}
