import { describe, expect, test } from "bun:test";
import type { AuditEventInput, AuditStore } from "../src/audit";
import { createAuth } from "../src/auth";
import {
  EMAIL_REFUSAL_MESSAGE,
  emailAddressAllowed,
  emailAllowed,
  emailDomainAllowed,
  normalizeEmail,
} from "../src/auth/email-domain";
import type { DeploymentConfig } from "../src/config";
import type { Database } from "../src/db/client";

// Why this exists at all, and what it cannot do, is in `server/src/auth/email-domain.ts`.
describe("whether an address may sign in", () => {
  test("an empty list admits everybody, so an upgrade locks nobody out", () => {
    expect(emailDomainAllowed("anyone@anywhere.test", [])).toBe(true);
    expect(emailDomainAllowed(null, [])).toBe(true);
  });

  test("a named domain admits its own and refuses the rest", () => {
    expect(emailDomainAllowed("a@example.com", ["example.com"])).toBe(true);
    expect(emailDomainAllowed("a@other.test", ["example.com"])).toBe(false);
  });

  test("both sides are reduced to one spelling before they are compared", () => {
    // The list as somebody writes it: quoted with an @, shouted, with a root dot.
    expect(emailDomainAllowed("a@example.com", ["@Example.COM."])).toBe(true);
    expect(emailDomainAllowed("A@EXAMPLE.COM.", ["example.com"])).toBe(true);
    // An IDN matches whichever way either side spells it, because both go through IDNA.
    expect(emailDomainAllowed("a@exämple.com", ["xn--exmple-cua.com"])).toBe(
      true,
    );
    expect(emailDomainAllowed("a@xn--exmple-cua.com", ["exämple.com"])).toBe(
      true,
    );
  });

  /**
   * The reason this is an exact match and not a suffix one.
   *
   * Every address below ends with the allowed domain as a string and none of them is at it. A
   * suffix check admits all four, which is the usual way a host rule fails.
   */
  test("does not admit a lookalike that merely ends with the domain", () => {
    for (const email of [
      "a@evil-example.com",
      "a@notexample.com",
      "a@example.com.attacker.test",
      "a@sub.example.com",
    ]) {
      expect(emailDomainAllowed(email, ["example.com"])).toBe(false);
    }
  });

  test("a quoted local part may carry an @, and an unquoted one may not", () => {
    // `"a@b"@example.com` is a legal address at example.com, so the last @ is the separator.
    expect(emailDomainAllowed('"a@b"@example.com', ["example.com"])).toBe(true);
    // `x@evil.test@example.com` is not an address at all. Reading it as the last @ says would
    // admit an attacker-chosen local part to a deployment that named example.com.
    expect(
      emailDomainAllowed("attacker@evil.test@example.com", ["example.com"]),
    ).toBe(false);
  });

  test("refuses an address it cannot read, once a list exists", () => {
    for (const value of [null, undefined, "", "person", "person@", "@x.test"]) {
      expect(emailDomainAllowed(value, ["example.com"])).toBe(false);
    }
  });

  test("an entry that names no domain matches nothing", () => {
    // config.ts refuses this at start-up rather than shipping it; belt and braces here.
    expect(emailDomainAllowed("a@example.com", [""])).toBe(false);
  });
});

describe("normalizeEmail", () => {
  test("trims, lower-cases local part, and normalises the domain", () => {
    expect(normalizeEmail("  Ari.Sylafeta@Gmail.COM.  ")).toBe(
      "ari.sylafeta@gmail.com",
    );
    expect(normalizeEmail("Alice@Exämple.com")).toBe(
      "alice@xn--exmple-cua.com",
    );
    expect(normalizeEmail('"a@b"@Example.COM')).toBe('"a@b"@example.com');
  });

  test("rejects malformed addresses and unquoted extra @", () => {
    for (const bad of [
      "",
      "   ",
      "person",
      "person@",
      "@gmail.com",
      "person@.",
      "attacker@evil.test@gmail.com",
      "ari.sylafeta@@gmail.com",
    ]) {
      expect(normalizeEmail(bad)).toBeUndefined();
    }
  });
});

describe("emailAddressAllowed and emailAllowed", () => {
  test("empty list admits everybody", () => {
    expect(emailAddressAllowed("anyone@anywhere.test", [])).toBe(true);
    expect(emailAddressAllowed(null, [])).toBe(true);
    expect(emailAllowed("anyone@anywhere.test", [], [])).toBe(true);
  });

  test("admits exact allowlisted emails case-insensitively and rejects lookalikes", () => {
    const allowed = ["ari.sylafeta@gmail.com", "teammate@example.com"];
    expect(emailAddressAllowed("ari.sylafeta@gmail.com", allowed)).toBe(true);
    expect(emailAddressAllowed("Ari.Sylafeta@GMAIL.COM", allowed)).toBe(true);
    expect(emailAddressAllowed("  teammate@example.com. ", allowed)).toBe(true);

    for (const rejected of [
      "ari.sylafeta+other@gmail.com",
      "attacker@gmail.com",
      "arisylafeta@gmail.com",
      "ari.sylafeta@googlemail.com",
      null,
      undefined,
      "",
      "not-an-email",
    ]) {
      expect(emailAddressAllowed(rejected, allowed)).toBe(false);
    }
  });

  test("emailAllowed requires both exact-email and domain lists when both are set", () => {
    expect(
      emailAllowed(
        "ari.sylafeta@gmail.com",
        ["ari.sylafeta@gmail.com", "teammate@example.com"],
        ["gmail.com"],
      ),
    ).toBe(true);
    expect(
      emailAllowed(
        "teammate@example.com",
        ["ari.sylafeta@gmail.com", "teammate@example.com"],
        ["gmail.com"],
      ),
    ).toBe(false);
    expect(
      emailAllowed(
        "attacker@gmail.com",
        ["ari.sylafeta@gmail.com"],
        ["gmail.com"],
      ),
    ).toBe(false);
  });
});

describe("auth exact-email allowlist hooks", () => {
  function buildAuth(allowedEmails: string[], userEmailForSession?: string) {
    const events: AuditEventInput[] = [];
    const auditStore = {
      insert: async (event: AuditEventInput) => {
        events.push(event);
      },
    } as unknown as AuditStore;
    const database = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () =>
              userEmailForSession ? [{ email: userEmailForSession }] : [],
          }),
        }),
      }),
    } as unknown as Database;
    const config = {
      auth: {
        baseUrl: "http://127.0.0.1:3001",
        secret: "x".repeat(40),
        trustedOrigins: ["http://localhost:3010"],
        initialAdminEmails: ["ari.sylafeta@gmail.com"],
        allowedEmails,
        allowedEmailDomains: [],
        google: { clientId: "id", clientSecret: "secret" },
      },
      keyEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
    } as unknown as DeploymentConfig;

    const auth = createAuth(config, database, async () => false, auditStore);
    return { auth, events };
  }

  test("user.create.before admits allowlisted emails case-insensitively and refuses lookalikes", async () => {
    const allowed = ["ari.sylafeta@gmail.com", "colleague@example.com"];
    const { auth, events } = buildAuth(allowed);
    const beforeCreateUser = auth.options.databaseHooks?.user?.create?.before;
    expect(beforeCreateUser).toBeDefined();

    expect(
      (await beforeCreateUser?.({
        email: "Ari.Sylafeta@GMAIL.COM",
      } as never)) as unknown,
    ).toEqual({ data: { email: "Ari.Sylafeta@GMAIL.COM" } });
    expect(
      (await beforeCreateUser?.({
        email: "colleague@example.com",
      } as never)) as unknown,
    ).toEqual({ data: { email: "colleague@example.com" } });
    expect(events).toHaveLength(0);

    for (const email of [
      "ari.sylafeta+other@gmail.com",
      "attacker@gmail.com",
    ]) {
      await expect(
        beforeCreateUser?.({ email } as never),
      ).rejects.toMatchObject({
        status: "FORBIDDEN",
        body: { message: EMAIL_REFUSAL_MESSAGE },
      });
    }

    expect(events).toEqual([
      {
        eventType: "session.refused",
        targetType: "person",
        payload: {
          email: "ari.sylafeta+other@gmail.com",
          reason: "email address not admitted by this deployment",
        },
      },
      {
        eventType: "session.refused",
        targetType: "person",
        payload: {
          email: "attacker@gmail.com",
          reason: "email address not admitted by this deployment",
        },
      },
    ]);
  });

  test("session.create.before refuses existing users removed from the exact-email allowlist", async () => {
    const { auth, events } = buildAuth(
      ["ari.sylafeta@gmail.com"],
      "attacker@gmail.com",
    );
    const beforeCreateSession =
      auth.options.databaseHooks?.session?.create?.before;
    expect(beforeCreateSession).toBeDefined();

    await expect(
      beforeCreateSession?.({ userId: "user-1" } as never),
    ).rejects.toMatchObject({
      status: "FORBIDDEN",
      body: { message: EMAIL_REFUSAL_MESSAGE },
    });

    expect(events).toEqual([
      {
        eventType: "session.refused",
        targetType: "person",
        targetId: "user-1",
        actorUserId: "user-1",
        payload: {
          email: "attacker@gmail.com",
          reason: "email address not admitted by this deployment",
        },
      },
    ]);
  });
});
