/**
 * Authenticated HTTP routes for workspace AI & Media settings (`GET /api/media/settings`,
 * `PATCH /api/media/settings`).
 *
 * Security invariants:
 * - Never returns raw API keys or encrypted envelopes — only `{ id, connected, source, ... }`.
 * - Write operations require an admin actor (`requireAdmin`, always true in personal edition).
 * - Provider API keys are stored write-only in the encrypted Vault (`credentialService.create`)
 *   under `kind = "model"` with `keyId = PROVIDER_REGISTRY[provider].vaultKeyId`, audit-logged
 *   with zero secret value.
 */

import type { MediaSettingsResponse } from "@openbot/shared/provider-registry";
import { Hono, type MiddlewareHandler } from "hono";
import { type AuditStore, recordAuditEvent } from "../audit";
import { type AppVariables, requireAdmin } from "../auth/guards";
import type { CredentialAdminService } from "../credentials";
import {
  resolvePiProviderKeyStatuses,
  saveProviderApiKey,
} from "../provider-keys";
import {
  type MediaSettingsStore,
  parseMediaSettingsPatch,
  resolveMediaProviderStatuses,
} from "./media-settings";

export type MediaSettingsRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  store: MediaSettingsStore;
  credentialService?: CredentialAdminService;
  auditStore?: AuditStore;
  env?: Readonly<Record<string, string | undefined>>;
  /** Called after a provider API key is saved/rotated so the model catalogue refreshes promptly. */
  onProviderKeyChanged?: () => void;
};

export function createMediaSettingsRoutes(deps: MediaSettingsRouteDeps) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const env = deps.env ?? process.env;

  async function buildResponse(
    canEdit: boolean,
  ): Promise<MediaSettingsResponse> {
    const [settings, credentials] = await Promise.all([
      deps.store.read(),
      deps.credentialService ? deps.credentialService.list() : [],
    ]);
    const providers = resolveMediaProviderStatuses({
      credentials,
      env,
      imageSettings: settings.image,
      deploymentModelKey: deps.credentialService?.modelKey,
    });
    const piProviders = resolvePiProviderKeyStatuses({
      credentials,
      env,
      deploymentModelKey: deps.credentialService?.modelKey,
    });
    return {
      providers,
      piProviders,
      image: settings.image,
      voice: settings.voice,
      canEdit,
    };
  }

  routes.get("/api/media/settings", deps.requireUser, async (context) => {
    context.header("Cache-Control", "no-store");
    const canEdit = context.var.actor.role === "admin";
    return context.json(await buildResponse(canEdit));
  });

  routes.patch("/api/media/settings", deps.requireUser, async (context) => {
    context.header("Cache-Control", "no-store");
    const denied = requireAdmin(context);
    if (denied) return denied;

    const body = await context.req.json().catch(() => null);
    const parsed = parseMediaSettingsPatch(body);
    if (!parsed.ok) {
      return context.json({ error: parsed.error }, 400);
    }

    const { image, voice, providerKey } = parsed.value;

    if (providerKey) {
      if (!deps.credentialService) {
        return context.json(
          { error: "Credential storage is not configured." },
          503,
        );
      }
      // Write-only into the encrypted Vault; `credentialService.create` automatically rotates
      // any existing live key for `(model, provider, keyId)` and writes a redacted audit event.
      await saveProviderApiKey({
        credentialService: deps.credentialService,
        provider: providerKey.provider,
        apiKey: providerKey.apiKey,
        actorUserId: context.var.actor.id,
      });
      deps.onProviderKeyChanged?.();
    }

    if (image || voice) {
      const current = await deps.store.read();
      const next = await deps.store.write(
        {
          image: {
            ...current.image,
            ...image,
          },
          voice: {
            ...current.voice,
            ...voice,
          },
        },
        context.var.actor.id,
      );

      if (deps.auditStore) {
        await recordAuditEvent(deps.auditStore, {
          eventType: "configuration.changed",
          targetType: "media_settings",
          targetId: "workspace",
          actorUserId: context.var.actor.id,
          payload: {
            ...(image
              ? {
                  imageProvider: next.image.provider,
                  imageModel: next.image.model,
                  aspectRatio: next.image.aspectRatio,
                  resolution: next.image.resolution,
                  maxImagesPerTurn: next.image.maxImagesPerTurn,
                  hasCustomBaseUrl: Boolean(next.image.customBaseUrl),
                }
              : {}),
            ...(voice
              ? {
                  voiceProvider: next.voice.provider,
                  voiceModel: next.voice.model,
                  voice: next.voice.voice,
                }
              : {}),
          },
        });
      }
    }

    return context.json(await buildResponse(true));
  });

  return routes;
}
