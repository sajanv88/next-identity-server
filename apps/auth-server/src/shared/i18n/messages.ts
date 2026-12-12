import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/shared/auth/constants";
import type { FieldErrors } from "@/shared/validation/field-errors";
import type { Dictionary } from "./dictionaries";
import { format } from "./format";

// Turning what the server decided into words in the request's language. Validation messages
// and refusals are keys (`validation.*`, `errors.*`), never English, so a server action
// translates them with the page's dictionary before its form shows them.

export type ValidationKey = keyof Dictionary["validation"];
export type ErrorKey = keyof Dictionary["errors"];

/** The numbers the validation messages name. */
const VALIDATION_PARAMS = { min: PASSWORD_MIN_LENGTH, max: PASSWORD_MAX_LENGTH };

function isKeyOf<T extends object>(object: T, key: string): key is Extract<keyof T, string> {
  return Object.hasOwn(object, key);
}

/** Each field's message in the page's language. A message that isn't a key stays as it is. */
export function localizeErrors<Field extends string>(
  errors: FieldErrors<Field>,
  t: Dictionary,
): FieldErrors<Field> {
  const localized: Partial<Record<Field, string>> = {};
  for (const [field, message] of Object.entries(errors) as [Field, string | undefined][]) {
    if (message === undefined) continue;
    localized[field] = isKeyOf(t.validation, message)
      ? format(t.validation[message], VALIDATION_PARAMS)
      : message;
  }
  return localized as FieldErrors<Field>;
}

/** A refusal in the page's language. */
export function errorText(t: Dictionary, key: ErrorKey): string {
  return format(t.errors[key], VALIDATION_PARAMS);
}
