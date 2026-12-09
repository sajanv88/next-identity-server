// The origins admins added on /admin/origins, for Better Auth's trustedOrigins, which it reads on
// every request. Read from the database at most every ADDED_ORIGINS_TTL_SECONDS, so a request
// doesn't wait on a query. A change applies at once in the server that made it (clear()), and
// within that time in every other replica. No imports from Next: createAuth uses it, and the
// seed and provisioning bundles run createAuth in plain Node.

export const ADDED_ORIGINS_TTL_SECONDS = 30;

/** The most origins admins may add: Better Auth goes through the whole list on each check. */
export const MAX_ADDED_ORIGINS = 100;

export type AddedOrigins = {
  /** The added origins: the cached list, or a fresh read once it's older than the TTL. */
  get(): Promise<string[]>;
  /** Forgets the cached list, after an admin's change, so the next request reads it again. */
  clear(): void;
};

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
  let origins: string[] = [];
  let readAt: number | undefined;
  // One read at a time: requests that arrive while it runs share it.
  let reading: Promise<string[]> | undefined;
  // Bumped by clear(), so a read that started before a change can't put back what it replaced.
  let generation = 0;

  function read(): Promise<string[]> {
    const started = generation;
    const pending = load().then(
      (loaded) => {
        if (started === generation) {
          origins = loaded;
          readAt = now();
        }
        return loaded;
      },
      (error: unknown) => {
        onError(error);
        // Try again after a full TTL rather than on the next request: the database is down.
        if (started === generation) readAt = now();
        return origins;
      },
    );
    const shared: Promise<string[]> = pending.finally(() => {
      if (reading === shared) reading = undefined;
    });
    reading = shared;
    return shared;
  }

  return {
    async get() {
      if (readAt !== undefined && now() - readAt < ttlMs) return origins;
      return reading ?? read();
    },
    clear() {
      generation += 1;
      readAt = undefined;
      reading = undefined;
    },
  };
}
