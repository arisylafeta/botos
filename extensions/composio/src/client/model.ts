import type { BrokerApp } from "../../../../server/src/plugins/broker";
import type { FieldScheme } from "../../../../server/src/plugins/connector-types";
import type { DeploymentClient } from "../../../../server/src/plugins/deployment-clients";
import type { ComposioResult } from "../transport";
import type {
  AccountRow,
  CheckedAuthConfig,
  VendorAccountStatus,
  VendorAuthConfig,
  VendorTool,
  VendorToolkitDetail,
} from "../vendor-parse";

export type ComposioVendor = {
  tools: {
    list(query: {
      toolkit_slug: string;
      limit: number;
      toolkit_versions: "latest";
      cursor?: string;
    }): Promise<{ items?: unknown; next_cursor?: unknown } | null>;
    getRawComposioToolBySlug(
      slug: string,
      options?: { version?: string },
    ): Promise<VendorTool>;
    execute(
      slug: string,
      body: {
        arguments: Record<string, unknown>;
        userId: string;
        version: string;
        connectedAccountId?: string;
      },
    ): Promise<ComposioResult>;
  };
  toolkits: {
    list(query: {
      limit: number;
      sort_by: "usage";
      cursor?: string;
    }): Promise<{ items?: unknown; next_cursor?: unknown } | null>;
    retrieve(slug: string): Promise<VendorToolkitDetail>;
  };
  authConfigs: {
    list(query: {
      toolkit: string;
      limit: number;
      showDisabled: true;
      cursor?: string;
    }): Promise<{ items: VendorAuthConfig[]; nextCursor?: unknown }>;
    create(
      toolkit: string,
      options:
        | { type: "use_composio_managed_auth"; name: string }
        | {
            type: "use_custom_auth";
            authScheme: FieldScheme | "DCR_OAUTH";
            name: string;
            credentials: Record<string, never> | DeploymentClient;
          },
    ): Promise<{ id?: unknown } | null>;
    delete(id: string, params: { revoke_on_delete: true }): Promise<unknown>;
  };
  connectedAccounts: {
    list(query: {
      userIds: string[];
      toolkitSlugs: string[];
      statuses: VendorAccountStatus[];
      accountType: "ALL";
      authConfigIds?: string[];
      limit: number;
      cursor?: string;
    }): Promise<{ items: AccountRow[]; nextCursor?: unknown }>;
    link(
      userId: string,
      authConfigId: string,
      options: { callbackUrl: string; allowMultiple?: boolean },
    ): Promise<{ redirectUrl?: unknown }>;
    create(body: {
      auth_config: { id: string };
      connection: { user_id: string; state: unknown };
    }): Promise<{ id?: unknown; status?: unknown }>;
    delete(
      id: string,
      params: { revoke_on_delete: true },
    ): Promise<{ success?: unknown } | null | undefined>;
  };
};

export const CONFIG_SUFFIX = "(OpenBot)";
export const STATUSES_NAMED = 5;

export function madeHere(config: CheckedAuthConfig): boolean {
  return config.name.trimEnd().endsWith(CONFIG_SUFFIX);
}

export const CONNECTED: VendorAccountStatus[] = ["ACTIVE"];
export const REVOCABLE: VendorAccountStatus[] = [
  "INITIALIZING",
  "INITIATED",
  "ACTIVE",
  "FAILED",
  "EXPIRED",
  "INACTIVE",
];

export const DIRECTORY_TTL_MS = 10 * 60 * 1000;

export const VENDOR_OWN_TOOLKITS: ReadonlySet<string> = new Set([
  "composio",
  "composio_search",
  "browser_tool",
]);

export function copyOf(apps: Promise<BrokerApp[]>): Promise<BrokerApp[]> {
  return apps.then((held) =>
    held.map((app) => ({
      ...app,
      categories: [...app.categories],
      connection: { ...app.connection },
    })),
  );
}
