import { describe, expect, test } from "bun:test";
import * as actionCards from "@openbot/shared/action-cards";
import * as avatars from "@openbot/shared/avatars";
import * as backgroundAgents from "@openbot/shared/background-agents";
import * as chat from "@openbot/shared/chat";
import * as contracts from "@openbot/shared/contracts";
import * as egress from "@openbot/shared/egress";
import modelProvidersJson from "@openbot/shared/model-providers.json";
import * as providers from "@openbot/shared/providers";
import sharedPkg from "../package.json";

describe("@openbot/shared curated L0 subpath exports", () => {
  test("declares sideEffects: false and resolves all curated semantic subpaths", () => {
    expect(sharedPkg.sideEffects).toBe(false);
    expect(typeof avatars.randomBotAvatarDesign).toBe("function");
    expect(typeof avatars.deriveSeededBotAvatarDesign).toBe("function");
    expect(typeof actionCards.defineActionCard).toBe("function");
    expect(typeof actionCards.computeActionCardDigest).toBe("function");
    expect(typeof actionCards.ActionCardSchema.safeParse).toBe("function");
    expect(typeof egress.egressDecision).toBe("function");
    expect(typeof egress.parseEgressPolicy).toBe("function");
    expect(typeof backgroundAgents.listBuiltinBackgroundAgentManifests).toBe(
      "function",
    );
    expect(Array.isArray(providers.PROVIDER_IDS)).toBe(true);
    expect(Array.isArray(providers.CAPABILITY_PROVIDER_IDS)).toBe(true);
    expect(typeof chat.classifyRunError).toBe("function");
    expect(typeof contracts.parseClientHeader).toBe("function");
    expect(typeof modelProvidersJson.providers).toBe("object");
  });
});
