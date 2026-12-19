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
  return createCachedRead(load, [], { ttlMs, now, onError });
}

export async function twoFactorPolicyOf(
  requiredForAdmins: boolean,
  domains: TwoFactorDomains,
): Promise<TwoFactorPolicy> {
  return { requiredForAdmins, requiredDomains: await domains.get() };
}
