using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using NextIdp.Http;
using NextIdp.Keys;

namespace NextIdp;

/// <summary>Checks the access tokens an API is called with (RFC 6750 bearer tokens).</summary>
public interface IAccessTokenVerifier
{
    /// <summary>
    /// Checks a token: a JWT (RFC 9068) against the issuer's keys, an opaque one at the introspection
    /// endpoint (RFC 7662); then that every scope in <paramref name="scopes"/> was granted. Throws
    /// <see cref="NextIdpException"/>: invalid_token (401) or insufficient_scope (403), which name the
    /// scopes and the resource metadata for the challenge; discovery_failed or misconfigured when the
    /// token can't be checked (answer 503, never let it through).
    /// </summary>
    Task<NextIdpToken> VerifyAsync(string token, IEnumerable<string>? scopes = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// As <see cref="VerifyAsync"/>, for the value of an <c>Authorization</c> header; missing_token
    /// (401) when there's no bearer token in it.
    /// </summary>
    Task<NextIdpToken> VerifyBearerAsync(string? authorization, IEnumerable<string>? scopes = null, CancellationToken cancellationToken = default);
}

internal sealed partial class AccessTokenVerifier(
    IOptions<NextIdpOptions> options,
    NextIdpParts parts,
    Discovery discovery,
    SigningKeys keys,
    IdpHttp http,
    TimeProvider time) : IAccessTokenVerifier
{
    private const int IntrospectionCacheSize = 1000;
    private static readonly TimeSpan ClockSkew = TimeSpan.FromSeconds(60);

    /// <summary>A revoked opaque token is refused within a minute.</summary>
    private static readonly TimeSpan IntrospectionKeptFor = TimeSpan.FromMinutes(1);

    private static readonly HashSet<string> AccessTokenTypes = new(StringComparer.OrdinalIgnoreCase) { "at+jwt", "application/at+jwt" };
    private static readonly JsonWebTokenHandler Handler = new();

    private readonly Lazy<NextIdpSettings> _settings = new(() => NextIdpSettings.ResolveOrThrow(options.Value, parts));
    private readonly Dictionary<string, (NextIdpToken Token, DateTimeOffset Until)> _introspected = new(StringComparer.Ordinal);
    private readonly Lock _gate = new();

    /// <summary>The token in an <c>Authorization: Bearer …</c> header (RFC 6750 2.1: b64token), or null.</summary>
    public static string? BearerToken(string? authorization)
    {
        if (authorization is null)
        {
            return null;
        }

        var match = BearerPattern().Match(authorization);
        return match.Success ? match.Groups[1].Value : null;
    }

    public Task<NextIdpToken> VerifyBearerAsync(string? authorization, IEnumerable<string>? scopes = null, CancellationToken cancellationToken = default)
    {
        var token = BearerToken(authorization);
        if (token is not null)
        {
            return VerifyAsync(token, scopes, cancellationToken);
        }

        var required = scopes?.ToArray() ?? [];
        var settings = _settings.Value;
        Telemetry.TokenChecked(NextIdpErrorCodes.MissingToken);
        throw new NextIdpException(NextIdpErrorCodes.MissingToken, "The request has no bearer token.", 401)
        {
            Scopes = required,
            ResourceMetadata = settings.ResourceMetadata?.Url,
        };
    }

    public async Task<NextIdpToken> VerifyAsync(string token, IEnumerable<string>? scopes = null, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(token);
        var required = scopes?.ToArray() ?? [];
        var settings = _settings.Value;
        var audience = settings.RequireAudience();
        using var activity = Telemetry.Source.StartActivity("nextidp.verify_access_token");
        try
        {
            var document = await discovery.GetAsync(settings.Issuer).ConfigureAwait(false);
            var checkedToken = Header(token) is { } header
                ? await VerifyJwtAsync(token, header, document, settings, audience, cancellationToken).ConfigureAwait(false)
                : await IntrospectCachedAsync(token, document, settings, audience, cancellationToken).ConfigureAwait(false);
            var missing = required.Where(scope => !checkedToken.Scopes.Contains(scope)).ToArray();
            if (missing.Length > 0)
            {
                throw new NextIdpException(NextIdpErrorCodes.InsufficientScope, $"The access token lacks: {string.Join(' ', missing)}.", 403);
            }

            Telemetry.TokenChecked("ok");
            return checkedToken;
        }
        catch (NextIdpException error)
        {
            Telemetry.TokenChecked(error.Code);
            activity?.SetStatus(ActivityStatusCode.Error, error.Code);
            if (!error.IsTokenError)
            {
                throw;
            }

            throw new NextIdpException(error.Code, error.Message, error.Status, error.InnerException)
            {
                Scopes = required.Length > 0 ? required : error.Scopes,
                ResourceMetadata = settings.ResourceMetadata?.Url,
            };
        }
    }

    /// <summary>The protected header when the token is a JWT (three parts, a header that decodes), else null.</summary>
    private static JsonElement? Header(string token)
    {
        var parts = token.Split('.');
        if (parts.Length != 3)
        {
            return null;
        }

        try
        {
            using var document = JsonDocument.Parse(Base64UrlEncoder.DecodeBytes(parts[0]));
            return document.RootElement.ValueKind == JsonValueKind.Object ? document.RootElement.Clone() : null;
        }
        catch (Exception error) when (error is FormatException or JsonException or ArgumentException)
        {
            return null;
        }
    }

    private static string? Text(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    /// <summary>
    /// A JWT access token (RFC 9068): <c>typ</c> at+jwt, so no other kind of JWT passes for one; a
    /// signature by one of the issuer's keys (asymmetric algorithms only); <c>iss</c>; <c>aud</c> naming
    /// this API exactly; and not expired (60 seconds of clock skew).
    /// </summary>
    private async Task<NextIdpToken> VerifyJwtAsync(
        string token,
        JsonElement header,
        DiscoveryDocument document,
        NextIdpSettings settings,
        string audience,
        CancellationToken cancellationToken)
    {
        if (Text(header, "typ") is not { } typ || !AccessTokenTypes.Contains(typ))
        {
            throw NextIdpException.Invalid("The token isn't a JWT access token (its typ isn't at+jwt).");
        }

        const string failure = "The access token didn't verify: expired, for another API, or not signed by the issuer.";
        if (Text(header, "alg") is not { } alg || !SigningKeys.Algorithms.Contains(alg))
        {
            throw NextIdpException.Invalid("The access token isn't signed with an algorithm the issuer uses.");
        }

        var key = await keys.FindAsync(document.JwksUri, Text(header, "kid"), alg, cancellationToken).ConfigureAwait(false)
            ?? throw NextIdpException.Invalid(failure);
        var result = await Handler.ValidateTokenAsync(token, new TokenValidationParameters
        {
            ValidIssuer = settings.Issuer,
            ValidAudience = audience,
            IgnoreTrailingSlashWhenValidatingAudience = false,
            IssuerSigningKey = key,
            ValidAlgorithms = [alg],
            RequireSignedTokens = true,
            ValidateIssuerSigningKey = false,
            ValidateLifetime = false,
            CryptoProviderFactory = key is Ed25519SecurityKey ? Ed25519CryptoProvider.Factory : null,
        }).ConfigureAwait(false);
        if (!result.IsValid || result.SecurityToken is not JsonWebToken jwt)
        {
            throw NextIdpException.Invalid(failure, result.Exception);
        }

        using var payload = JsonDocument.Parse(Base64UrlEncoder.DecodeBytes(jwt.EncodedPayload));
        var claims = payload.RootElement;
        var now = time.GetUtcNow();
        if (!Seconds(claims, "exp", out var expires) || DateTimeOffset.FromUnixTimeSeconds(expires) + ClockSkew <= now)
        {
            throw NextIdpException.Invalid(failure);
        }

        if (claims.TryGetProperty("nbf", out _) && (!Seconds(claims, "nbf", out var notBefore) || DateTimeOffset.FromUnixTimeSeconds(notBefore) - ClockSkew > now))
        {
            throw NextIdpException.Invalid(failure);
        }

        return NextIdpToken.From(claims, token);
    }

    private static bool Seconds(JsonElement claims, string name, out long value)
    {
        value = 0;
        return claims.TryGetProperty(name, out var claim) && claim.ValueKind == JsonValueKind.Number && claim.TryGetInt64(out value);
    }

    private async Task<NextIdpToken> IntrospectCachedAsync(
        string token,
        DiscoveryDocument document,
        NextIdpSettings settings,
        string audience,
        CancellationToken cancellationToken)
    {
        var key = Convert.ToBase64String(SHA256.HashData(Encoding.UTF8.GetBytes(token)));
        var now = time.GetUtcNow();
        lock (_gate)
        {
            if (_introspected.TryGetValue(key, out var kept) && kept.Until > now)
            {
                return kept.Token.WithRaw(token);
            }
        }

        var checkedToken = await IntrospectAsync(token, document, settings, audience, cancellationToken).ConfigureAwait(false);
        var until = now + IntrospectionKeptFor;
        if (checkedToken.ExpiresAt is { } expires && expires < until)
        {
            until = expires;
        }

        lock (_gate)
        {
            if (_introspected.Count >= IntrospectionCacheSize)
            {
                foreach (var old in _introspected.Where(entry => entry.Value.Until <= now).Select(entry => entry.Key).ToList())
                {
                    _introspected.Remove(old);
                }

                if (_introspected.Count >= IntrospectionCacheSize)
                {
                    _introspected.Remove(_introspected.MinBy(entry => entry.Value.Until).Key);
                }
            }

            _introspected[key] = (checkedToken.WithRaw(string.Empty), until);
        }

        return checkedToken;
    }

    /// <summary>
    /// Asks the auth server whether an opaque token is active, with this API's client credentials. It
    /// answers only for tokens this client was issued, or for an API it's linked to.
    /// </summary>
    private async Task<NextIdpToken> IntrospectAsync(
        string token,
        DiscoveryDocument document,
        NextIdpSettings settings,
        string audience,
        CancellationToken cancellationToken)
    {
        if (document.IntrospectionEndpoint is not { } endpoint)
        {
            throw NextIdpException.Invalid("The auth server has no introspection endpoint, and the token isn't a JWT.");
        }

        if (settings.ClientId is not { } clientId || settings.ClientSecret is not { } clientSecret)
        {
            throw NextIdpException.Invalid(
                "An opaque access token can only be checked by introspection, which needs ClientId and ClientSecret. Ask for tokens with `resource` to get JWTs instead.");
        }

        IdpAnswer answer;
        try
        {
            answer = await http.PostFormAsync(
                endpoint,
                [new("token", token), new("token_type_hint", "access_token")],
                cancellationToken,
                (clientId, clientSecret)).ConfigureAwait(false);
        }
        catch (HttpRequestException error)
        {
            throw new NextIdpException(NextIdpErrorCodes.DiscoveryFailed, "The introspection endpoint didn't answer.", innerException: error);
        }

        if (!answer.Ok)
        {
            throw new NextIdpException(NextIdpErrorCodes.Misconfigured, $"Introspection answered {answer.Status}: check ClientId and ClientSecret.", answer.Status);
        }

        if (answer.Data is not { ValueKind: JsonValueKind.Object } data
            || !data.TryGetProperty("active", out var active)
            || active.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
        {
            throw NextIdpException.Invalid("The introspection answer isn't valid.");
        }

        if (!active.GetBoolean())
        {
            throw NextIdpException.Invalid("The access token isn't active.");
        }

        if (data.TryGetProperty("iss", out var iss)
            && (iss.ValueKind != JsonValueKind.String || NextIdpSettings.WithoutTrailingSlashes(iss.GetString()!) != settings.Issuer))
        {
            throw NextIdpException.Invalid("The access token is from another issuer.");
        }

        var checkedToken = NextIdpToken.From(data, token);
        // For this API; or, only when the API asked for it, issued to this very client.
        var own = settings.AcceptOwnTokens && checkedToken.ClientId == clientId;
        if (!checkedToken.Audience.Contains(audience) && !own)
        {
            throw NextIdpException.Invalid("The access token is for another API.");
        }

        if (checkedToken.ExpiresAt is { } expires && expires <= time.GetUtcNow())
        {
            throw NextIdpException.Invalid("The access token has expired.");
        }

        return checkedToken;
    }

    [GeneratedRegex(@"^Bearer +([A-Za-z0-9\-._~+/]+=*)\s*$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex BearerPattern();
}
