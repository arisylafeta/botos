import {
  type AuthMode,
  AuthModeSchema,
  type BackgroundAgentCommandConfig,
  BackgroundAgentCommandConfigSchema,
  type BackgroundAgentDriverId,
  BackgroundAgentDriverSchema,
  type BackgroundAgentLimitsConfig,
  BackgroundAgentLimitsConfigSchema,
  type BackgroundAgentRemoteConfig,
  BackgroundAgentRemoteConfigSchema,
  BackgroundAgentSlugSchema,
  type BackgroundAgentStatus,
  BackgroundAgentStatusSchema,
  type DriverCapabilities,
  DriverCapabilitiesSchema,
  type ExecutionLocality,
  ExecutionLocalitySchema,
} from "@openbot/shared/background-agents";
import { z } from "zod";
import type { DnsLookup } from "../../agents/endpoint";
import type { AuditStore } from "../../audit";
import type { CredentialStore } from "../../credentials";
import type { Database } from "../../db/client";
import type { BotGrantPolicy } from "../actor-types";
import { BgAgentValidationError } from "../errors";

export const BG_AGENT_CREDENTIAL_PROVIDERS = {
  outbound: "bg-agent-outbound",
  webhook: "bg-agent-webhook",
  device_key: "bg-agent-device-key",
} as const;

export type BgAgentCredentialSlot = keyof typeof BG_AGENT_CREDENTIAL_PROVIDERS;

export type BackgroundAgentDto = {
  id: string;
  ownerUserId: string | null;
  visibility: "public" | "private";
  defaultBotId: string | null;
  manifestId: string | null;
  name: string;
  slug: string;
  description: string;
  driver: BackgroundAgentDriverId;
  executionLocality: ExecutionLocality;
  authMode: AuthMode;
  hostId: string | null;
  endpointUrl: string | null;
  commandConfig: BackgroundAgentCommandConfig | null;
  remoteConfig: BackgroundAgentRemoteConfig | null;
  capabilities: Partial<DriverCapabilities>;
  limitsConfig: BackgroundAgentLimitsConfig;
  grantedBotIds: string[];
  grantPolicies: Record<string, BotGrantPolicy>;
  hasOutboundCredential: boolean;
  hasWebhookSecret: boolean;
  hasDeviceCredential: boolean;
  hasCallbackToken: boolean;
  callbackTokenIssuedAt: string | null;
  allowProactiveNotify: boolean;
  status: BackgroundAgentStatus;
  lastHeartbeatAt: string | null;
  lastProbeAt: string | null;
  lastError: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type BackgroundAgentBotGrantDto = {
  backgroundAgentId: string;
  botId: string;
  policy: BotGrantPolicy;
  grantedBy: string | null;
  grantedAs: "admin" | "owner" | null;
  grantedAt: string;
};

export type BgAgentEndpointOptions = {
  allowPrivateHosts?: boolean;
  allowedHosts?: ReadonlySet<string>;
  dnsLookup?: DnsLookup;
};

export type BgAgentRegistryStoreDeps = {
  database: Database;
  credentialStore: CredentialStore;
  encryptionKey: string;
  auditStore: AuditStore;
  endpointOptions?: BgAgentEndpointOptions;
  allowLocalHostSubprocess?: boolean;
};

export type VerifiedBot = {
  id: string;
  ownerUserId: string | null;
  visibility: "public" | "private" | null;
};

const VisibilitySchema = z.enum(["public", "private"]);

const sharedMutableFields = {
  slug: z.string().trim().min(1).max(64).optional(),
  manifestId: BackgroundAgentSlugSchema.nullable().optional(),
  defaultBotId: z.string().trim().min(1).nullable().optional(),
  hostId: z.string().trim().min(1).max(128).nullable().optional(),
  endpointUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  commandConfig: BackgroundAgentCommandConfigSchema.nullable().optional(),
  remoteConfig: BackgroundAgentRemoteConfigSchema.nullable().optional(),
  capabilities: DriverCapabilitiesSchema.partial().optional(),
  limitsConfig: BackgroundAgentLimitsConfigSchema.partial().optional(),
};

export const CreateBackgroundAgentInputSchema = z.object({
  ...sharedMutableFields,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(1000).default(""),
  visibility: VisibilitySchema.default("private"),
  driver: BackgroundAgentDriverSchema,
  executionLocality: ExecutionLocalitySchema,
  authMode: AuthModeSchema.default("api_key"),
  outboundSecret: z.string().min(1).max(8192).optional(),
  webhookSecret: z.string().min(1).max(8192).optional(),
  deviceKey: z.string().min(1).max(16_384).optional(),
  issueCallbackToken: z.boolean().optional(),
  allowProactiveNotify: z.boolean().default(true),
  enabled: z.boolean().default(true),
  grantBotIds: z.array(z.string().trim().min(1)).max(50).optional(),
});

export type CreateBackgroundAgentInput = z.input<
  typeof CreateBackgroundAgentInputSchema
>;

export const UpdateBackgroundAgentInputSchema = z.object({
  ...sharedMutableFields,
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(1000).optional(),
  visibility: VisibilitySchema.optional(),
  driver: BackgroundAgentDriverSchema.optional(),
  executionLocality: ExecutionLocalitySchema.optional(),
  authMode: AuthModeSchema.optional(),
  /** Non-empty string to set/rotate, `null` to revoke, omit to leave unchanged. */
  outboundSecret: z.string().min(1).max(8192).nullable().optional(),
  webhookSecret: z.string().min(1).max(8192).nullable().optional(),
  deviceKey: z.string().min(1).max(16_384).nullable().optional(),
  allowProactiveNotify: z.boolean().optional(),
  status: BackgroundAgentStatusSchema.optional(),
  enabled: z.boolean().optional(),
});

export type UpdateBackgroundAgentInput = z.input<
  typeof UpdateBackgroundAgentInputSchema
>;

export function deriveSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function parseStoreInputOrThrow<T extends z.ZodType>(
  schema: T,
  raw: unknown,
  fallbackMessage: string,
): z.output<T> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BgAgentValidationError(
      `${issue?.path.join(".") || "input"}: ${issue?.message ?? fallbackMessage}`,
    );
  }
  return parsed.data;
}

export function parseSlugOrThrow(candidate: string): string {
  const parsed = BackgroundAgentSlugSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new BgAgentValidationError(
      parsed.error.issues[0]?.message ?? "Invalid slug.",
    );
  }
  return parsed.data;
}
