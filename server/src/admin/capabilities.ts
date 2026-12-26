import { currentEdition, PERSONAL_CAPABILITIES } from "../edition";
import {
  CAPABILITIES,
  CAPABILITY_LABELS,
  type Capability,
  type CapabilityAnswer,
  type CapabilityRow,
  DEFAULT_CAPABILITIES,
  isCapability,
  type Member,
} from "./capability-types";

export {
  CAPABILITIES,
  CAPABILITY_LABELS,
  type Capability,
  type CapabilityAnswer,
  type CapabilityRow,
  DEFAULT_CAPABILITIES,
  isCapability,
  type Member,
};

export function resolveCapability(
  rows: readonly CapabilityRow[],
  member: Member,
  capability: Capability,
): CapabilityAnswer {
  if (currentEdition() === "personal") {
    return {
      allowed: PERSONAL_CAPABILITIES[capability],
      decidedBy: "default",
      scopeId: "",
    };
  }
  const forCapability = rows.filter((row) => row.capability === capability);
  const widening = forCapability.find(
    (row) =>
      row.scopeKind === "group" &&
      row.allowed &&
      member.groups.includes(row.scopeId),
  );
  if (widening) {
    return { allowed: true, decidedBy: "group", scopeId: widening.scopeId };
  }
  const role = forCapability.find(
    (row) => row.scopeKind === "role" && row.scopeId === member.role,
  );
  if (role) {
    return { allowed: role.allowed, decidedBy: "role", scopeId: role.scopeId };
  }
  const organization = forCapability.find(
    (row) => row.scopeKind === "organization",
  );
  if (organization) {
    return {
      allowed: organization.allowed,
      decidedBy: "organization",
      scopeId: "",
    };
  }
  return {
    allowed: DEFAULT_CAPABILITIES[capability],
    decidedBy: "default",
    scopeId: "",
  };
}

export function resolveAllCapabilities(
  rows: readonly CapabilityRow[],
  member: Member,
): Record<Capability, boolean> {
  return Object.fromEntries(
    CAPABILITIES.map((capability) => [
      capability,
      resolveCapability(rows, member, capability).allowed,
    ]),
  ) as Record<Capability, boolean>;
}

export function capabilityRefusal(capability: Capability): string {
  if (currentEdition() === "personal")
    return `"${CAPABILITY_LABELS[capability].title}" isn't part of Supabots Personal, so that wasn't done.`;
  return `An admin has turned off "${CAPABILITY_LABELS[capability].title}" for you, so that wasn't done.`;
}
