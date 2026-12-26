import { describe, expect, test } from "bun:test";
import {
  DEFAULT_EGRESS_DESTINATIONS,
  EGRESS_MODES,
  egressDecision,
  isAlwaysDenied,
  needsResolution,
  parseEgressPolicy,
  parseEgressRules,
} from "./egress";

describe("shared/egress — pure L0 network policy engine", () => {
  test("blocks cloud metadata and link-local IPv4, IPv6, IPv4-mapped, and NAT64 under allow_all", () => {
    const allowAll = { mode: "allow_all" as const, rules: [] };
    const blocked = [
      "169.254.169.254",
      "169.254.0.1",
      "100.100.100.200",
      "fe80::1",
      "[fe80::dead:beef]",
      "fd00:ec2::254",
      "fd20:ce::254",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "64:ff9b::169.254.169.254",
      "64:ff9b::a9fe:a9fe",
      "64:ff9b::100.100.100.200",
    ];
    for (const addr of blocked) {
      expect(isAlwaysDenied(addr)).toBe(true);
      expect(egressDecision(allowAll, addr, 80).allowed).toBe(false);
    }
    // Resolved metadata address behind an innocent hostname is still blocked
    expect(
      egressDecision(allowAll, "innocent.example", 80, ["169.254.169.254"])
        .allowed,
    ).toBe(false);
    expect(isAlwaysDenied("8.8.8.8")).toBe(false);
    expect(isAlwaysDenied("2001:db8::1")).toBe(false);
  });

  test("validates domains, wildcards, ports, defaults, and IPv4/IPv6 CIDR ranges", () => {
    expect(EGRESS_MODES).toContain("defaults_plus_allowlist");
    expect(DEFAULT_EGRESS_DESTINATIONS).toContain("github.com");

    const parsed = parseEgressPolicy({
      mode: "allowlist_only",
      rules: [
        { type: "domain", value: "Example.COM.", ports: "443, 8000-8010" },
        { type: "domain", value: "*.internal.test" },
        { type: "cidr", value: "10.0.0.0/8", ports: "5432" },
        { type: "cidr", value: "2001:db8::/32" },
      ],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(egressDecision(parsed.policy, "api.example.com", 443).allowed).toBe(
      true,
    );
    expect(egressDecision(parsed.policy, "api.example.com", 80).allowed).toBe(
      false,
    );
    expect(
      egressDecision(parsed.policy, "svc.internal.test", 8080).allowed,
    ).toBe(true);
    expect(egressDecision(parsed.policy, "internal.test", 8080).allowed).toBe(
      false,
    );
    expect(egressDecision(parsed.policy, "10.2.3.4", 5432).allowed).toBe(true);
    expect(egressDecision(parsed.policy, "10.2.3.4", 443).allowed).toBe(false);
    expect(egressDecision(parsed.policy, "2001:db8::1", 443).allowed).toBe(
      true,
    );
    expect(
      egressDecision(parsed.policy, "db.local", 5432, ["10.1.1.1", "10.1.1.2"])
        .allowed,
    ).toBe(true);
    expect(
      egressDecision(parsed.policy, "db.local", 5432, ["10.1.1.1", "1.1.1.1"])
        .allowed,
    ).toBe(false);
    expect(needsResolution(parsed.policy, "db.local")).toBe(true);
    expect(needsResolution(parsed.policy, "10.1.1.1")).toBe(false);
  });

  test("rejects malformed rules, zone IDs, and invalid modes fail-closed", () => {
    expect(
      parseEgressRules([{ type: "cidr", value: "fe80::1%eth0/64" }]).ok,
    ).toBe(false);
    expect(parseEgressRules([{ type: "cidr", value: "10.0.0.1/" }]).ok).toBe(
      false,
    );
    expect(parseEgressRules([{ type: "domain", value: "bad host!" }]).ok).toBe(
      false,
    );
    expect(
      parseEgressRules([
        { type: "domain", value: "example.com", ports: "https" },
      ]).ok,
    ).toBe(false);
    expect(parseEgressPolicy({ mode: "bogus", rules: [] }).ok).toBe(false);
  });
});
