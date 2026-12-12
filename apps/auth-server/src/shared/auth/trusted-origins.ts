// The origins admins added on /admin/origins, for Better Auth's trustedOrigins, which it reads on
// every request. Read from the database at most every ADDED_ORIGINS_TTL_SECONDS (cached-read.ts).
// No imports from Next: createAuth uses it, and the seed and provisioning bundles run createAuth
// in plain Node.

import { type CachedRead, createCachedRead } from "@/shared/config/cached-read";

export const ADDED_ORIGINS_TTL_SECONDS = 30;

/** The most origins admins may add: Better Auth goes through the whole list on each check. */
export const MAX_ADDED_ORIGINS = 100;

export type AddedOrigins = CachedRead<string[]>;

type Options = {
  ttlMs?: number;
  now?: () => number;
  /** Told when a read fails; the last list read stays in use meanwhile. */
  onError?: (error: unknown) => void;
};

export function createAddedOrigins(
  load: () => Promise<string[]>,
  {
    ttlMs = ADDED_ORIGINS_TTL_SECONDS * 1000,
    now = Date.now,
    onError = (error) => console.error("auth: reading the trusted origins failed", error),
  }: Options = {},
): AddedOrigins {
  return createCachedRead(load, [], { ttlMs, now, onError });
}
