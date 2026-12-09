/**
 * `value` without the slashes it ends with. A loop, not `/\/+$/`: that regex backtracks over
 * every run of slashes in the string, so a request path made mostly of them (which anyone can
 * send) takes quadratic time.
 */
export function withoutTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2f) end--;
  return end === value.length ? value : value.slice(0, end);
}
