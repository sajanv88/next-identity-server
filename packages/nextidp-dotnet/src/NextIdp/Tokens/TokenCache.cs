namespace NextIdp.Tokens;

/// <summary>A token from the token endpoint, and when to stop using it.</summary>
internal sealed record Issued(string Token, DateTimeOffset Until)
{
    /// <summary>How long before its expiry a kept token is renewed: a minute, or half a short lifetime.</summary>
    private static readonly TimeSpan RenewBefore = TimeSpan.FromMinutes(1);

    /// <summary>
    /// What to keep of an answer. One that says no lifetime isn't kept at all. <paramref name="notAfter"/>
    /// caps it, for a token that must not outlive another.
    /// </summary>
    public static Issued From(string token, long? expiresIn, DateTimeOffset now, DateTimeOffset? notAfter = null)
    {
        var lifetime = TimeSpan.FromSeconds(Math.Max(0, expiresIn ?? 0));
        var renewIn = lifetime - TimeSpan.FromTicks(Math.Min(RenewBefore.Ticks, lifetime.Ticks / 2));
        var until = now + renewIn;
        if (notAfter is { } cap && cap - RenewBefore < until)
        {
            until = cap - RenewBefore;
        }

        return new Issued(token, until);
    }
}

/// <summary>
/// Tokens asked for once and kept until shortly before they expire, one request at a time per key:
/// a service's own tokens and exchanged ones. A refusal is never kept, so the next call asks again.
/// </summary>
internal sealed class TokenCache(int maxKept, TimeProvider time)
{
    private readonly Dictionary<string, Entry> _kept = new(StringComparer.Ordinal);
    private readonly Lock _gate = new();

    /// <summary>The token kept under <paramref name="key"/>, or a new one from <paramref name="issue"/>.</summary>
    public async Task<string> GetAsync(string key, Func<Task<Issued>> issue, bool fresh)
    {
        Entry entry;
        lock (_gate)
        {
            var now = time.GetUtcNow();
            if (!fresh && _kept.TryGetValue(key, out var known) && (known.Issued is null || known.Issued.Until > now))
            {
                entry = known;
            }
            else
            {
                entry = Start(key, issue, now);
            }
        }

        return (await entry.Pending.ConfigureAwait(false)).Token;
    }

    private Entry Start(string key, Func<Task<Issued>> issue, DateTimeOffset now)
    {
        if (_kept.Count >= maxKept)
        {
            Prune(now);
        }

        var entry = new Entry(issue());
        _kept[key] = entry;
        // Marked issued before any caller gets the token, so a Drop of it always finds it.
        _ = entry.Pending.ContinueWith(
            done =>
            {
                lock (_gate)
                {
                    if (done.IsCompletedSuccessfully)
                    {
                        entry.Issued = done.Result;
                    }
                    else if (_kept.TryGetValue(key, out var current) && current == entry)
                    {
                        _kept.Remove(key);
                    }
                }
            },
            CancellationToken.None,
            TaskContinuationOptions.ExecuteSynchronously,
            TaskScheduler.Default);
        return entry;
    }

    /// <summary>Forgets a token, wherever it's kept.</summary>
    public void Drop(string token)
    {
        lock (_gate)
        {
            foreach (var key in _kept.Where(pair => pair.Value.Issued?.Token == token).Select(pair => pair.Key).ToList())
            {
                _kept.Remove(key);
            }
        }
    }

    /// <summary>Forgets the token kept under a key.</summary>
    public void DropKey(string key)
    {
        lock (_gate)
        {
            if (_kept.TryGetValue(key, out var entry) && entry.Issued is not null)
            {
                _kept.Remove(key);
            }
        }
    }

    private void Prune(DateTimeOffset now)
    {
        foreach (var key in _kept.Where(pair => pair.Value.Issued is { } issued && issued.Until <= now).Select(pair => pair.Key).ToList())
        {
            _kept.Remove(key);
        }

        // Still full (every one in flight or fresh): the oldest goes.
        if (_kept.Count >= maxKept)
        {
            _kept.Remove(_kept.MinBy(pair => pair.Value.Created).Key);
        }
    }

    private sealed class Entry(Task<Issued> pending)
    {
        public Task<Issued> Pending { get; } = pending;

        public Issued? Issued { get; set; }

        public long Created { get; } = Interlocked.Increment(ref _counter);

        private static long _counter;
    }
}
