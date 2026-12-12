import * as v from "valibot";
import { hasLocale } from "@/shared/i18n/locales";

const LocaleCodeSchema = v.pipe(v.string(), v.check(hasLocale, "Choose one of the languages."));

/** The Languages form: the languages to turn on, and the default among them. */
export const LanguagesSchema = v.pipe(
  v.object({
    enabled: v.pipe(
      v.array(LocaleCodeSchema),
      v.minLength(1, "Turn on at least one language."),
      v.maxLength(20),
    ),
    defaultLocale: LocaleCodeSchema,
  }),
  v.forward(
    v.check(
      // With none on, that's the one thing to say.
      (input) => input.enabled.length === 0 || input.enabled.includes(input.defaultLocale),
      "The default language has to be on.",
    ),
    ["defaultLocale"],
  ),
);

export type LanguagesInput = v.InferOutput<typeof LanguagesSchema>;
export type LanguagesField = keyof LanguagesInput;
