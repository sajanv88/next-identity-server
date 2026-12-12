import "server-only";
import type { Locale } from "./locales";

// Server-only: components get the strings they need as props, never a whole dictionary.
// Every dictionary has English's type, so a missing key fails the typecheck.

export type Dictionary = typeof import("./dictionaries/en.json");

const dictionaries = {
  en: () => import("./dictionaries/en.json").then((module) => module.default),
  nl: () => import("./dictionaries/nl.json").then((module) => module.default),
  ta: () => import("./dictionaries/ta.json").then((module) => module.default),
} satisfies Record<Locale, () => Promise<Dictionary>>;

export const getDictionary = (locale: Locale): Promise<Dictionary> => dictionaries[locale]();
