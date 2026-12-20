import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RENAMED_SKIN_IDS } from "@openbot/shared/user-preferences";
import { SKINS } from "../src/skins/registry";
import {
  applySkin,
  DEFAULT_SKIN,
  parseStoredSkin,
  reconcileSkin,
  SKIN_STORAGE_KEY,
} from "../src/skins/store";
import { SKIN_IDS } from "../src/skins/types";

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

const skinned = SKIN_IDS.filter((id) => id !== DEFAULT_SKIN);

describe("skin preference", () => {
  test("a stored skin is used only when OpenBot ships it", () => {
    for (const id of SKIN_IDS) expect(parseStoredSkin(id)).toBe(id);
    expect(parseStoredSkin(null)).toBe(DEFAULT_SKIN);
    expect(parseStoredSkin("")).toBe(DEFAULT_SKIN);
    expect(parseStoredSkin("retired-skin")).toBe(DEFAULT_SKIN);
  });

  test("choosing a skin stores it and names it on the document", () => {
    const writes: Array<[string, string]> = [];
    const roots: Array<string | null> = [];
    const effects = {
      setStoredValue: (key: string, value: string) => writes.push([key, value]),
      setRootSkin: (id: string | null) => roots.push(id),
    };

    applySkin("tokyo-night", effects);
    applySkin(DEFAULT_SKIN, effects);

    expect(writes).toEqual([
      [SKIN_STORAGE_KEY, "tokyo-night"],
      [SKIN_STORAGE_KEY, DEFAULT_SKIN],
    ]);
    // The default clears the attribute, so no skin's rules can match OpenBot's own look.
    expect(roots).toEqual(["tokyo-night", null]);
  });

  test("a skin this build no longer ships is cleared from the document on load", () => {
    const roots: Array<string | null> = [];
    const setRootSkin = (id: string | null) => roots.push(id);

    expect(reconcileSkin("retired-skin", { setRootSkin })).toBe(DEFAULT_SKIN);
    expect(reconcileSkin("openfuse", { setRootSkin })).toBe(DEFAULT_SKIN);
    expect(reconcileSkin("synthwave84", { setRootSkin })).toBe("synthwave84");
    expect(roots).toEqual([null, null, "synthwave84"]);
  });

  test("a skin saved under a retired legacy id falls back to the default skin", () => {
    const roots: Array<string | null> = [];
    const setRootSkin = (id: string | null) => roots.push(id);

    for (const [old, now] of Object.entries(RENAMED_SKIN_IDS)) {
      expect(parseStoredSkin(old)).toBe(now);
      expect(reconcileSkin(old, { setRootSkin })).toBe(now);
    }
    for (const retired of ["openduet", "opendots", "openfuse", "openmuse"]) {
      expect(parseStoredSkin(retired)).toBe(DEFAULT_SKIN);
    }
    expect(roots).toEqual(Object.values(RENAMED_SKIN_IDS));
  });

  test("every skin is registered under its own id", () => {
    for (const id of SKIN_IDS) expect(SKINS[id].id).toBe(id);
  });
});

describe("pre-paint skin boot", () => {
  const html = read("../index.html");

  test("the boot script reads the same storage key the app writes", () => {
    expect(html).toContain(SKIN_STORAGE_KEY);
    expect(html).toContain("dataset.skin");
  });

  /** Runs the inline boot script with `stored` under the skin key, and returns `<html data-skin>`. */
  function bootWith(stored: string | null): string | undefined {
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    if (!script) throw new Error("index.html has no inline boot script");
    const root = {
      classList: { toggle: () => {} },
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
    };
    const window = {
      localStorage: {
        getItem: (key: string) => (key === SKIN_STORAGE_KEY ? stored : null),
      },
    };
    new Function("window", "document", script)(window, {
      documentElement: root,
    });
    return root.dataset.skin;
  }

  test("the boot script paints the skin saved, and a renamed skin under its new id", () => {
    for (const id of skinned) expect(bootWith(id)).toBe(id);
    expect(bootWith(DEFAULT_SKIN)).toBeUndefined();
    expect(bootWith(null)).toBeUndefined();
    for (const [old, now] of Object.entries(RENAMED_SKIN_IDS)) {
      expect(bootWith(old)).toBe(now);
    }
  });
});

/*
 * Top-level rules of a stylesheet, with the selectors of rules nested in `@media` or `@supports`
 * flattened in, and the at-rules that hold no selectors (`@keyframes`, `@font-face`, `@theme`,
 * `@property`) left out.
 */
function selectors(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") {
      if (depth === 0) {
        const head = text.slice(start, i).trim();
        const close = matching(text, i);
        if (/^@(media|supports|layer)\b/.test(head)) {
          found.push(...selectors(text.slice(i + 1, close)));
        } else if (!head.startsWith("@")) {
          found.push(head);
        }
        i = close;
        start = close + 1;
        continue;
      }
      depth++;
    } else if (text[i] === ";" && depth === 0) {
      start = i + 1;
    }
  }
  return found;
}

function matching(text: string, open: number) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) return i;
  }
  throw new Error("Unbalanced braces");
}

function declaredTokens(css: string, selector: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const tokens = new Set<string>();
  for (const block of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const heads = block[1].split(",").map((head) => head.trim());
    if (!heads.includes(selector)) continue;
    for (const token of block[2].matchAll(/(--[\w-]+)\s*:/g)) {
      tokens.add(token[1]);
    }
  }
  return tokens;
}

function splitTopLevelCommas(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i++) {
    if (selector[i] === "(") depth++;
    else if (selector[i] === ")") depth--;
    else if (selector[i] === "," && depth === 0) {
      parts.push(selector.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(selector.slice(start));
  return parts;
}

describe("skin stylesheets", () => {
  const index = read("../src/skins/skins.css");
  const themes = read("../src/skins/vscode-themes.css");

  test("vscode-themes.css is loaded by skins.css", () => {
    expect(index).toContain("./vscode-themes.css");
  });

  test("theme rules never style the default skin", () => {
    for (const selector of selectors(themes)) {
      for (const part of splitTopLevelCommas(selector)) {
        expect(part).toMatch(/\[data-skin(=["'][^"']+["'])?\]/);
      }
    }
  });

  test.each(skinned)("%s defines light and dark token blocks", (id) => {
    const light = declaredTokens(themes, `:root[data-skin="${id}"]`);
    const dark = declaredTokens(themes, `:root[data-skin="${id}"].dark`);
    expect(light.size).toBeGreaterThan(0);
    expect(dark.size).toBeGreaterThan(0);
    expect([...light].filter((token) => !dark.has(token))).toEqual([]);
  });
});
