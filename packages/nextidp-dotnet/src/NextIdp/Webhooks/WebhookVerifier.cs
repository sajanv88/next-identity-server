using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using NextIdp.Keys;

namespace NextIdp.Webhooks;

internal sealed class WebhookVerifier(
    IOptions<NextIdpOptions> options,
    NextIdpParts parts,
    Discovery discovery,
    SigningKeys keys,
    TimeProvider time) : IWebhookVerifier
{
    public const string ContentType = "application/secevent+jwt";
    public const int MaxBodyBytes = 64 * 1024;
    private static readonly TimeSpan DefaultMaxAge = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan ClockSkew = TimeSpan.FromSeconds(60);
    private static readonly HashSet<string> Types = new(StringComparer.OrdinalIgnoreCase) { "secevent+jwt", "application/secevent+jwt" };
    private static readonly JsonWebTokenHandler Handler = new();

    private const string Risc = "https://schemas.openid.net/secevent/risc/event-type";
    private const string Caep = "https://schemas.openid.net/secevent/caep/event-type";

    private static readonly Dictionary<string, string> Standard = new(StringComparer.Ordinal)
    {
        [$"{Risc}/account-disabled"] = "user.disabled",
        [$"{Risc}/account-enabled"] = "user.enabled",
        [$"{Risc}/account-purged"] = "user.deleted",
        [$"{Caep}/session-revoked"] = "user.signed_out_everywhere",
        [$"{Caep}/credential-change"] = "user.credential_changed",
        ["https://schemas.openid.net/secevent/ssf/event-type/verification"] = "verification",
    };

    private readonly Lazy<NextIdpSettings> _settings = new(() => NextIdpSettings.ResolveOrThrow(options.Value, parts));

    public static NextIdpException Refused(string err, string message, Exception? inner = null) =>
        new(NextIdpErrorCodes.InvalidWebhook, message, 400, inner) { WebhookError = err };

    public async Task<NextIdpWebhook> VerifyAsync(
        string? contentType,
        ReadOnlyMemory<byte> body,
        TimeSpan? maxAge = null,
        CancellationToken cancellationToken = default)
    {
        var settings = _settings.Value;
        var clientId = settings.ClientId
            ?? throw NextIdpException.Misconfiguration("ClientId (IDP_CLIENT_ID) is required for webhooks: they're addressed to it");
        using var activity = Telemetry.Source.StartActivity("nextidp.verify_webhook");
        var media = contentType?.Split(';', 2)[0].Trim();
        if (!string.Equals(media, ContentType, StringComparison.OrdinalIgnoreCase))
        {
            throw Refused(WebhookErrors.InvalidRequest, $"The content type isn't {ContentType}.");
        }

        if (body.Length > MaxBodyBytes)
        {
            throw Refused(WebhookErrors.InvalidRequest, "The body is too large.");
        }

        string token;
        try
        {
            token = new UTF8Encoding(false, true).GetString(body.Span).Trim();
        }
        catch (DecoderFallbackException error)
        {
            throw Refused(WebhookErrors.InvalidRequest, "The body isn't a JWT.", error);
        }

        var document = await discovery.GetAsync(settings.Issuer).ConfigureAwait(false);
        var webhook = await VerifyTokenAsync(token, document.JwksUri, settings.Issuer, clientId, maxAge ?? DefaultMaxAge, cancellationToken)
            .ConfigureAwait(false);
        activity?.SetTag("nextidp.webhook.type", webhook.Type);
        return webhook;
    }

    private async Task<NextIdpWebhook> VerifyTokenAsync(
        string token,
        string jwksUri,
        string issuer,
        string clientId,
        TimeSpan maxAge,
        CancellationToken cancellationToken)
    {
        if (Header(token) is not { } header)
        {
            throw Refused(WebhookErrors.InvalidRequest, "The body isn't a JWT.");
        }

        if (Text(header, "alg") is not { } alg || !SigningKeys.Algorithms.Contains(alg))
        {
            throw Refused(WebhookErrors.AuthenticationFailed, "It isn't signed with an algorithm the issuer uses.");
        }

        var key = await keys.FindAsync(jwksUri, Text(header, "kid"), alg, cancellationToken).ConfigureAwait(false)
            ?? throw Refused(WebhookErrors.InvalidKey, "No key of the issuer's matches the token's.");
        var result = await Handler.ValidateTokenAsync(token, new TokenValidationParameters
        {
            IssuerSigningKey = key,
            ValidAlgorithms = [alg],
            RequireSignedTokens = true,
            ValidateIssuerSigningKey = false,
            ValidateIssuer = false,
            ValidateAudience = false,
            ValidateLifetime = false,
            RequireExpirationTime = false,
            CryptoProviderFactory = key is Ed25519SecurityKey ? Ed25519CryptoProvider.Factory : null,
        }).ConfigureAwait(false);
        if (!result.IsValid || result.SecurityToken is not JsonWebToken jwt)
        {
            throw Refused(WebhookErrors.AuthenticationFailed, "Its signature doesn't check out.", result.Exception);
        }

        using var parsed = JsonDocument.Parse(Base64UrlEncoder.DecodeBytes(jwt.EncodedPayload));
        var claims = parsed.RootElement.Clone();
        if (Text(claims, "iss") != issuer)
        {
            throw Refused(WebhookErrors.InvalidIssuer, "It's from another issuer.");
        }

        if (!Audience(claims).Contains(clientId))
        {
            throw Refused(WebhookErrors.InvalidAudience, "It's addressed to another service.");
        }

        if (Text(header, "typ") is not { } typ || !Types.Contains(typ))
        {
            throw Refused(WebhookErrors.InvalidRequest, "It isn't a Security Event Token (its typ isn't secevent+jwt).");
        }

        if (Text(claims, "jti") is not { Length: > 0 } jti)
        {
            throw Refused(WebhookErrors.InvalidRequest, "It has no jti.");
        }

        if (!claims.TryGetProperty("iat", out var iat) || iat.ValueKind != JsonValueKind.Number || !iat.TryGetInt64(out var seconds))
        {
            throw Refused(WebhookErrors.InvalidRequest, "It has no iat.");
        }

        var issuedAt = DateTimeOffset.FromUnixTimeSeconds(seconds);
        var now = time.GetUtcNow();
        if (issuedAt > now + ClockSkew)
        {
            throw Refused(WebhookErrors.InvalidRequest, "It was signed in the future.");
        }

        if (now - issuedAt > maxAge + ClockSkew)
        {
            throw Refused(WebhookErrors.InvalidRequest, "It was signed too long ago.");
        }

        if (!claims.TryGetProperty("events", out var events)
            || events.ValueKind != JsonValueKind.Object
            || events.EnumerateObject().FirstOrDefault() is not { Value.ValueKind: JsonValueKind.Object } first)
        {
            throw Refused(WebhookErrors.InvalidRequest, "It carries no event.");
        }

        return new NextIdpWebhook(TypeOf(first.Name, issuer), first.Name, first.Value, jti, Text(claims, "txn"), issuedAt, claims);
    }

    private static string TypeOf(string uri, string issuer)
    {
        if (Standard.TryGetValue(uri, out var name))
        {
            return name;
        }

        var own = $"{issuer}/events/";
        return uri.StartsWith(own, StringComparison.Ordinal) ? uri[own.Length..] : uri;
    }

    private static IReadOnlyList<string> Audience(JsonElement claims) =>
        !claims.TryGetProperty("aud", out var aud) ? []
        : aud.ValueKind == JsonValueKind.String ? [aud.GetString()!]
        : aud.ValueKind == JsonValueKind.Array
            ? [.. aud.EnumerateArray().Where(item => item.ValueKind == JsonValueKind.String).Select(item => item.GetString()!)]
            : [];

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
}
