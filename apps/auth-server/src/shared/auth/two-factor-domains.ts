import { type CachedRead, createCachedRead } from "@/shared/config/cached-read";
import type { TwoFactorPolicy } from "./two-factor-policy";

// The domains whose managed accounts must have two-factor, cached like the platform's client.
// No imports from Next: createAuth uses it, and the seed bundles run that in plain Node.

export const TWO_FACTOR_DOMAINS_TTL_SECONDS = 30;

export type TwoFactorDomains = CachedRead<readonly string[]>;

export function createTwoFactorDomains(
  load: () => Promise<readonly string[]>,
  {
    ttlMs = TWO_FACTOR_DOMAINS_TTL_SECONDS * 1000,
    now = Date.now,
    onError = (error: unknown) =>
      console.error("organizations: reading the two-factor domains failed", error),
  }: { ttlMs?: number; now?: () => number; onError?: (error: unknown) => void } = {},
): TwoFactorDomains {
  let known = false;
  const cached = createCachedRead(
    async () => {
      const domains = await load();
      known = true;
      return domains;
    },
    [],
    { ttlMs, now, onError },
  );
  return {
    // Fails closed: until one read has worked, nobody is let through as if no organization
    // required it, and the next request reads again.
    async get() {
      const domains = await cached.get();
      if (known) return domains;
      cached.clear();
      throw new Error("organizations: the two-factor domains couldn't be read");
    },
    clear: () => cached.clear(),
  };
}

export async function twoFactorPolicyOf(
  requiredForAdmins: boolean,
  domains: TwoFactorDomains,
): Promise<TwoFactorPolicy> {
  return { requiredForAdmins, requiredDomains: await domains.get() };
}
