import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { getTableName } from "drizzle-orm";
import { getTableConfig, pgTable, text } from "drizzle-orm/pg-core";
import ts from "typescript";
import { z } from "zod";
import type {
  ActionKind as DomainActionKind,
  ActionKindPolicy as DomainActionKindPolicy,
  ApprovalAction as DomainApprovalAction,
  ApprovalDecision as DomainApprovalDecision,
  HostCommandPolicy as DomainHostCommandPolicy,
  RuleBehaviour as DomainRuleBehaviour,
} from "../../src/approvals/types";
import type { AuditEventType } from "../../src/audit";
import { auditSink } from "../../src/audit/sink";
import type { RuleLabel as DomainRuleLabel } from "../../src/computer/policy";
import * as schema from "../../src/db/schema";
import type {
  ActionKind,
  ActionKindPolicy,
  ApprovalAction,
  ApprovalDecision,
  BindingTransport,
  DeliveryKind,
  DeliveryScope,
  DeliveryState,
  HostCommandPolicy,
  MemoryFormedBy,
  MemoryKind,
  MemoryReviewState,
  MemoryScope,
  MemorySyncStatus,
  PersistedAuditEventType,
  ProactiveRunOutcome,
  ProactiveRunStatus,
  ProactiveRunTrigger,
  ProactiveSkipReason,
  ResponsibilityContinuation,
  ResponsibilitySource,
  ResponsibilitySubscription,
  RuleBehaviour,
  RuleLabel,
  SignInMethod,
  SignInStatus,
  SuggestionStatus,
  TriggerConfig,
  TriggerKind,
} from "../../src/db/schema/column-types";
import { groupBotThreads, groupMessages } from "../../src/db/schema/group";
import { typedJsonb } from "../../src/db/schema/json";
import type {
  BindingTransport as DomainBindingTransport,
  DeliveryKind as DomainDeliveryKind,
  DeliveryScope as DomainDeliveryScope,
  DeliveryState as DomainDeliveryState,
} from "../../src/delivery/types";
import { createKeyedEventHub } from "../../src/lib/event-hub";
import type { MemoryRecord, MemorySource } from "../../src/memory/types";
import type {
  SignInMethod as DomainSignInMethod,
  SignInStatus as DomainSignInStatus,
} from "../../src/passwords/types";
import type {
  ProactiveRunOutcome as DomainProactiveRunOutcome,
  ProactiveRunTrigger as DomainProactiveRunTrigger,
  ProactiveSkipReason as DomainProactiveSkipReason,
} from "../../src/proactive/contracts";
import type {
  ProactiveRunStatus as DomainProactiveRunStatus,
  SuggestionStatus as DomainSuggestionStatus,
} from "../../src/proactive/types";
import type {
  TriggerConfig as DomainTriggerConfig,
  TriggerKind as DomainTriggerKind,
} from "../../src/responsibilities/triggers";
import type {
  ResponsibilityContinuation as DomainResponsibilityContinuation,
  ResponsibilitySource as DomainResponsibilitySource,
  ResponsibilitySubscription as DomainResponsibilitySubscription,
} from "../../src/responsibilities/types";

type AssertEqual<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : never
  : never;

// Compile-time guarantees that leaf persisted types stay 100% structurally identical to domain types.
const _parityChecks: readonly true[] = [
  true as AssertEqual<PersistedAuditEventType, AuditEventType>,
  true as AssertEqual<ActionKind, DomainActionKind>,
  true as AssertEqual<ActionKindPolicy, DomainActionKindPolicy>,
  true as AssertEqual<ApprovalDecision, DomainApprovalDecision>,
  true as AssertEqual<HostCommandPolicy, DomainHostCommandPolicy>,
  true as AssertEqual<RuleBehaviour, DomainRuleBehaviour>,
  true as AssertEqual<ApprovalAction, DomainApprovalAction>,
  true as AssertEqual<RuleLabel, DomainRuleLabel>,
  true as AssertEqual<BindingTransport, DomainBindingTransport>,
  true as AssertEqual<DeliveryKind, DomainDeliveryKind>,
  true as AssertEqual<DeliveryScope, DomainDeliveryScope>,
  true as AssertEqual<DeliveryState, DomainDeliveryState>,
  true as AssertEqual<MemorySyncStatus, MemorySource["syncStatus"]>,
  true as AssertEqual<MemoryReviewState, MemoryRecord["reviewState"]>,
  true as AssertEqual<MemoryFormedBy, MemoryRecord["formedBy"]>,
  true as AssertEqual<MemoryScope, MemoryRecord["scope"]>,
  true as AssertEqual<MemoryKind, MemoryRecord["kind"]>,
  true as AssertEqual<SignInStatus, DomainSignInStatus>,
  true as AssertEqual<SignInMethod, DomainSignInMethod>,
  true as AssertEqual<ProactiveRunStatus, DomainProactiveRunStatus>,
  true as AssertEqual<SuggestionStatus, DomainSuggestionStatus>,
  true as AssertEqual<ProactiveRunTrigger, DomainProactiveRunTrigger>,
  true as AssertEqual<ProactiveRunOutcome, DomainProactiveRunOutcome>,
  true as AssertEqual<ProactiveSkipReason, DomainProactiveSkipReason>,
  true as AssertEqual<ResponsibilitySource, DomainResponsibilitySource>,
  true as AssertEqual<
    ResponsibilitySubscription,
    DomainResponsibilitySubscription
  >,
  true as AssertEqual<
    ResponsibilityContinuation,
    DomainResponsibilityContinuation
  >,
  true as AssertEqual<TriggerKind, DomainTriggerKind>,
  true as AssertEqual<TriggerConfig, DomainTriggerConfig>,
];

function extractImports(filePath: string, sourceText: string): string[] {
  const sf = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
  );
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specifiers;
}

describe("db/schema acyclic leaf invariants", () => {
  test("zero schema files import upward into server domain modules", async () => {
    const schemaDir = path.resolve(import.meta.dir, "../../src/db/schema");
    const entries = await readdir(schemaDir);
    const tsFiles = entries.filter((name) => name.endsWith(".ts")).sort();
    expect(tsFiles.length).toBeGreaterThan(10);

    const violations: Array<{ file: string; specifier: string }> = [];
    for (const fileName of tsFiles) {
      const absPath = path.join(schemaDir, fileName);
      const relPath = `server/src/db/schema/${fileName}`;
      const text = await readFile(absPath, "utf8");
      for (const specifier of extractImports(relPath, text)) {
        if (specifier.startsWith(".")) {
          const resolved = path.posix.normalize(
            path.posix.join(path.posix.dirname(relPath), specifier),
          );
          const allowed =
            resolved === "server/src/db" ||
            resolved.startsWith("server/src/db/") ||
            resolved === "shared" ||
            resolved.startsWith("shared/");
          if (!allowed) {
            violations.push({ file: relPath, specifier });
          }
        } else if (specifier.startsWith("server/")) {
          violations.push({ file: relPath, specifier });
        }
      }
    }

    expect(violations).toEqual([]);
    expect(_parityChecks.every(Boolean)).toBe(true);
  });

  test("group.ts tables remain intact and re-exported by db/schema", () => {
    expect(getTableName(groupBotThreads)).toBe("group_bot_threads");
    expect(getTableName(groupMessages)).toBe("group_messages");
    expect(schema.groupBotThreads).toBe(groupBotThreads);
    expect(schema.groupMessages).toBe(groupMessages);
  });

  test("typedJsonb serializes once and validates with optional Zod schema", () => {
    const payloadSchema = z.object({
      count: z.number().int().nonnegative(),
      label: z.string().min(1),
    });
    const probeTable = pgTable("probe_typed_jsonb", {
      id: text("id").primaryKey(),
      plain: typedJsonb<{ ok: boolean }>("plain").notNull(),
      checked: typedJsonb("checked", payloadSchema).notNull(),
    });
    const { columns } = getTableConfig(probeTable);
    const plainCol = columns.find((col) => col.name === "plain");
    const checkedCol = columns.find((col) => col.name === "checked");

    expect(plainCol?.getSQLType()).toBe("jsonb");
    expect(checkedCol?.getSQLType()).toBe("jsonb");

    // Must pass object straight through without double JSON.stringify
    const raw = { ok: true };
    expect(plainCol?.mapToDriverValue(raw)).toBe(raw);
    expect(plainCol?.mapFromDriverValue(raw)).toEqual({ ok: true });

    expect(checkedCol?.mapFromDriverValue({ count: 3, label: "ok" })).toEqual({
      count: 3,
      label: "ok",
    });
    expect(() =>
      checkedCol?.mapFromDriverValue({ count: -1, label: "" }),
    ).toThrow();
  });
});

describe("lib/event-hub keyed pub/sub", () => {
  test("fans out per key, cleans up on idempotent unsubscribe, isolates errors, and enforces subscriber cap", () => {
    const errors: Array<{ key: string; message: string }> = [];
    const hub = createKeyedEventHub<{ kind: string; n: number }>({
      maxSubscribersPerKey: 2,
      onListenerError: (err, key) => {
        errors.push({
          key,
          message: err instanceof Error ? err.message : String(err),
        });
      },
    });

    const receivedA: number[] = [];
    const receivedB: number[] = [];

    const unsubA = hub.subscribe("k1", (event) => {
      receivedA.push(event.n);
      if (event.n === 2) {
        unsubA();
      }
    });
    const unsubThrow = hub.subscribe("k1", (event) => {
      if (event.n === 1) throw new Error("boom");
      receivedB.push(event.n);
    });

    expect(hub.subscriberCount("k1")).toBe(2);
    expect(hub.subscriberCount("other")).toBe(0);
    expect(() => hub.subscribe("k1", () => {})).toThrow(RangeError);

    hub.publish("k1", { kind: "tick", n: 1 });
    hub.publish("k1", { kind: "tick", n: 2 });
    hub.publish("k1", { kind: "tick", n: 3 });

    expect(receivedA).toEqual([1, 2]);
    expect(receivedB).toEqual([2, 3]);
    expect(errors).toEqual([{ key: "k1", message: "boom" }]);
    expect(hub.subscriberCount("k1")).toBe(1);

    // Idempotent unsubscribe
    unsubA();
    expect(hub.subscriberCount("k1")).toBe(1);
    unsubThrow();
    expect(hub.subscriberCount("k1")).toBe(0);
  });

  test("rejects non-positive maxSubscribersPerKey", () => {
    expect(() => createKeyedEventHub({ maxSubscribersPerKey: 0 })).toThrow(
      RangeError,
    );
    expect(() => createKeyedEventHub({ maxSubscribersPerKey: 1.5 })).toThrow(
      RangeError,
    );
  });
});

describe("audit/sink zero-DB leaf contract", () => {
  test("audit/sink.ts has zero db/ or drizzle-orm imports and redacts AuditEventRecord payloads", async () => {
    const sinkPath = path.resolve(import.meta.dir, "../../src/audit/sink.ts");
    const sinkText = await readFile(sinkPath, "utf8");
    const imports = extractImports("server/src/audit/sink.ts", sinkText);
    for (const specifier of imports) {
      expect(specifier).not.toContain("db/");
      expect(specifier).not.toContain("drizzle-orm");
    }

    const recorded: unknown[] = [];
    const sink = auditSink({
      insert: async (event) => {
        recorded.push(event);
      },
    });
    await sink.record({
      eventType: "agent.dial_refused",
      actorId: "u-1",
      targetType: "agent",
      targetId: "bot-1",
      payload: { host: "169.254.169.254", apiKey: "secret-key" },
    });
    expect(recorded).toEqual([
      {
        eventType: "agent.dial_refused",
        actorUserId: "u-1",
        targetType: "agent",
        targetId: "bot-1",
        payload: { host: "169.254.169.254", apiKey: "[REDACTED]" },
      },
    ]);
  });
});
