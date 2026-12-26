import {
  enterpriseControls,
  mcpAddressRefusal,
  normalizedServerAddress,
} from "../../admin/controls";
import { requireAdmin } from "../../auth/guards";
import { CATALOGUE, catalogueEntry, customUrlRefusal } from "../catalogue";
import {
  BROKERED_ID_PREFIXES,
  BROKERED_SCREEN_NAMES,
  MEMORY_TOOLS_SERVER,
} from "../plugin-store/model";
import {
  probeRemoteServer,
  type RemoteOAuthConfig,
  RemoteServerRefusedError,
} from "../remote-oauth";
import {
  CatalogueEntryUnknownError,
  CustomServerRefusedError,
  deploymentFaultSentence,
  isDeploymentFault,
} from "../store";
import type { PluginRouteContext } from "./context";

export function serverIdFor(title: string, taken: ReadonlySet<string>): string {
  let base = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 34)
    .replace(/-+$/g, "");
  if (base.length < 2) base = `mcp-${base || "server"}`.replace(/-+$/g, "");
  const reserved = (id: string) =>
    catalogueEntry(id) !== null ||
    id === MEMORY_TOOLS_SERVER ||
    id === "new" ||
    id === "browse" ||
    BROKERED_SCREEN_NAMES.some(([screen]) => screen === id) ||
    BROKERED_ID_PREFIXES.some(({ idPrefix }) => id.startsWith(idPrefix));
  if (reserved(base)) base = `mcp-${base}`.slice(0, 34).replace(/-+$/g, "");
  if (!taken.has(base)) return base;
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export function addressRefusalFor(refusal: string): string {
  if (refusal === "That is not a URL.") {
    return "Enter the full address, starting with https://.";
  }
  if (refusal === "An MCP server must be reached over https.") {
    return "Use the server's https address. Supabots doesn't send your data over plain http.";
  }
  if (refusal.startsWith("Put the credential in the token field")) {
    return "Take the key out of the address and put it in the Key field.";
  }
  return "Supabots can't reach that address. Use the server's public address, for example https://mcp.example.com/mcp.";
}

export function mountCustomServerRoutes({
  routes,
  store,
  requireUser,
  connect,
  actorEmail,
}: PluginRouteContext) {
  routes.post("/servers/by-url", requireUser, async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      title?: unknown;
      url?: unknown;
      token?: unknown;
    } | null;
    const title = typeof body?.title === "string" ? body.title.trim() : "";
    const url = typeof body?.url === "string" ? body.url.trim() : "";
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    if (!title || !url) {
      return context.json(
        { error: "Give the server a name and an address." },
        400,
      );
    }
    if (title.length > 60) {
      return context.json({ error: "Keep the name under 60 characters." }, 400);
    }
    const refusal = customUrlRefusal(url);
    if (refusal)
      return context.json({ error: addressRefusalFor(refusal) }, 400);
    const isAdmin = context.var.actor.role === "admin";
    if (token && !isAdmin) {
      return context.json(
        {
          error:
            "Every Bot that uses this server would use that key, so only an admin can add one. Ask an admin to add it.",
        },
        403,
      );
    }
    const notApproved = mcpAddressRefusal(url);
    if (notApproved) {
      return context.json(
        {
          error: isAdmin
            ? "The MCP allowlist is on, and this server isn't on it. Approve it to add it."
            : notApproved,
          code: "not-approved",
          canApprove: isAdmin,
        },
        403,
      );
    }
    const servers = await store.listServers();
    const address = normalizedServerAddress(url);
    const already = servers.find(
      (server) => normalizedServerAddress(server.url) === address,
    );
    if (already) {
      return context.json(
        {
          error: `That server is already here, as ${already.title}.`,
          serverId: already.id,
        },
        409,
      );
    }
    const curatedMatches = CATALOGUE.filter((entry) => {
      if (!entry.host || !entry.path) return false;
      const entryUrl = `${entry.host}${entry.path}`;
      return address !== null && normalizedServerAddress(entryUrl) === address;
    });
    const curatedMatch =
      (token
        ? curatedMatches.find(
            (entry) => entry.auth.kind === "deployment-bearer",
          )
        : curatedMatches.find(
            (entry) => entry.auth.kind !== "deployment-bearer",
          )) ?? curatedMatches[0];
    if (curatedMatch) {
      return context.json(
        {
          error: `${curatedMatch.title} is already in the Connections catalogue — set it up there to keep its built-in tool classifications.`,
          code: "curated-catalogue-match",
          catalogueKey: curatedMatch.key,
        },
        409,
      );
    }
    const id = serverIdFor(title, new Set(servers.map((server) => server.id)));
    let oauth: RemoteOAuthConfig | undefined;
    if (!token) {
      let probe: Awaited<ReturnType<typeof probeRemoteServer>>;
      try {
        probe = await probeRemoteServer(url);
      } catch (error) {
        if (error instanceof RemoteServerRefusedError) {
          return context.json({ error: error.message }, 400);
        }
        throw error;
      }
      if (probe.kind === "key") {
        return context.json(
          {
            error: `${title} needs a key to connect. Add the key it gave you and try again.`,
            code: "needs-key",
          },
          400,
        );
      }
      if (probe.kind === "oauth") oauth = probe.config;
    }
    let storedCredentialId: string | undefined;
    let serverCreated = false;
    try {
      const credentialId = token
        ? await store.storeServerKey({ serverId: id, token })
        : undefined;
      storedCredentialId = credentialId;
      let server = await store.addCustomServer({
        id,
        title,
        url,
        ...(credentialId ? { credentialId } : {}),
        ...(oauth ? { oauth } : { oauth: null }),
        by: actorEmail(context),
        actorId: context.var.actor.id,
      });
      serverCreated = true;
      if (oauth) {
        let registered: unknown = null;
        let refusedWith: string | null = null;
        try {
          registered = await store.ensureOAuthClient(id, actorEmail(context));
        } catch (error) {
          if (!(error instanceof RemoteServerRefusedError)) throw error;
          refusedWith = error.message;
        }
        if (!registered) {
          await store.removeServer(id, actorEmail(context));
          return context.json(
            {
              error:
                refusedWith ??
                (connect?.publicUrl
                  ? `Couldn't set up signing in to ${title}. Try again in a moment.`
                  : "Signing in to a server isn't set up yet. Set SUPABOTS_PUBLIC_URL."),
            },
            400,
          );
        }
      }
      if (!oauth && server.tools.length === 0 && server.lastError) {
        const reason = server.lastError;
        await store.removeServer(id, actorEmail(context));
        return context.json(
          { error: `Couldn't connect to ${title}. ${reason}` },
          400,
        );
      }
      await enterpriseControls()?.refresh();
      server =
        (await store.listServers()).find((row) => row.id === id) ?? server;
      return context.json({ server, signIn: Boolean(oauth) });
    } catch (error) {
      if (storedCredentialId && !serverCreated) {
        await store.revokeServerKey(storedCredentialId).catch(() => {});
      }
      if (
        error instanceof CustomServerRefusedError ||
        error instanceof CatalogueEntryUnknownError
      ) {
        return context.json({ error: error.message }, 400);
      }
      if (isDeploymentFault(error)) {
        return context.json({ error: deploymentFaultSentence(error) }, 409);
      }
      throw error;
    }
  });

  routes.post("/servers/custom", requireUser, async (context) => {
    const forbidden = requireAdmin(context);
    if (forbidden) return forbidden;
    const body = (await context.req.json().catch(() => null)) as {
      id?: unknown;
      title?: unknown;
      url?: unknown;
      credentialId?: unknown;
      entraScope?: unknown;
    } | null;
    if (
      typeof body?.id !== "string" ||
      !body.id.trim() ||
      typeof body?.title !== "string" ||
      !body.title.trim() ||
      typeof body?.url !== "string" ||
      !body.url.trim()
    ) {
      return context.json(
        { error: "A name, a title and a URL are required." },
        400,
      );
    }
    if (
      body.credentialId !== undefined &&
      (typeof body.credentialId !== "string" || !body.credentialId.trim())
    ) {
      return context.json(
        { error: "A credential id must be a non-empty string." },
        400,
      );
    }
    if (
      body.entraScope !== undefined &&
      body.entraScope !== null &&
      (typeof body.entraScope !== "string" || !body.entraScope.trim())
    ) {
      return context.json(
        {
          error:
            "An Entra scope must be a non-empty string, or null to stop reaching the server as the signed-in person.",
        },
        400,
      );
    }
    try {
      const server = await store.addCustomServer({
        id: body.id.trim(),
        title: body.title.trim(),
        url: body.url.trim(),
        credentialId:
          typeof body.credentialId === "string"
            ? body.credentialId.trim()
            : undefined,
        entraScope:
          typeof body.entraScope === "string"
            ? body.entraScope.trim()
            : body.entraScope === null
              ? null
              : undefined,
        by: actorEmail(context),
        actorId: context.var.actor.id,
      });
      return context.json({ server });
    } catch (error) {
      if (
        error instanceof CustomServerRefusedError ||
        error instanceof CatalogueEntryUnknownError
      ) {
        return context.json({ error: error.message }, 400);
      }
      if (isDeploymentFault(error)) {
        return context.json({ error: deploymentFaultSentence(error) }, 409);
      }
      throw error;
    }
  });
}
