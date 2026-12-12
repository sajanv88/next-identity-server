// A value read from the database at most every `ttlMs`, so a request doesn't wait on a query:
// the trusted origins admins added, the languages they turned on. A change applies at once in
// the server that made it (clear()), and within the TTL in every other replica. No imports
// from Next: createAuth uses these, and the seed and provisioning bundles run it in plain Node.

export type CachedRead<T> = {
  /** The cached value, or a fresh read once it's older than the TTL. */
  get(): Promise<T>;
  /** Forgets the cached value, after an admin's change, so the next request reads it again. */
  clear(): void;
};

export type CachedReadOptions = {
  ttlMs: number;
  now?: () => number;
  /** Told when a read fails; the last value read (or `initial`) stays in use meanwhile. */
  onError: (error: unknown) => void;
};

export function createCachedRead<T>(
  load: () => Promise<T>,
  initial: T,
  { ttlMs, now = Date.now, onError }: CachedReadOptions,
): CachedRead<T> {
  let value = initial;
  let readAt: number | undefined;
  // One read at a time: requests that arrive while it runs share it.
  let reading: Promise<T> | undefined;
  // Bumped by clear(), so a read that started before a change can't put back what it replaced.
  let generation = 0;

  function read(): Promise<T> {
    const started = generation;
    const pending = load().then(
      (loaded) => {
        if (started === generation) {
          value = loaded;
          readAt = now();
        }
        return loaded;
      },
      (error: unknown) => {
        onError(error);
        // Try again after a full TTL rather than on the next request: the database is down.
        if (started === generation) readAt = now();
        return value;
      },
    );
    const shared: Promise<T> = pending.finally(() => {
      if (reading === shared) reading = undefined;
    });
    reading = shared;
    return shared;
  }

  return {
    async get() {
      if (readAt !== undefined && now() - readAt < ttlMs) return value;
      return reading ?? read();
    },
    clear() {
      generation += 1;
      readAt = undefined;
      reading = undefined;
    },
  };
}
