using System.Text.Json;

namespace NextIdp.Webhooks;

/// <summary>A webhook that checked out: one event from Next-Identity Server.</summary>
/// <param name="Type">
/// Its name, such as <c>user.created</c> or <c>verification</c>; the URI itself for an event nextidp
/// doesn't know.
/// </param>
/// <param name="Uri">The event's URI in the token, as Shared Signals names it where it has one.</param>
/// <param name="Payload">What happened: ids and fixed words, and the person's email and name when the webhook asked.</param>
/// <param name="Jti">The event's id, the same on every retry: keep it a day to drop a repeat.</param>
/// <param name="Txn">The server's id for what caused it, when it gave one.</param>
/// <param name="IssuedAt">When it was signed.</param>
/// <param name="Claims">Every claim of the token.</param>
public sealed record NextIdpWebhook(
    string Type,
    string Uri,
    JsonElement Payload,
    string Jti,
    string? Txn,
    DateTimeOffset IssuedAt,
    JsonElement Claims);

/// <summary>RFC 8935 2.3's error codes, which a refused webhook is answered with as <c>err</c>.</summary>
public static class WebhookErrors
{
    /// <summary>It isn't a Security Event Token for this service: the content type, typ, a claim, or no event.</summary>
    public const string InvalidRequest = "invalid_request";

    /// <summary>No key of the issuer's matches it. The server sends it again later.</summary>
    public const string InvalidKey = "invalid_key";

    /// <summary>It's from another issuer.</summary>
    public const string InvalidIssuer = "invalid_issuer";

    /// <summary>It's addressed to another service.</summary>
    public const string InvalidAudience = "invalid_audience";

    /// <summary>Its signature doesn't check out, or it isn't signed.</summary>
    public const string AuthenticationFailed = "authentication_failed";
}

/// <summary>Checks the webhooks Next-Identity Server sends: Security Event Tokens (RFC 8417, RFC 8935).</summary>
public interface IWebhookVerifier
{
    /// <summary>
    /// Checks a webhook request's body: the content type <c>application/secevent+jwt</c>, then a token
    /// signed by one of the issuer's keys, <c>typ</c> secevent+jwt, <c>iss</c>, <c>aud</c> this
    /// service's <c>ClientId</c>, a <c>jti</c>, <c>iat</c> within <paramref name="maxAge"/> (5 minutes)
    /// and not ahead, and an event. Throws <see cref="NextIdpException"/> invalid_webhook, whose
    /// <see cref="NextIdpException.WebhookError"/> is RFC 8935's code, or discovery_failed when the
    /// issuer's keys can't be fetched. Duplicates aren't dropped: keep <see cref="NextIdpWebhook.Jti"/>.
    /// </summary>
    Task<NextIdpWebhook> VerifyAsync(
        string? contentType,
        ReadOnlyMemory<byte> body,
        TimeSpan? maxAge = null,
        CancellationToken cancellationToken = default);
}
