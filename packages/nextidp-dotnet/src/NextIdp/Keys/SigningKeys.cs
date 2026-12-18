using System.Text.Json;
using Microsoft.IdentityModel.Tokens;
using NextIdp.Http;

namespace NextIdp.Keys;

/// <summary>
/// The issuer's signing keys: kept ten minutes, and fetched again for an unknown <c>kid</c>, at most
/// once a minute.
/// </summary>
internal sealed class SigningKeys(IdpHttp http, TimeProvider time) : IDisposable
{
    private static readonly TimeSpan KeptFor = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan Cooldown = TimeSpan.FromMinutes(1);

    private static readonly Dictionary<string, (string Type, string? Curve)> KeyTypes = new(StringComparer.Ordinal)
    {
        ["RS256"] = ("RSA", null),
        ["PS256"] = ("RSA", null),
        ["ES256"] = ("EC", "P-256"),
        [Ed25519SecurityKey.Algorithm] = ("OKP", "Ed25519"),
    };

    private readonly SemaphoreSlim _gate = new(1, 1);
    private (string Uri, IReadOnlyList<Entry> Keys, DateTimeOffset Fetched)? _set;

    public static IReadOnlyCollection<string> Algorithms => KeyTypes.Keys;

    public void Dispose() => _gate.Dispose();

    /// <summary>The one key a token with this <c>kid</c> and <c>alg</c> can be signed with, or null.</summary>
    public async Task<SecurityKey?> FindAsync(string jwksUri, string? kid, string alg, CancellationToken cancellationToken)
    {
        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var now = time.GetUtcNow();
            var known = _set is { } set && set.Uri == jwksUri && set.Fetched + KeptFor > now
                ? set
                : await FetchAsync(jwksUri, cancellationToken).ConfigureAwait(false);
            var found = Find(known.Keys, kid, alg);
            if (found is null && known.Fetched + Cooldown <= now)
            {
                found = Find((await FetchAsync(jwksUri, cancellationToken).ConfigureAwait(false)).Keys, kid, alg);
            }

            return found;
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task<(string Uri, IReadOnlyList<Entry> Keys, DateTimeOffset Fetched)> FetchAsync(string jwksUri, CancellationToken cancellationToken)
    {
        IdpAnswer answer;
        try
        {
            answer = await http.GetAsync(jwksUri, cancellationToken).ConfigureAwait(false);
        }
        catch (HttpRequestException error)
        {
            throw new NextIdpException(NextIdpErrorCodes.DiscoveryFailed, "The issuer's keys couldn't be fetched.", innerException: error);
        }

        if (!answer.Ok || answer.Data is not { ValueKind: JsonValueKind.Object } data
            || !data.TryGetProperty("keys", out var listed) || listed.ValueKind != JsonValueKind.Array)
        {
            throw new NextIdpException(NextIdpErrorCodes.DiscoveryFailed, "The issuer's keys couldn't be fetched.", answer.Status);
        }

        var keys = new List<Entry>();
        foreach (var item in listed.EnumerateArray())
        {
            if (Read(item) is { } entry)
            {
                keys.Add(entry);
            }
        }

        var fetched = (jwksUri, (IReadOnlyList<Entry>)keys, time.GetUtcNow());
        _set = fetched;
        return fetched;
    }

    private static Entry? Read(JsonElement item)
    {
        if (item.ValueKind != JsonValueKind.Object || (Text(item, "use") ?? "sig") != "sig")
        {
            return null;
        }

        var type = Text(item, "kty");
        var kid = Text(item, "kid");
        var alg = Text(item, "alg");
        var curve = Text(item, "crv");
        try
        {
            SecurityKey? key = type switch
            {
                "RSA" or "EC" => new JsonWebKey(item.GetRawText()),
                "OKP" when curve == "Ed25519" && Text(item, "x") is { } x =>
                    new Ed25519SecurityKey(Base64UrlEncoder.DecodeBytes(x), kid),
                _ => null,
            };
            return key is null || type is null ? null : new Entry(type, curve, kid, alg, key);
        }
        catch (Exception error) when (error is ArgumentException or FormatException or JsonException)
        {
            return null;
        }
    }

    private static string? Text(JsonElement item, string name) =>
        item.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static SecurityKey? Find(IReadOnlyList<Entry> keys, string? kid, string alg)
    {
        if (!KeyTypes.TryGetValue(alg, out var kind))
        {
            return null;
        }

        var candidates = keys.Where(key =>
                key.Type == kind.Type
                && (kind.Curve is null || key.Curve == kind.Curve)
                && (kid is null || key.Kid == kid)
                && (key.Alg ?? alg) == alg)
            .Take(2)
            .ToList();
        return candidates.Count == 1 ? candidates[0].Key : null;
    }

    private sealed record Entry(string Type, string? Curve, string? Kid, string? Alg, SecurityKey Key);
}
