// A change applies at once in the replica that made it (clear()), within the TTL elsewhere.
// No imports from Next: createAuth uses it, and the seed bundles run that in plain Node.

export type CachedRead<T> = {
  get(): Promise<T>;
  clear(): void;
};

export type CachedReadOptions = {
  ttlMs: number;
  now?: () => number;
  /** The last value read stays in use while reads fail. */
  onError: (error: unknown) => void;
  /** Until a value has been saved, a failed read throws instead of answering `initial`. */
  failClosed?: boolean;
};

export function createCachedRead<T>(
  load: () => Promise<T>,
  initial: T,
  { ttlMs, now = Date.now, onError, failClosed = false }: CachedReadOptions,
): CachedRead<T> {
  let value = initial;
  let saved = false;
  let readAt: number | undefined;
  let reading: Promise<T> | undefined;
  // Bumped by clear(), so a read that started before a change can't put back what it replaced.
  let generation = 0;

  function read(): Promise<T> {
    const started = generation;
    const pending = load().then(
      (loaded) => {
        if (started === generation) {
          value = loaded;
          saved = true;
          readAt = now();
        }
        return loaded;
      },
      (error: unknown) => {
        onError(error);
        if (failClosed && !saved) throw error;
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
