export type PackageFiles = {
  brand: string;
  agents: string;
  channels: string;
  model: string;
  knowledge: string;
  skills?: string;
  agentFiles?: PackageAgentFile[];
  themeCss: string;
};

export type PackageAgentFile = {
  filename: string;
  contents: string;
};

export type TenantSkill = {
  slug: string;
  title: string;
  summary: string;
  instructions: string;
  tools: string[];
};

export type TenantAgent = {
  id: string;
  name: string;
  title: string;
  roleDescription: string;
  avatarSeed?: string;
  type: "built_in";
  configuration: Record<string, unknown>;
  skills: string[];
};

export type TenantChannel = {
  id: string;
  name: string;
  description: string;
  permittedAgents: string[];
  allowedGroups: string[];
};

export type TenantPackage = {
  tenantId: string;
  formerTenantIds: string[];
  productName: string;
  stylesheet: string | null;
  agents: TenantAgent[];
  omittedAgentIds: string[];
  channels: TenantChannel[];
  model: {
    provider: "openai" | "anthropic";
    credentialSecretRef: string;
    defaultModel: string;
  };
  knowledgeSources: {
    type: "google-drive" | "microsoft-onedrive";
    roots: string[];
  }[];
  skills: TenantSkill[];
  themeCss: string;
};

export type LoadedTenantPackage = TenantPackage & {
  sourcePath: string;
  checksum: string;
};

export type PackageStatusReader = {
  active: () => Promise<{
    tenantId: string;
    sourcePath: string;
    checksum: string;
    loadedAt: string;
  } | null>;
};

export type ApplicationConfiguration = {
  brand: {
    tenantId: string;
    productName: string;
  };
};

export function createApplicationConfiguration(
  tenantPackage: TenantPackage,
): ApplicationConfiguration {
  return {
    brand: {
      tenantId: tenantPackage.tenantId,
      productName: tenantPackage.productName,
    },
  };
}

const APPROVED_THEME_VARIABLES = new Set([
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--destructive",
  "--border",
  "--input",
  "--ring",
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
  "--radius",
  "--sidebar",
  "--sidebar-foreground",
  "--sidebar-primary",
  "--sidebar-primary-foreground",
  "--sidebar-accent",
  "--sidebar-accent-foreground",
  "--sidebar-border",
  "--sidebar-ring",
]);

export function validateThemeCss(rawCss: string) {
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, " ");
  if (/@import|url\s*\(/i.test(css)) {
    throw new Error("Tenant theme must not contain imports or URLs");
  }
  const blocks = [...css.matchAll(/(:root|\.dark)\s*\{([^{}]*)\}/g)];
  const remaining = css.replace(/(:root|\.dark)\s*\{[^{}]*\}/g, "").trim();
  if (!blocks.length || remaining) {
    throw new Error("Tenant theme may only define :root and .dark blocks");
  }
  for (const [, , body] of blocks) {
    for (const declaration of body.split(";")) {
      const trimmed = declaration.trim();
      if (!trimmed) continue;
      const separator = trimmed.indexOf(":");
      const variable = trimmed.slice(0, separator).trim();
      const value = trimmed.slice(separator + 1).trim();
      if (separator < 1 || !value || !APPROVED_THEME_VARIABLES.has(variable)) {
        throw new Error(
          `Tenant theme variable ${variable || "(invalid)"} is not an approved theme variable`,
        );
      }
    }
  }
}
