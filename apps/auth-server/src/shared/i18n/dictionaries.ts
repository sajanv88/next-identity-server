import "server-only";
import type { Locale } from "./locales";

// One dictionary per language, loaded on the server only, as Next's internationalization guide
// does: components get the strings they need as props, so the browser never downloads a whole
// language. English is the source: every other dictionary has its type, so a missing key fails
// the typecheck (dictionaries.test.ts also refuses extra keys and changed placeholders).

export type Dictionary = typeof import("./dictionaries/en.json");

const dictionaries = {
  en: () => import("./dictionaries/en.json").then((module) => module.default),
  nl: () => import("./dictionaries/nl.json").then((module) => module.default),
  ta: () => import("./dictionaries/ta.json").then((module) => module.default),
} satisfies Record<Locale, () => Promise<Dictionary>>;

export const getDictionary = (locale: Locale): Promise<Dictionary> => dictionaries[locale]();
