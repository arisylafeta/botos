import { useQuery } from "@tanstack/react-query";
import { linkOptions } from "@tanstack/react-router";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

export type BrokerDirectory = "composio" | "arcade";

/**
 * Canonical paths for managing Connections, Skills, Vault, Computers, and Activity.
 * Both editions now share the unified `/settings/*`, `/connections`, and `/skills` routes.
 */
export function managePaths(edition: "team" | "personal") {
  const isPersonal = edition === "personal";
  return {
    pluginsLabel: "Connections",
    plugins: () => linkOptions({ to: "/connections" }),
    plugin: (key: string) =>
      linkOptions({ to: "/connections/$key", params: { key } }),
    pluginTool: (key: string, tool: string) =>
      isPersonal
        ? linkOptions({ to: "/connections/$key", params: { key } })
        : linkOptions({
            to: "/connections/$key/tools/$tool",
            params: { key, tool },
          }),
    pluginBot: (key: string, agentId: string) =>
      isPersonal
        ? linkOptions({ to: "/connections/$key", params: { key } })
        : linkOptions({
            to: "/connections/$key/bots/$agentId",
            params: { key, agentId },
          }),
    brokerDirectory: (directory: BrokerDirectory) =>
      directory === "composio"
        ? linkOptions({ to: "/connections/browse/composio" })
        : linkOptions({ to: "/connections/browse/arcade" }),
    skills: () => linkOptions({ to: "/skills" }),
    newSkill: () => linkOptions({ to: "/skills/new" }),
    skill: (slug: string) =>
      linkOptions({ to: "/skills/$slug", params: { slug } }),
    credentialsLabel: "Vault",
    credentials: () => linkOptions({ to: "/settings/vault" }),
    newCredential: () => linkOptions({ to: "/settings/vault/new" }),
    computers: () => linkOptions({ to: "/settings/computer" }),
    auditLabel: "Activity & Audit",
    audit: () => linkOptions({ to: "/settings/activity" }),
    deploymentName: isPersonal ? "Supabots" : "this deployment",
    edition,
  };
}

/** Capitalises a name from `managePaths` at the start of a sentence. */
export function atStart(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export type ManagePaths = ReturnType<typeof managePaths>;

/**
 * Where an app's address goes given what followed `/plugins` in its legacy address:
 * the same page under Connections, with the directories under `/connections/browse`.
 */
export function personalAppsAddress(rest: string): string {
  const path = rest.replace(/^\/+|\/+$/g, "");
  if (path === "composio" || path === "arcade")
    return `/connections/browse/${path}`;
  return path ? `/connections/${path}` : "/connections";
}

/** The canonical paths for this deployment. */
export function useManagePaths(): ManagePaths {
  const { data } = useQuery(deploymentCapabilitiesQueryOptions());
  return managePaths(data?.edition ?? "team");
}
