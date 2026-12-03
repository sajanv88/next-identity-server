const PLACEHOLDER = "http://return-path.invalid";

/**
 * A path that's safe to send someone back to after signing in: on this site only. Anything
 * else (another origin, a protocol-relative `//host`, a `/\host` that browsers treat the same,
 * a control character, which browsers strip, so `/<tab>/host` is `//host` too, a non-string)
 * becomes "/". Every `returnTo` from a query string or header goes through this.
 */
export function safeReturnPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point.
  if (value.includes("\\") || /[\u0000-\u001f\u007f]/.test(value)) return "/";
  return URL.parse(value, PLACEHOLDER)?.origin === PLACEHOLDER ? value : "/";
}
