import { describe, expect, it } from "vitest";
import { getDictionary } from "./dictionaries";
import en from "./dictionaries/en.json";
import { SHIPPED_LOCALES } from "./locales";

// Every language has every string English has, and no other, with the same placeholders: the
// typecheck catches a missing key; this catches an extra one, a placeholder lost or renamed in
// translation, and a plural form the language doesn't have.

type Tree = { [key: string]: string | Tree };

function strings(tree: Tree, prefix = ""): Map<string, string> {
  const found = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") found.set(path, value);
    else for (const [inner, text] of strings(value, path)) found.set(inner, text);
  }
  return found;
}

const placeholders = (text: string) => [...text.matchAll(/\{\w+\}/g)].map(([name]) => name).sort();

const PLURAL_KEYS = new Set(["zero", "one", "two", "few", "many", "other"]);

describe.each(SHIPPED_LOCALES)("the %s dictionary's text", (locale) => {
  it("is whole UTF-8, not text decoded with the wrong character set", async () => {
    const all = [...strings((await getDictionary(locale)) as Tree).values()].join("\n");
    // "…" read as Windows-1252 is "â€¦"; "é" is "Ã©".
    expect(all).not.toMatch(/â€|Ã[\u0080-\u00bf]|\uFFFD/);
  });
});

describe.each(SHIPPED_LOCALES.filter((locale) => locale !== "en"))(
  "the %s dictionary",
  (locale) => {
    it("has exactly English's strings, each with English's placeholders", async () => {
      const english = strings(en as Tree);
      const translated = strings((await getDictionary(locale)) as Tree);
      expect([...translated.keys()]).toEqual([...english.keys()]);
      for (const [path, text] of english) {
        const translation = translated.get(path) ?? "";
        // Empty only where English is (an alert with no title).
        expect.soft(translation.trim() === "", path).toBe(text.trim() === "");
        expect.soft(placeholders(translation), path).toEqual(placeholders(text));
      }
    });

    it("has only plural forms the language uses", async () => {
      const used = new Set<string>(new Intl.PluralRules(locale).resolvedOptions().pluralCategories);
      for (const path of strings((await getDictionary(locale)) as Tree).keys()) {
        const last = path.split(".").at(-1) ?? "";
        if (PLURAL_KEYS.has(last)) expect.soft(used.has(last) || last === "other", path).toBe(true);
      }
    });
  },
);
