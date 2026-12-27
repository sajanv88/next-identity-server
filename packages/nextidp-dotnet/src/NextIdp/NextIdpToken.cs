using System.Text.Json;

namespace NextIdp;

/// <summary>An access token that checked out.</summary>
public sealed class NextIdpToken
{
    private NextIdpToken(IReadOnlyDictionary<string, JsonElement> claims, string raw)
    {
        Claims = claims;
        Raw = raw;
        Subject = StringClaim("sub");
        ClientId = StringClaim("client_id") ?? StringClaim("azp");
        IsService = Subject is not null && Subject == ClientId;
        Scopes = List("scope");
        Audience = Audiences();
        ExpiresAt = claims.TryGetValue("exp", out var exp) && exp.ValueKind == JsonValueKind.Number && exp.TryGetInt64(out var seconds)
            ? DateTimeOffset.FromUnixTimeSeconds(seconds)
            : null;
    }

    /// <summary><c>sub</c>: the person, or for a service calling as itself, its client ID.</summary>
    public string? Subject { get; }

    /// <summary>The app the token was issued to.</summary>
    public string? ClientId { get; }

    /// <summary>A service calling as itself (client credentials), not on a person's behalf.</summary>
    public bool IsService { get; }

    /// <summary>The scopes granted.</summary>
    public IReadOnlyList<string> Scopes { get; }

    /// <summary>The APIs it's for.</summary>
    public IReadOnlyList<string> Audience { get; }

    /// <summary>When it expires.</summary>
    public DateTimeOffset? ExpiresAt { get; }

    /// <summary>Every claim, or every field of the introspection answer.</summary>
    public IReadOnlyDictionary<string, JsonElement> Claims { get; }

    /// <summary>
    /// The token itself, as the caller sent it: for token exchange, never to pass on to another API.
    /// Don't log it.
    /// </summary>
    public string Raw { get; }

    /// <summary>Whether every one of these scopes was granted.</summary>
    public bool HasScopes(IEnumerable<string> scopes) => scopes.All(Scopes.Contains);

    internal static NextIdpToken From(JsonElement claims, string raw)
    {
        var copy = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        foreach (var property in claims.EnumerateObject())
        {
            copy[property.Name] = property.Value.Clone();
        }

        return new NextIdpToken(copy, raw);
    }

    internal NextIdpToken WithRaw(string raw) => new(Claims, raw);

    private string? StringClaim(string name) =>
        Claims.TryGetValue(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    /// <summary><c>aud</c> as RFC 7519 has it: a string is one audience, spaces and all.</summary>
    private string[] Audiences() =>
        Claims.TryGetValue("aud", out var value) && value.ValueKind == JsonValueKind.String ? [value.GetString()!] : List("aud");

    private string[] List(string name)
    {
        if (!Claims.TryGetValue(name, out var value))
        {
            return [];
        }

        return value.ValueKind switch
        {
            JsonValueKind.String => value.GetString()!.Split(' ', StringSplitOptions.RemoveEmptyEntries),
            JsonValueKind.Array => [.. value.EnumerateArray().Where(item => item.ValueKind == JsonValueKind.String).Select(item => item.GetString()!)],
            _ => [],
        };
    }
}
