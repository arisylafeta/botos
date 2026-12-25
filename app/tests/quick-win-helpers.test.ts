import { describe, expect, test } from "bun:test";
import { diffRows } from "@/components/channels/coding-tool-cards";
import { cva } from "@/lib/cva";
import { clsx } from "@/lib/utils";

describe("diffRows (in-house LCS line diff)", () => {
  test("returns empty for identical text", () => {
    expect(diffRows("a\nb\n", "a\nb\n")).toEqual([]);
  });

  test("handles new file writes and full deletions", () => {
    expect(diffRows("", "one\ntwo\n")).toEqual([
      { kind: "add", text: "one" },
      { kind: "add", text: "two" },
    ]);
    expect(diffRows("one\ntwo\n", "")).toEqual([
      { kind: "del", text: "one" },
      { kind: "del", text: "two" },
    ]);
  });

  test("keeps up to 3 lines of context and inserts a gap between distant hunks", () => {
    const before = Array.from({ length: 14 }, (_, i) => `line ${i + 1}`).join(
      "\n",
    );
    const afterLines = Array.from({ length: 14 }, (_, i) => `line ${i + 1}`);
    afterLines[0] = "LINE 1";
    afterLines[13] = "LINE 14";
    const rows = diffRows(before, afterLines.join("\n"));

    expect(rows).toEqual([
      { kind: "del", text: "line 1" },
      { kind: "add", text: "LINE 1" },
      { kind: "same", text: "line 2" },
      { kind: "same", text: "line 3" },
      { kind: "same", text: "line 4" },
      { kind: "gap", text: "" },
      { kind: "same", text: "line 11" },
      { kind: "same", text: "line 12" },
      { kind: "same", text: "line 13" },
      { kind: "del", text: "line 14" },
      { kind: "add", text: "LINE 14" },
    ]);
  });
});

describe("clsx and cva replacements", () => {
  test("clsx joins strings, numbers, arrays, and truthy object keys", () => {
    expect(
      clsx("a", false, null, undefined, 0, ["b", { c: true, d: false }], "e"),
    ).toBe("a b c e");
  });

  test("cva resolves variants, defaultVariants, compoundVariants, and overrides", () => {
    const badge = cva("base", {
      variants: {
        tone: { neutral: "bg-muted", accent: "bg-primary" },
        dense: { true: "px-1", false: "px-2" },
      },
      compoundVariants: [
        { tone: "accent", dense: true, class: "font-semibold" },
      ],
      defaultVariants: { tone: "neutral", dense: false },
    });

    expect(badge()).toBe("base bg-muted px-2");
    expect(badge({ tone: "accent", dense: true, className: "extra" })).toBe(
      "base bg-primary px-1 font-semibold extra",
    );
    expect(badge({ tone: null })).toBe("base px-2");
  });
});
