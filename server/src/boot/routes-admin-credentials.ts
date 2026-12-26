import { getProviderEntry } from "@openbot/shared/provider-registry";
import { Hono, type MiddlewareHandler } from "hono";
import { type AppVariables, requireAdmin } from "../auth/guards";
import {
  type CredentialAdminService,
  type CredentialInput,
  CredentialRefusedError,
} from "../credentials";
import type { ModelCatalogueReader } from "../model-catalogue";
import type { PackageStatusReader } from "../tenant-package";
import { defineRouteModule, type RouteModule } from "../transport/factory";

function credentialInput(
  value: unknown,
  actorUserId: string,
  modelKey?: { provider: string; keyId: string },
): CredentialInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const given = value as Record<string, unknown>;
  const providerName =
    typeof given.provider === "string" ? given.provider.trim() : "";
  const defaultModelKeyId =
    given.kind === "model" && given.keyId === undefined && providerName
      ? modelKey && modelKey.provider === providerName
        ? modelKey.keyId
        : (getProviderEntry(providerName)?.vaultKeyId ??
          `${providerName}-api-key`)
      : undefined;
  const body =
    defaultModelKeyId !== undefined
      ? { ...given, keyId: defaultModelKeyId }
      : given;
  if (
    (body.kind !== "model" &&
      body.kind !== "connector" &&
      body.kind !== "mcp") ||
    typeof body.provider !== "string" ||
    !body.provider.trim() ||
    typeof body.keyId !== "string" ||
    !body.keyId.trim() ||
    typeof body.plaintext !== "string" ||
    !body.plaintext ||
    !body.metadata ||
    typeof body.metadata !== "object" ||
    Array.isArray(body.metadata) ||
    Object.getPrototypeOf(body.metadata) !== Object.prototype
  ) {
    return null;
  }
  return {
    kind: body.kind,
    provider: body.provider.trim(),
    keyId: body.keyId.trim(),
    metadata: body.metadata as Record<string, unknown>,
    plaintext: body.plaintext,
    actorUserId,
  };
}

function vaultSecretInput(
  value: unknown,
  actorUserId: string,
): CredentialInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  const keyName = typeof body.keyName === "string" ? body.keyName.trim() : "";
  const secretValue = typeof body.value === "string" ? body.value : "";
  if (
    !keyName ||
    keyName.length > 128 ||
    /[\s\p{C}]/u.test(keyName) ||
    !secretValue
  ) {
    return null;
  }
  const rawProvider =
    typeof body.provider === "string" ? body.provider.trim() : "";
  if (rawProvider.length > 128) return null;
  const provider = rawProvider || "custom";
  const label =
    typeof body.label === "string" && body.label.trim()
      ? body.label.trim().slice(0, 200)
      : undefined;
  const description =
    typeof body.description === "string" && body.description.trim()
      ? body.description.trim().slice(0, 500)
      : undefined;
  return {
    kind: "connector",
    provider,
    keyId: keyName,
    metadata: {
      source: "vault_request_secret",
      ...(label ? { label } : {}),
      ...(description ? { description } : {}),
    },
    plaintext: secretValue,
    actorUserId,
  };
}

export function createAdminCredentialRoutes(deps: {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  credentialService?: CredentialAdminService;
  packageStatusReader?: PackageStatusReader;
  models?: ModelCatalogueReader;
}): RouteModule[] {
  const { requireUser, credentialService, packageStatusReader, models } = deps;
  const creds = new Hono<{ Variables: AppVariables }>();

  creds.get("/credentials", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    if (!credentialService) {
      return context.json(
        { error: "Credential storage is not configured." },
        503,
      );
    }
    return context.json({
      credentials: await credentialService.list(),
      modelKey: credentialService.modelKey,
    });
  });

  creds.post("/credentials", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    if (!credentialService) {
      return context.json(
        { error: "Credential storage is not configured." },
        503,
      );
    }
    const body = await context.req.json().catch(() => null);
    const input = credentialInput(
      body,
      context.var.actor.id,
      credentialService.modelKey,
    );
    if (!input) {
      return context.json({ error: "Credential input is invalid." }, 400);
    }
    const credential = await credentialService.create(input);
    if (input.kind === "model") void models?.refresh();
    return context.json({ credential }, 201);
  });

  creds.post("/credentials/:credentialId/rotate", requireUser, async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    if (!credentialService) {
      return c.json({ error: "Credential storage is not configured." }, 503);
    }
    const body = await c.req.json().catch(() => null);
    const input = credentialInput(body, c.var.actor.id);
    if (!input) return c.json({ error: "Credential input is invalid." }, 400);
    try {
      const credential = await credentialService.rotate({
        ...input,
        previousCredentialId: c.req.param("credentialId"),
      });
      if (input.kind === "model") void models?.refresh();
      return c.json({ credential });
    } catch (error) {
      if (error instanceof CredentialRefusedError) {
        return c.json({ error: error.message }, error.status);
      }
      throw error;
    }
  });

  creds.post("/credentials/:credentialId/revoke", requireUser, async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    if (!credentialService) {
      return c.json({ error: "Credential storage is not configured." }, 503);
    }
    try {
      const credential = await credentialService.revoke(
        c.req.param("credentialId"),
        c.var.actor.id,
      );
      void models?.refresh();
      return c.json({ credential });
    } catch (error) {
      if (error instanceof CredentialRefusedError) {
        return c.json({ error: error.message }, error.status);
      }
      throw error;
    }
  });

  creds.get("/package", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    if (!packageStatusReader) {
      return context.json({ error: "Tenant package is not configured." }, 503);
    }
    return context.json({ package: await packageStatusReader.active() });
  });

  const vault = new Hono<{ Variables: AppVariables }>();
  vault.post("/secrets", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    if (!credentialService) {
      return context.json(
        { error: "Credential storage is not configured." },
        503,
      );
    }
    const body = await context.req.json().catch(() => null);
    const input = vaultSecretInput(body, context.var.actor.id);
    if (!input) {
      return context.json({ error: "Vault secret input is invalid." }, 400);
    }
    const saved = await credentialService.create(input);
    return context.json(
      {
        id: saved.id,
        credentialId: saved.id,
        keyName: saved.keyId,
        provider: saved.provider,
      },
      201,
    );
  });

  return [
    defineRouteModule({
      name: "admin-credentials",
      basePath: "/api/admin",
      trustTier: "admin-only",
      selfGuarded: true,
      router: creds,
    }),
    defineRouteModule({
      name: "vault-secrets",
      basePath: "/api/vault",
      trustTier: "admin-only",
      selfGuarded: true,
      router: vault,
    }),
  ];
}
