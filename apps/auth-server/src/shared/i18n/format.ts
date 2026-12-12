export type MessageParams = Record<string, string | number>;

export function format(template: string, params: MessageParams = {}): string {
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : placeholder,
  );
}

export type PluralMessage = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

export function plural(
  locale: string,
  count: number,
  message: PluralMessage,
  params: MessageParams = {},
): string {
  const form = message[new Intl.PluralRules(locale).select(count)] ?? message.other;
  return format(form, { count, ...params });
}
