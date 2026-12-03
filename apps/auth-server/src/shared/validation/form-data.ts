// Reading a submitted form on the server. Everything in FormData is attacker-controlled: these
// only take strings out of it; the feature's valibot schema decides what they mean.

/** A field's text, or "" when it's missing or a file. */
export function text(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

/** Several fields' text, to send back so a failed attempt keeps what was typed (never passwords). */
export function texts<const Name extends string>(
  formData: FormData,
  names: readonly Name[],
): Record<Name, string> {
  return Object.fromEntries(names.map((name) => [name, text(formData, name)])) as Record<
    Name,
    string
  >;
}

/**
 * A form's fields as an object for `parseForm`: strings only, last value wins. Built with
 * `Object.fromEntries`, which defines each name as the object's own property, so a field named
 * `__proto__` is just a field.
 */
export function fieldsOf(formData: FormData): Record<string, string> {
  return Object.fromEntries(
    [...formData].filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}
