// Filling in a message: {name} placeholders, and plural forms chosen by Intl.PluralRules. Pure,
// for server and client components alike.

export type MessageParams = Record<string, string | number>;

/** Replaces each {name} with its value; a placeholder without one is left as it is. */
export function format(template: string, params: MessageParams = {}): string {
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : placeholder,
  );
}

/** A message with a form per plural category; `other` is always there. */
export type PluralMessage = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

/** The form for `count` in `locale`, filled in, with {count} as the number. */
export function plural(
  locale: string,
  count: number,
  message: PluralMessage,
  params: MessageParams = {},
): string {
  const form = message[new Intl.PluralRules(locale).select(count)] ?? message.other;
  return format(form, { count, ...params });
}
