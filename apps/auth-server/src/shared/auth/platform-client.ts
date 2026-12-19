import { type CachedRead, createCachedRead } from "@/shared/config/cached-read";

// Which service client is the platform, as an admin chose it on /admin/organizations. No
// imports from Next: createAuth uses it, and the seed bundles run that in plain Node.

export const PLATFORM_CLIENT_TTL_SECONDS = 30;

/** The platform's client id, or null while none is chosen. */
export type PlatformClient = CachedRead<string | null>;

export function createPlatformClient(
  load: () => Promise<string | null>,
  {
    ttlMs = PLATFORM_CLIENT_TTL_SECONDS * 1000,
    now = Date.now,
    onError = (error: unknown) =>
      console.error("organizations: reading the platform's client failed", error),
  }: { ttlMs?: number; now?: () => number; onError?: (error: unknown) => void } = {},
): PlatformClient {
  return createCachedRead(load, null, { ttlMs, now, onError });
}
