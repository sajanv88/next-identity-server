// Tokens asked for once and kept until shortly before they expire, one request at a time per
// key: a service's own tokens (service.ts) and exchanged ones (exchange.ts). A refusal is
// never kept, so the next call asks again.
import type { TokenResponse } from "./tokens.js";

export type Issued = { token: string; until: number };
type Kept = { pending: Promise<Issued>; issued?: Issued };

/** How long before its expiry a kept token is renewed: a minute, or half a short lifetime. */
const RENEW_BEFORE_S = 60;

/**
 * What to keep of a token endpoint's answer: the token, and when to stop using it. One that
 * says no lifetime isn't kept at all. `notAfter` (seconds since the epoch) caps it, for a
 * token that must not outlive another.
 */
export function issued(tokens: TokenResponse, notAfter?: number): Issued {
  const lifetime = tokens.expires_in ?? 0;
  const renewIn = lifetime - Math.min(RENEW_BEFORE_S, lifetime / 2);
  let until = Date.now() + Math.max(0, renewIn) * 1000;
  if (notAfter !== undefined) until = Math.min(until, (notAfter - RENEW_BEFORE_S) * 1000);
  return { token: tokens.access_token, until };
}

export type TokenCache = {
  /** The token kept under `key`, or a new one from `issue`; calls at once share one request. */
  get(key: string, issue: () => Promise<Issued>, fresh?: boolean): Promise<string>;
  /** Forgets a token, wherever it's kept. */
  drop(token: string): void;
};

export function createTokenCache(maxKept: number): TokenCache {
  const kept = new Map<string, Kept>();

  const prune = (now: number) => {
    for (const [key, entry] of kept) {
      if (entry.issued && entry.issued.until <= now) kept.delete(key);
    }
    // Still full (every one in flight or fresh): the oldest goes.
    const oldest = kept.keys().next();
    if (kept.size >= maxKept && !oldest.done) kept.delete(oldest.value);
  };

  return {
    async get(key, issue, fresh = false) {
      const now = Date.now();
      const known = kept.get(key);
      if (known && !fresh) {
        if (!known.issued) return (await known.pending).token;
        if (known.issued.until > now) return known.issued.token;
      }
      if (kept.size >= maxKept) prune(now);
      const entry: Kept = { pending: issue() };
      // Marked issued before any caller gets the token, so a drop() of it always finds it.
      entry.pending.then(
        (value) => {
          entry.issued = value;
        },
        () => undefined,
      );
      kept.set(key, entry);
      try {
        return (await entry.pending).token;
      } catch (error) {
        if (kept.get(key) === entry) kept.delete(key);
        throw error;
      }
    },

    drop(token) {
      for (const [key, entry] of kept) if (entry.issued?.token === token) kept.delete(key);
    },
  };
}
